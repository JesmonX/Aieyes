import os
from pathlib import Path
import tempfile
import time
import unittest
from unittest.mock import patch
import remote_storage


class RemoteStorage(unittest.TestCase):
    def test_marketplace_requires_new_grant_and_valid_manifest(self):
        with tempfile.TemporaryDirectory() as tmp:
            plugins = Path(tmp) / 'plugins'
            for name in ('.git', '.agents/plugins', 'plugins'):
                (plugins / name).mkdir(parents=True)
            (plugins / '.git/HEAD').touch()
            manifest = plugins / '.agents/plugins/marketplace.json'
            manifest.write_text('{"name":"openai-curated","plugins":[]}')
            cutoff = time.time() + 60
            self.assertFalse(remote_storage.stale(plugins, cutoff))
            self.assertTrue(remote_storage.stale(plugins, cutoff, True))
            self.assertFalse(remote_storage.stale(plugins, time.time()-604800, True))
            manifest.write_text('{"name":"private","plugins":[]}')
            self.assertFalse(remote_storage.stale(plugins, cutoff, True))

    def test_inactive_only_after_grant(self):
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp).resolve()
            root = home / '.aieyes'
            (root / 'state').mkdir(parents=True)
            (root / 'state/coordinator.lock').touch()
            query = root / 'codex' / ('f' * 32) / 'query'
            temp = query / '.tmp'
            (temp / 'plugins/.git').mkdir(parents=True)
            (temp / 'plugins/.git/HEAD').touch()
            (query / 'query.lock').touch()
            stale = temp / 'plugins-backup-abc123'
            stale.mkdir()
            fresh = temp / 'plugins-clone-abc123'
            fresh.mkdir()
            outside = home / 'personal'
            outside.mkdir()
            (temp / 'plugins-backup-123456').symlink_to(outside)
            old = time.time() - 900000
            os.utime(stale, (old,old))
            with patch.object(Path, 'read_text', return_value='test-machine'):
                request = dict(roots=[str(home)])
                identity = remote_storage.run(request)['identity']
                self.assertTrue(stale.exists())
                request.update(identity='changed')
                self.assertEqual(remote_storage.run(request)['removed'],0)
                request.update(identity=identity)
                with remote_storage.lock(query/'query.lock'):
                    self.assertEqual(remote_storage.run(request)['removed'],0)
                self.assertEqual(remote_storage.run(request)['removed'],1)
                self.assertTrue(fresh.exists() and outside.exists())
                self.assertFalse(stale.exists())


if __name__ == '__main__':
    unittest.main()
