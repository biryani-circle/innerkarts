"""Standard-library adapter to the game for training and Hard match replays."""
import hashlib
import json
import os
from pathlib import Path
import subprocess

ROOT = Path(__file__).resolve().parents[2]
SCHEMA = 'ctf-ego36-entities20x14-controls3x7x4-v2'


def fingerprint():
    h = hashlib.sha256()
    files = [ROOT / 'sim/examples/ctf_batch.rs', ROOT / 'Cargo.lock']
    for folder in ('sim/data', 'sim/src'):
        files.extend(sorted((ROOT / folder).rglob('*')))
    for f in files:
        if f.is_file() and f.suffix in ('.rs', '.json', '.lock'):
            h.update(f.relative_to(ROOT).as_posix().encode())
            h.update(f.read_bytes())
    return h.hexdigest()


class Batch:
    def __enter__(self):
        # Refuse to compile old geometry after a map edit.
        subprocess.run(['node', 'tools/export-rules.mjs', '--check'], cwd=ROOT, check=True)
        subprocess.run(['cargo', 'build', '--locked', '--release', '-j', '3',
                        '-p', 'innerkarts-sim', '--example', 'ctf_batch'], cwd=ROOT, check=True)
        target = ROOT / os.getenv('CARGO_TARGET_DIR', 'target')
        exe = target / 'release/examples' / ('ctf_batch.exe' if os.name == 'nt' else 'ctf_batch')
        self.p = subprocess.Popen([str(exe)], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                  text=True, encoding='utf8')
        return self

    def ask(self, **request):
        self.p.stdin.write(json.dumps(request, separators=(',', ':')) + '\n')
        self.p.stdin.flush()
        line = self.p.stdout.readline()
        if not line:
            raise RuntimeError('ctf_batch closed its output. See Rust diagnostics.')
        return json.loads(line)

    def __exit__(self, *_):
        self.p.stdin.close()
        try:
            self.p.wait(timeout=5)
        except subprocess.TimeoutExpired:
            self.p.kill()
            self.p.wait()
        self.p.stdout.close()
