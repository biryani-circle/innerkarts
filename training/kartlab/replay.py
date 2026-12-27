"""Paired tests and replay archives. Keep full snapshots for selected games only."""
import hashlib
import json
from pathlib import Path
from zipfile import ZipFile, ZIP_DEFLATED
import torch
from .model import policy
from .runner import Batch, ROOT, SCHEMA, DEVICE, fingerprint, load_actor, tensors


def viewer_assets():
    for folder in ['public/js', 'shared']:
        for path in sorted((ROOT / folder).rglob('*.js')):
            yield path, path.relative_to(ROOT).as_posix()
    for name in ('player.html', 'player.js'):
        yield ROOT / 'training' / name, name
    for name in ('build/three.module.min.js', 'LICENSE'):
        yield ROOT / 'node_modules/three' / name, 'vendor/' + Path(name).name


def moments(frames):
    marks = []
    for tick, msg in frames:
        for e in msg.get('e', []):
            if e['k'] == 'kill':
                label = f"#{e.get('a', 0)} • {e['how']} • #{e['v']}"
            elif e['k'] == 'flag':
                label = f"Flag {e['a']} • #{e.get('p', 0)}"
            else:
                continue
            marks.append(dict(tick=tick, label=label, start=max(0, tick-360)))
    return marks


@torch.no_grad()
def record(path, checkpoint=None, arena='showdown', seed=4000000101, seconds=60,
           control='red', device=DEVICE, greedy=True):
    """One trusted, self-contained tape with the original renderer and map."""
    if arena not in ('showdown','stormspire') or not 1 <= seconds <= 120:
        raise ValueError('Choose a supported arena and 1–120 seconds')
    if not 0 <= seed < 2**32 or control not in ('all', 'red', 'blue', 'none'):
        raise ValueError('Check seed and control')
    for asset, _ in viewer_assets():
        if not asset.is_file():
            raise FileNotFoundError(asset)
    if checkpoint is None:
        control = 'none'
    actor = load_actor(checkpoint, device) if control != 'none' else None
    spec = dict(seed=seed, arena=arena, control=control, record=True)
    tape = dict(schema=SCHEMA, start=spec, hz=60, repeat=6, frames=[], actions=[],
                simulator=fingerprint(), checkpoint=hashlib.sha256(Path(checkpoint).read_bytes()).hexdigest()
                if actor else 'embedded-hard')
    h = None
    with Batch() as env:
        rows = env.ask(op='reset', games=[spec])
        tape['frames'].extend(rows[0]['frames'])
        for _ in range(seconds*10):
            if actor:
                logits, h = actor(*tensors(rows, device), h)
                acts = policy(logits, greedy=greedy)[0][0].tolist()
            else:
                acts = [[[1, 3, 0]] * 8]
            rows = env.ask(op='step', actions=acts)
            tape['actions'].append(acts[0])
            tape['frames'].extend(rows[0]['frames'])
    tape['marks'] = moments(tape['frames'])
    tape['score'] = rows[0]['score']
    if not any(m.get('t') == 's' for _, m in tape['frames']):
        raise RuntimeError('No spectator snapshots received')
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    with ZipFile(path, 'x', compression=ZIP_DEFLATED, compresslevel=6) as z:
        z.writestr('match.json', json.dumps(tape, separators=(',', ':')))
        for asset, name in viewer_assets():
            z.write(asset, name)
        z.write(ROOT / 'training/watch.py', 'watch.py')
        for f in (ROOT/'sim/data').glob('*.json'):
            z.write(f, 'data/' + f.name)
    return tape['score'], tape['marks']


@torch.no_grad()
def evaluate(checkpoint, seeds, seconds=60, device=DEVICE):
    """One evaluation seed plays both sides on both maps against embedded Hard."""
    actor = load_actor(checkpoint, device)
    results = []
    with Batch() as env:
        for seed in seeds:
            specs = [dict(seed=seed, arena=m, control=c, record=False)
                     for m in ('showdown','stormspire') for c in ('red','blue')]
            rows = env.ask(op='reset', games=specs)
            h = None
            for _ in range(seconds*10):
                logits, h = actor(*tensors(rows, device), h)
                acts = policy(logits, greedy=True)[0][0].tolist()
                rows = env.ask(op='step', actions=acts)
            for spec, row in zip(specs, rows):
                red, blue = row['score']
                own, opp = (red, blue) if spec['control']=='red' else (blue, red)
                results.append(dict(**spec, scored=own, conceded=opp, win=(own>opp),
                                    draw=(own==opp), loss=(own<opp)))
    return results
