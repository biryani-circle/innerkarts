"""Recurrent MAPPO pilot. Actor sees a single driver's observations only."""
import torch
from torch import nn
from torch.distributions import Categorical


class Actor(nn.Module):
    def __init__(self, width=128):
        super().__init__()
        self.width = width
        self.ego = nn.Sequential(nn.Linear(36, 64), nn.LayerNorm(64), nn.SiLU())
        self.weapon = nn.Embedding(17, 8, padding_idx=0)
        self.entity = nn.Sequential(nn.Linear(13 + 8, 64), nn.SiLU(), nn.Linear(64, 64))
        self.attend = nn.MultiheadAttention(64, 4, batch_first=True, dropout=0.)
        self.memory = nn.GRU(128, width)
        self.head = nn.Linear(width, 3 + 7 + 4)
        nn.init.orthogonal_(self.head.weight, gain=0.01)
        nn.init.zeros_(self.head.bias)

    def forward(self, ego, tokens, hidden):
        # [time, games, drivers, features]. Each GRU lane belongs to one kart.
        t, b, n, _ = ego.shape
        flat = tokens.reshape(-1, 20, 14)
        q = self.ego(ego.reshape(-1, 36))
        kv = self.entity(torch.cat([flat[..., :13], self.weapon(flat[..., 13].long())], -1))
        attended, _ = self.attend(q[:, None], kv, kv,
                                  key_padding_mask=flat[:, :, 0].eq(0),
                                  need_weights=False)
        x = torch.cat([q, attended[:, 0]], -1).reshape(t, b * n, 128)
        x, hidden = self.memory(x, hidden)
        logits = self.head(x.reshape(t, b, n, self.width))
        # Index 0 on the trigger means no input. Holding a charge is a no-op.
        # A trade can be armed for 1.5 seconds. Box positions use 100 map units.
        boxes = tokens[..., 0].eq(4)
        nearby = (boxes & (tokens[..., 1:3].square().sum(-1) < 0.26**2)
                  & (tokens[..., 3].abs() < 2.5 / 12)).any(-1)
        legal = torch.stack([torch.ones_like(ego[..., 0]), ego[..., 8],
                             ego[..., 7] * ego[..., 0], ego[..., 8] * nearby], -1).bool()
        trigger = logits[..., 10:].masked_fill(~legal, -1e8)
        return torch.cat([logits[..., :10], trigger], -1), hidden


class CentralValue(nn.Module):
    """One value per side. Only the learner sees both teams' encodings."""
    def __init__(self):
        super().__init__()
        self.kart = nn.Sequential(nn.Linear(36 + 13 + 16, 96), nn.SiLU(), nn.Linear(96, 96))
        self.out = nn.Sequential(nn.Linear(192, 128), nn.SiLU(), nn.Linear(128, 1))

    def forward(self, ego, tokens):
        count = tokens[..., 0].ne(0).sum(-1, keepdim=True).clamp_min(1)
        # Weapon IDs are categories, so pool their counts rather than averaging IDs.
        weapons = nn.functional.one_hot(tokens[..., 13].long(), 17)[..., 1:]
        kart = self.kart(torch.cat([ego, tokens[..., :13].sum(-2) / count,
                                    weapons.sum(-2).to(ego.dtype)], -1))
        teams = kart.unflatten(-2, (2, 4)).mean(-2)
        both = torch.cat([teams, teams.flip(-2)], -1)
        return self.out(both).squeeze(-1)


def policy(logits, action=None, greedy=False):
    dists = [Categorical(logits=z) for z in logits.split((3, 7, 4), dim=-1)]
    if action is None:
        action = torch.stack([d.logits.argmax(-1) if greedy else d.sample()
                              for d in dists], -1)
    logp = sum(d.log_prob(action[..., i]) for i, d in enumerate(dists))
    return action, logp, sum(d.entropy() for d in dists)
