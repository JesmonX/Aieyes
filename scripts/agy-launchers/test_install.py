"""Local launch entry smoke test. Uses a throwaway home and no model requests."""
import os
from pathlib import Path
import plistlib
import subprocess
import sys
import tempfile

import install


def run(stage):
    with tempfile.TemporaryDirectory() as temp:
        home = Path(temp).resolve()
        rc = home / '.zshrc'
        original = b'# test config\nexport TEST_SHELL=kept\n'
        rc.write_bytes(original)
        bin_dir = home / '.local/bin'
        bin_dir.mkdir(parents=True)
        fake = bin_dir / 'agy'
        fake.write_text('#!/bin/sh\nprintf "original %s\\n" "$*"\n')
        fake.chmod(0o700)
        env = dict(os.environ, HOME=str(home), ZDOTDIR=str(home), PATH=str(bin_dir)+':/usr/bin:/bin')

        def zsh(line):
            return subprocess.check_output(['/bin/zsh', '-ic', line], env=env, text=True).strip()

        for _ in range(2):
            install.update(home, stage)
            assert rc.read_bytes() == original + install.BLOCK
            assert zsh('agy-original model') == 'original model'
            assert zsh('agy --version') == 'original --version'
            assert zsh('agy update') == 'original update'
            assert zsh('agy --server') == 'original --server'
            assert zsh('command agy models') == 'original models'
        app = home / 'Applications' / (install.NAME + '.app')
        plist = app / 'Contents/Info.plist'
        props = plistlib.loads(plist.read_bytes())
        stub = home / 'mock core'
        stub.write_text('#!/bin/sh\nprintf "%s\\n" "$@"\n')
        stub.chmod(0o700)
        props.update(AieyesCore=str(stub), AieyesData=str(home))
        plist.write_bytes(plistlib.dumps(props))
        assert zsh('agy --model test -p "update files; echo hi"').splitlines() == [
            '--agy-orchestrator', str(home), '--aieyes-picker', '--model', 'test', '-p', 'update files; echo hi']
        rc.write_bytes(rc.read_bytes()+b'export AFTER=kept\n')
        install.update(home)
        assert rc.read_bytes() == original + b'export AFTER=kept\n'
        assert not app.exists()
        assert zsh('agy models') == 'original models'
        print('OK: Zsh argument forwarding, bypass, idempotent install and removal')


if __name__ == '__main__':
    run(Path(sys.argv[1]))
