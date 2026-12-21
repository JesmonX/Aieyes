"""Build and install reversible macOS entry points for an existing Aieyes development app."""
import argparse
import os
from pathlib import Path
import plistlib
import shutil
import subprocess
import tempfile

HERE = Path(__file__).resolve().parent
PROJECT = HERE.parents[1]
NAME = 'Antigravity Aieyes'
IDENTIFIER = 'app.aieyes.antigravity-launcher'
START = '# >>> Aieyes AGY >>>'
END = '# <<< Aieyes AGY <<<'
BLOCK = f'''{START}
if [[ -o interactive && -r "$HOME/Applications/{NAME}.app/Contents/Resources/interactive.zsh" ]]; then
    source "$HOME/Applications/{NAME}.app/Contents/Resources/interactive.zsh"
fi
{END}
'''.encode()


def check_owned(bundle):
    if bundle.is_symlink():
        raise RuntimeError(f'Unexpected symlink: {bundle}')
    if bundle.exists():
        info = plistlib.loads((bundle / 'Contents/Info.plist').read_bytes())
        if info.get('CFBundleIdentifier') != IDENTIFIER:
            raise RuntimeError(f'Unrelated app: {bundle}')


def build(bundle):
    app = PROJECT / 'dist/Aieyes.app/Contents'
    core = app / 'Resources/aieyes-core'
    data = Path(plistlib.loads((app / 'Info.plist').read_bytes())['AieyesDevelopmentDataDirectory'])
    official = Path.home() / '.local/bin/agy'
    if not all(os.access(p, os.X_OK) for p in (core, official)) or not data.is_dir():
        raise RuntimeError('Install the official CLI and build Aieyes debug first')
    runtime = subprocess.check_output(['node', str(PROJECT / 'crates/core/assets/agy/desktop-runtime.cjs'),
                                       str(data / 'agy-orchestrator')], text=True).strip()
    paths = [str(Path(shutil.which(name)).parent) for name in ('node', 'codex') if shutil.which(name)]
    paths += [str(official.parent), '/opt/homebrew/bin', '/opt/local/bin', '/usr/local/bin', '/usr/bin', '/bin', '/usr/sbin', '/sbin']
    info = dict(CFBundleIdentifier=IDENTIFIER, CFBundleExecutable='Launcher', CFBundleName=NAME,
                CFBundleDisplayName=NAME, CFBundlePackageType='APPL', CFBundleIconFile='AppIcon.icns',
                CFBundleVersion='1', CFBundleShortVersionString='1.0', LSMinimumSystemVersion='14.0',
                LSUIElement=True, AieyesCore=str(core), AieyesData=str(data),
                AieyesPath=list(dict.fromkeys(paths)), AieyesRuntime=runtime)
    if bundle.exists() or bundle.is_symlink():
        raise FileExistsError(bundle)
    contents = bundle / 'Contents'
    resources = contents / 'Resources'
    resources.mkdir(parents=True)
    (contents / 'MacOS').mkdir()
    (contents / 'Info.plist').write_bytes(plistlib.dumps(info))
    for name in ('cli', 'interactive.zsh'):
        shutil.copyfile(HERE / name, resources / name)
    (resources / 'cli').chmod(0o755)
    shutil.copyfile(app / 'Resources/AppIcon.icns', resources / 'AppIcon.icns')
    subprocess.run(['/usr/bin/swiftc', '-O', '-parse-as-library', '-module-cache-path', str(PROJECT / '.build/swift-module-cache'),
                    str(HERE / 'main.swift'), '-o', str(contents / 'MacOS/Launcher')], check=True)
    subprocess.run(['/usr/bin/codesign', '--force', '--sign', '-', str(bundle)], check=True)
    subprocess.run(['/usr/bin/codesign', '--verify', '--deep', '--strict', str(bundle)], check=True)


def update(home, staged=None):
    target = home / 'Applications' / (NAME + '.app')
    rc = home / '.zshrc'
    check_owned(target)
    if rc.is_symlink():
        raise RuntimeError('Please configure the symlink target explicitly')
    old = rc.read_bytes() if rc.exists() else b''
    if any(marker.encode() in old for marker in (START, END)) and (old.count(BLOCK) != 1 or old.count(START.encode()) != 1 or old.count(END.encode()) != 1):
        raise RuntimeError('Aieyes block has been edited, leaving it unchanged')
    new = old
    if staged:
        check_owned(staged)
        subprocess.run(['/usr/bin/codesign', '--verify', '--deep', '--strict', str(staged)], check=True)
        if BLOCK not in old:
            new += (b'\n' if old and not old.endswith(b'\n') else b'') + BLOCK
    else:
        new = old.replace(BLOCK, b'')
        if new == old and not target.exists():
            return
    target.parent.mkdir(exist_ok=True)
    backup = Path(tempfile.mkdtemp(prefix='.aieyes-agy-', dir=target.parent))
    if rc.exists():
        shutil.copy2(rc, backup / 'zshrc.before')
    if staged:
        shutil.copytree(staged, backup / 'incoming')
    if new != old:
        draft = backup / 'zshrc.after'
        if rc.exists():
            shutil.copy2(rc, draft)
        draft.write_bytes(new)
        subprocess.run(['/bin/zsh', '-n', str(draft)], check=True)
    if (rc.read_bytes() if rc.exists() else b'') != old:
        raise RuntimeError('Concurrent .zshrc change')
    if target.exists():
        target.rename(backup / 'previous')
    try:
        if staged:
            (backup / 'incoming').rename(target)
        if new != old:
            os.replace(draft, rc)
    except BaseException:
        if staged and target.exists():
            target.rename(backup / 'incomplete')
        if (backup / 'previous').exists():
            (backup / 'previous').rename(target)
        raise
    print('Installed' if staged else 'Removed', target)
    print('Backup', backup)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('action', choices=('build', 'install', 'remove'))
    parser.add_argument('bundle', type=Path, nargs='?')
    args = parser.parse_args()
    if args.action != 'remove' and not args.bundle:
        parser.error('Missing staged bundle path')
    if args.action == 'build':
        build(args.bundle)
    else:
        update(Path.home(), args.bundle if args.action == 'install' else None)
