"""A single bounded pass over isolated Codex homes. Never modify the user's CLI home."""
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import stat
import sys
import time


def trusted(path):
    info = path.lstat()
    return stat.S_ISDIR(info.st_mode) and info.st_uid == os.getuid()


def lock(path):
    fd = os.open(path, os.O_RDWR | os.O_NOFOLLOW)
    try:
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        return os.fdopen(fd, 'r+')
    except Exception:
        os.close(fd)
        raise


def curated(path):
    for part in ('', '.git', '.agents', '.agents/plugins', 'plugins'):
        if not trusted(path / part):
            return False
    manifest = path / '.agents/plugins/marketplace.json'
    info = manifest.lstat()
    if not stat.S_ISREG(info.st_mode) or info.st_size > 4 * 1024 * 1024:
        return False
    try:
        data = json.loads(manifest.read_bytes())
    except ValueError:
        return False
    return (isinstance(data, dict) and data.get('name') == 'openai-curated'
            and isinstance(data.get('plugins'), list)
            and stat.S_ISREG((path / '.git/HEAD').lstat().st_mode))


def stale(path, cutoff, allow_curated=False):
    if not trusted(path) or path.stat().st_mtime >= cutoff:
        return False
    if path.name == 'plugins':
        if not allow_curated or not curated(path):
            return False
    elif not re.fullmatch(r'plugins-(backup|clone)-[a-zA-Z0-9_-]{4,64}', path.name):
        return False
    if not trusted(path.parent / 'plugins') or not (path.parent / 'plugins/.git/HEAD').is_file():
        return False
    def fail(error):
        raise error
    for root, dirs, files in os.walk(path, onerror=fail):
        for name in dirs + files:
            info = (Path(root) / name).lstat()
            if info.st_mtime >= cutoff or info.st_uid != os.getuid() or not (stat.S_ISREG(info.st_mode) or stat.S_ISDIR(info.st_mode)):
                return False
    return True


def run(request):
    roots = sorted(set(Path(s).expanduser() for s in request['roots']))
    machine = Path('/etc/machine-id').read_text().strip()
    if not machine or any(not p.is_absolute() or p.resolve() != p for p in roots):
        raise ValueError('unverified machine or directory')
    identity = hashlib.sha256(json.dumps([machine, os.getuid(), str(Path.home()), list(map(str,roots))]).encode()).hexdigest()
    result = dict(identity=identity, removed=0, skipped=0)
    if request.get('identity') != identity or not shutil.rmtree.avoids_symlink_attacks:
        return result
    for home in roots:
        root = home / '.aieyes'
        if not root.exists():
            continue
        try:
            if not all(trusted(p) for p in [root,root/'state',root/'codex']):
                continue
            with lock(root/'state/coordinator.lock'):
                for profile in (root/'codex').iterdir():
                    if not trusted(profile) or not re.fullmatch('[a-f0-9]{32}', profile.name):
                        continue
                    query = profile/'query'
                    if not query.exists() or not trusted(query) or not trusted(query/'.tmp'):
                        continue
                    with lock(query/'query.lock'):
                        # Process abandoned clones before their reference checkout.
                        for path in sorted((query/'.tmp').iterdir(), key=lambda p: p.name == 'plugins'):
                            if stale(path, time.time()-604800, request.get('curated') is True):
                                shutil.rmtree(path)
                                result['removed'] += 1
                                if result['removed'] >= 8:
                                    return result
        except OSError:
            result['skipped'] += 1
    return result


if __name__ == '__main__':
    print(json.dumps(run(json.loads(sys.argv[1]))))
