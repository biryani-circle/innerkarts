"""Export the source kit, excluding local credentials, checkpoints and build caches."""
from pathlib import Path
import hashlib
import json
import sys
import subprocess
from zipfile import ZipFile, ZIP_DEFLATED

ROOT = Path(__file__).resolve().parents[1]


def sources():
    yield from ('Cargo.toml', 'Cargo.lock', 'package.json', 'package-lock.json',
                'sim/Cargo.toml', 'server/Cargo.toml', 'docs/ctf-bots.md',
                'tools/export-rules.mjs', 'node_modules/three/LICENSE',
                'node_modules/three/build/three.module.min.js',
                'training/README.md', 'training/CTF_Lab.ipynb', 'training/player.js',
                'training/player.html', 'training/watch.py', 'training/pack.py')
    for folder, glob in [('training/kartlab','*.py'), ('sim/src','**/*.rs'),
                         ('sim/src/bots','*.json'), ('sim/data','*.json'),
                         ('sim/examples','ctf_*.rs'), ('server/src','**/*.rs'),
                         ('sim/tests','ctf_rl.rs'), ('public/js','**/*.js'),
                         ('shared','**/*.js'), ('tools/export','*.mjs')]:
        for file in sorted((ROOT/folder).glob(glob)):
            yield file.relative_to(ROOT).as_posix()


def export(path):
    subprocess.run(['node','tools/export-rules.mjs','--check'], cwd=ROOT, check=True)
    files = sorted(set(sources()))
    checks = {}
    for name in files:
        f = ROOT/name
        if not f.resolve().is_relative_to(ROOT) or f.is_symlink():
            raise ValueError(name)
        checks[name] = hashlib.sha256(f.read_bytes()).hexdigest()
    with ZipFile(path,'x',compression=ZIP_DEFLATED) as z:
        for name in files:
            z.write(ROOT/name, 'InnerKarts-CTF/' + name)
        z.writestr('InnerKarts-CTF/manifest.json', json.dumps(checks, indent=2))
    print(path, len(files), 'files plus integrity manifest')


if __name__ == '__main__':
    export(Path(sys.argv[1]) if len(sys.argv)>1 else ROOT/'InnerKarts-CTF.zip')
