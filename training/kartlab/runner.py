"""Reference collector and recurrent PPO update for small experiments."""
import json
import os
from pathlib import Path
import random
import time
import torch
from torch import nn
from .model import Actor, CentralValue, policy

from .bridge import Batch, SCHEMA, fingerprint

DEVICE = 'cuda' if torch.cuda.is_available() else 'cpu'
GAMMA = 0.997


def tensors(rows, device):
    ego = [[o[0] for o in row['obs']] for row in rows]
    tokens = [[o[1] for o in row['obs']] for row in rows]
    return tuple(torch.tensor(x, dtype=torch.float32, device=device)[None]
                 for x in (ego, tokens))


def starts(start, games):
    # Interleave both arenas, both colours against Hard, and full self-play.
    result = []
    for i in range(start, start + games):
        mode = ('all', 'red', 'all', 'blue')[(i // 2) % 4]
        # An odd multiplier permutes the u32 seed space without collisions.
        result.append(dict(arena=('showdown', 'stormspire')[i % 2],
                           seed=((i+1) * 2654435761) & 0xffffffff, control=mode, record=False))
    return result


@torch.no_grad()
def collect(env, actor, critic, first, games, steps, chunk, device):
    rows = env.ask(op='reset', games=starts(first, games))
    mask = torch.tensor([r['control'] for r in rows], device=device)
    h = torch.zeros(1, games * 8, actor.width, device=device)
    buffers, states = [], []
    for t in range(steps):
        if t % chunk == 0:
            states.append(h)
        ego, tok = tensors(rows, device)
        logits, h = actor(ego, tok, h)
        actions, logp, _ = policy(logits)
        value = critic(ego, tok)
        rows = env.ask(op='step', actions=actions[0].tolist())
        final = t == steps - 1
        r = []
        for row in rows:
            red = row['reward']
            if final:
                # Fixed-horizon game. Terminal potential is zero.
                red -= GAMMA * row['potential']
                a, b = row['score']
                red += (a > b) - (b > a)
            r.append([red, -red])
        reward = torch.tensor(r, dtype=torch.float32, device=device)[None]
        buffers.append((ego, tok, actions, logp, value, reward))
    ego, tok, act, old, val, reward = [torch.cat(x) for x in zip(*buffers)]
    adv = torch.empty_like(val)
    after = gae = torch.zeros_like(val[0])
    for i in reversed(range(steps)):
        gae = reward[i] + GAMMA * after - val[i] + GAMMA * 0.95 * gae
        adv[i] = gae
        after = val[i]
    target = adv + val
    live = mask[None] & ego[..., 0].bool()
    individual = adv.repeat_interleave(4, dim=-1)
    valid = individual[live]
    norm = (individual - valid.mean()) / valid.std(unbiased=False).clamp_min(1e-6)
    return (ego, tok, act, old, target, norm, live), states, [r['score'] for r in rows]


def update(actor, critic, optimizer, batch, states, chunk):
    # Keep time contiguous. Each segment starts with its saved recurrent state.
    order = list(range(len(states)))
    losses = []
    for _ in range(3):
        random.shuffle(order)
        for i in order:
            x, t, a, old, returns, adv, live = (v[i*chunk:(i+1)*chunk] for v in batch)
            logits, _ = actor(x, t, states[i])
            _, lp, entropy = policy(logits, a)
            ratio = (lp - old).exp()
            gain = torch.minimum(ratio * adv, ratio.clamp(0.8, 1.2) * adv)
            value_loss = (critic(x, t) - returns).square().mean()
            pi_loss = -((gain + 0.01 * entropy) * live).sum() / live.sum().clamp_min(1)
            loss = pi_loss + 0.5 * value_loss
            optimizer.zero_grad(set_to_none=True)
            loss.backward()
            nn.utils.clip_grad_norm_(list(actor.parameters()) + list(critic.parameters()),
                                     0.5, error_if_nonfinite=True)
            optimizer.step()
            losses.append(loss.detach())
    return torch.stack(losses).mean().item()


def save_atomic(path, data):
    tmp = path.with_suffix('.partial')
    torch.save(data, tmp)
    os.replace(tmp, path)


def train(directory, episodes=8, games=4, seconds=60, chunk=60, resume=None, device=DEVICE, save_every=1):
    """episodes is a total target including previously completed games."""
    if not isinstance(save_every, int) or save_every < 1:
        raise ValueError('save_every must be a positive number of batches')
    if not (games > 0 and episodes > 0 and episodes % games == 0
            and 1 <= seconds <= 120 and chunk > 0 and seconds * 10 % chunk == 0):
        raise ValueError('Use whole batches and a chunk dividing seconds * 10.')
    folder = Path(directory)
    folder.mkdir(parents=True, exist_ok=True)
    random.seed(23)
    torch.manual_seed(23)
    actor, critic = Actor().to(device), CentralValue().to(device)
    opt = torch.optim.Adam([*actor.parameters(), *critic.parameters()], lr=3e-4, eps=1e-5)
    spec = dict(schema=SCHEMA, simulator=fingerprint(), games=games, seconds=seconds, chunk=chunk)
    done = 0
    if resume:
        state = torch.load(resume, map_location='cpu', weights_only=True)
        if state['spec'] != spec:
            raise ValueError('Changed map, simulator or batch specification. Start a new run.')
        actor.load_state_dict(state['actor'])
        critic.load_state_dict(state['critic'])
        opt.load_state_dict(state['optimizer'])
        torch.set_rng_state(state['rng'])
        if device.startswith('cuda') and state['cuda']:
            torch.cuda.set_rng_state_all(state['cuda'])
        random.setstate(state['python'])
        done = state['episodes']
    if done >= episodes:
        raise ValueError('Target already reached. Increase episodes to resume.')
    with Batch() as env:
        while done < episodes:
            path = folder / f'checkpoint-{done+games:09d}.pt'
            if path.exists():
                raise FileExistsError(f'{path} exists. Resume from it or choose a clean directory.')
            start = time.perf_counter()
            data, states, scores = collect(env, actor, critic, done, games, seconds*10, chunk, device)
            loss = update(actor, critic, opt, data, states, chunk)
            done += games
            if done == episodes or (done // games) % save_every == 0:
                save_atomic(path, dict(spec=spec, episodes=done, actor=actor.state_dict(),
                        critic=critic.state_dict(), optimizer=opt.state_dict(),
                        rng=torch.get_rng_state(), python=random.getstate(),
                        cuda=torch.cuda.get_rng_state_all() if device.startswith('cuda') else []))
            event = dict(episodes=done, loss=loss, score=scores,
                         games_per_second=games/(time.perf_counter()-start))
            with (folder/'metrics.jsonl').open('a') as f:
                print(json.dumps(event), file=f)
            print(event)
    return path


def load_actor(path, device=DEVICE):
    state = torch.load(path, map_location='cpu', weights_only=True)
    if state['spec']['schema'] != SCHEMA:
        raise ValueError('Incompatible actor observation or action schema')
    actor = Actor()
    actor.load_state_dict(state['actor'])
    return actor.to(device).eval()
