import contextlib
import io
import json
import os
import sqlite3
import subprocess
import sys
import pathlib
import runpy
import tempfile
import types
import unittest
import urllib.error
from unittest.mock import patch

SCRIPTS = pathlib.Path(__file__).resolve().parent

class Collectors(unittest.TestCase):
    def test_remote_history_filters_conversation_text(self):
        with tempfile.TemporaryDirectory() as directory:
            path = pathlib.Path(directory) / "session.jsonl"
            events = [
                {"type": "session_meta", "payload": {"id": "s", "base_instructions": "private-text"}},
                {"type": "turn_context", "payload": {"model": "test", "cwd": "private-path"}},
                {"type": "response_item", "payload": {"text": "private-text"}},
                {"type": "event_msg", "timestamp": "2026-10-03T00:00:00Z", "payload": {"type": "task_started", "prompt": "private-text"}},
                {"type": "event_msg", "timestamp": "2026-10-03T00:00:00Z", "payload": {"type": "token_count", "info": {"total_token_usage": {"input_tokens": 10}}, "rate_limits": None}},
                {"type": "turn_context", "payload": {"model": "test", "turn_id": "turn-one", "cwd": "private-path"}},
                {"type": "event_msg", "timestamp": "2026-10-03T00:00:01Z", "payload": {"type": "task_started", "turn_id": "turn-one", "prompt": "private-text"}},
                {"type": "event_msg", "timestamp": "2026-10-03T00:00:02Z", "payload": {"type": "task_complete", "turn_id": "turn-one", "last_agent_message": "private-text"}},
            ]
            path.write_text("\n".join(json.dumps(e) for e in events) + "\n")
            output = io.StringIO()
            with patch("sys.argv", ["collector", directory, "codex"]), contextlib.redirect_stdout(output):
                runpy.run_path(str(SCRIPTS / "remote_history.py"))
            text = output.getvalue()
            self.assertNotIn("private-text", text)
            self.assertNotIn("private-path", text)
            projected = json.loads(text)["files"][0]["events"]
            self.assertEqual(len(projected), 7)
            self.assertEqual(projected[2]["payload"], {"type": "task_started"})
            self.assertEqual(projected[4]["payload"], {"model": "test", "turn_id": "turn-one"})
            self.assertEqual(projected[5]["payload"], {"type": "task_started", "turn_id": "turn-one"})
            self.assertEqual(projected[6]["payload"], {"type": "task_complete", "turn_id": "turn-one"})

    def test_remote_quota_returns_only_usage_and_sanitizes_errors(self):
        module = runpy.run_path(str(SCRIPTS / "remote_quota.py"))
        with tempfile.TemporaryDirectory() as directory:
            (pathlib.Path(directory) / ".credentials.json").write_text(json.dumps({"claudeAiOauth": {"accessToken": "fixture-token"}}))
            with patch("sys.argv", ["quota", directory]), patch("urllib.request.urlopen", return_value=io.StringIO(json.dumps({"five_hour": {"utilization": 20}, "extra": "private"}))):
                self.assertEqual(module["main"](), {"five_hour": {"utilization": 20}})
            fixture = json.loads((SCRIPTS / "fixtures/claude-oauth-usage.json").read_text())
            with patch("sys.argv", ["quota", directory]), patch("urllib.request.urlopen", return_value=io.StringIO(json.dumps(fixture))):
                result = module["main"]()
                self.assertEqual(result["extra_usage"], fixture["extra_usage"])
                self.assertEqual(result["limits"], fixture["limits"])
                self.assertNotIn("private", result)
            with patch("sys.argv", ["quota", directory]), patch("urllib.request.urlopen", side_effect=OSError("fixture-token")):
                response = module["main"]()
                self.assertIn("error", response)
                self.assertNotIn("fixture-token", json.dumps(response))
            expired = urllib.error.HTTPError("https://api.anthropic.com/api/oauth/usage", 401, "fixture-token", {}, None)
            with patch("sys.argv", ["quota", directory]), patch("urllib.request.urlopen", side_effect=expired):
                self.assertEqual(module["main"](), {"error": "Claude Code 登录已过期，打开 Claude Code 一次即可刷新"})

    def test_linux_units_guest_cpu_and_multiple_gpus(self):
        files = {
            "/proc/sys/kernel/random/boot_id": "boot-a\n", "/proc/uptime": "120.5 30\n", "/proc/loadavg": "1.2 2.3 3.4 1/20 9\n",
            "/proc/stat": "cpu 10 2 8 60 5 3 2 10 40 20\ncpu0 10 2 8 60 5 3 2 10 40 20\n",
            "/proc/meminfo": "MemTotal: 1024 kB\nMemAvailable: 768 kB\nCached: 128 kB\nBuffers: 32 kB\nSwapTotal: 64 kB\nSwapFree: 32 kB\n",
            "/proc/diskstats": "8 0 sda 10 0 20 0 30 0 40 0 0 50 0\n",
            "/proc/net/dev": "header\nheader\neth0: 1024 10 1 2 0 0 0 0 2048 20 3 4 0 0 0 0\n",
        }
        output = io.StringIO()
        original_open = open
        def fake_open(path, *args, **kwargs):
            return io.StringIO(files[str(path)]) if str(path) in files else original_open(path, *args, **kwargs)
        gpu = types.SimpleNamespace(stdout="0, Test GPU A, 20, 100, 1000, 50, 70.5\n1, Test GPU B, 30, 200, 2000, N/A, N/A\n")
        with patch("builtins.open", side_effect=fake_open), patch("subprocess.run", return_value=gpu), patch("sys.argv", ["collector", '["cpu","memory","disk","network","gpu"]']), contextlib.redirect_stdout(output):
            runpy.run_path(str(SCRIPTS / "linux_metrics.py"))
        data = json.loads(output.getvalue())
        self.assertEqual(data["cpu"][0]["total"], 100)
        self.assertEqual(data["memory"]["total"], 1024 * 1024)
        self.assertEqual(data["disk"][0]["readBytes"], 20 * 512)
        self.assertEqual(data["network"][0]["txDrops"], 4)
        self.assertEqual(len(data["gpu"]), 2)
        self.assertIsNone(data["gpu"][1]["temperature"])
        self.assertNotIn("filesystems", data)

    def gpu_sample(self, devices, compute='', graphics='', warm=False):
        files = {'/proc/sys/kernel/random/boot_id': 'boot', '/proc/uptime': '1 0', '/proc/loadavg': '0 0 0'}
        queries = []
        original_open, original_stat = open, os.stat
        def fake_open(path, *args, **kwargs):
            return io.StringIO(files[path]) if path in files else original_open(path, *args, **kwargs)
        def stat(path, *args, **kwargs):
            if str(path).startswith('/proc/'):
                pid = int(path.split('/')[-1])
                if pid == 99:
                    raise PermissionError()
                return types.SimpleNamespace(st_uid=1 if pid in (10, 11) else pid)
            return original_stat(path, *args, **kwargs)
        def run(args, **kwargs):
            if args[0] == 'ip':
                return types.SimpleNamespace(stdout='1: eth0 inet 10.0.0.1/24 scope global')
            self.assertEqual(args[0], 'nvidia-smi')
            self.assertEqual(kwargs['timeout'], 5)
            query = args[1].split('=')[0]
            queries.append(query)
            result = {'--query-gpu': devices, '--query-compute-apps': compute, '--query-graphics-apps': graphics}[query]
            if isinstance(result, Exception):
                raise result
            return types.SimpleNamespace(stdout=result)
        def lookup(uid):
            return types.SimpleNamespace(pw_name={1: 'alice', 20: 'bob'}[uid])
        output = io.StringIO()
        with patch('builtins.open', side_effect=fake_open), patch('os.stat', side_effect=stat), \
                patch.dict(sys.modules, pwd=types.SimpleNamespace(getpwuid=lookup)), patch('subprocess.run', side_effect=run), \
                patch('time.sleep'), patch('sys.argv', ['collector', '["gpu"]', str(warm).lower()]), contextlib.redirect_stdout(output):
            runpy.run_path(str(SCRIPTS / 'linux_metrics.py'))
        sample = json.loads(output.getvalue())
        self.assertEqual(sample['errors'], {})
        return sample, queries

    def test_gpu_user_attribution_by_device(self):
        sample, queries = self.gpu_sample('0, A, 12, 2000, 8192, 55, 80, GPU-A\n1, B, 1, 500, 8192, 42, 30, GPU-B',
            'GPU-A, 10, 500\nGPU-A, 11, 400\nGPU-A, 20, 800\nGPU-B, 10, 200\nGPU-B, 99, 300\nGPU-B, 22, N/A\nbad',
            'GPU-A, 10, 600\nGPU-A, 30, 200\nGPU-C, 20, 512')
        self.assertEqual(queries, ['--query-gpu', '--query-compute-apps', '--query-graphics-apps'])
        self.assertEqual(sample['gpu'][0]['memoryUsers'], [{'user': 'alice', 'memoryUsedMiB': 1000},
            {'user': 'bob', 'memoryUsedMiB': 800}, {'user': 'uid:30', 'memoryUsedMiB': 200}])
        self.assertEqual(sample['gpu'][1]['memoryUsers'], [{'user': 'alice', 'memoryUsedMiB': 200}])
        self.assertNotIn('GPU-A', json.dumps(sample))
        self.assertNotIn('pid', json.dumps(sample))

    def test_gpu_user_threshold_and_warmup(self):
        card = '0, L40S, 40, 1024, 46068, 45, 60, GPU-A'
        sample, queries = self.gpu_sample(card, 'GPU-A, 10, 1024', warm=True)
        self.assertEqual(queries, ['--query-gpu', '--query-gpu', '--query-compute-apps'])
        self.assertNotIn('memoryUsers', sample['previous']['gpu'][0])
        self.assertEqual(sample['gpu'][0]['memoryUsers'][0]['user'], 'alice')
        for device in (card.replace('46068', '24576'), card.replace('1024', '0')):
            sample, queries = self.gpu_sample(device)
            self.assertEqual(queries, ['--query-gpu'])
            self.assertNotIn('memoryUsers', sample['gpu'][0])
        sample, _ = self.gpu_sample(card, subprocess.TimeoutExpired('nvidia-smi', 5), OSError())
        self.assertEqual(sample['gpu'][0]['memoryUsedMiB'], 1024)
        self.assertNotIn('memoryUsers', sample['gpu'][0])

    def test_linux_addresses_from_ip_and_proc_fallback(self):
        files = {"/proc/sys/kernel/random/boot_id": "boot-a", "/proc/uptime": "1 0", "/proc/loadavg": "0 0 0"}
        original_open = open
        def fake_open(path, *args, **kwargs):
            return io.StringIO(files[str(path)]) if str(path) in files else original_open(path, *args, **kwargs)
        ip = types.SimpleNamespace(stdout="1: lo    inet 127.0.0.1/8 scope host lo\n"
                                   "2: eth0    inet 10.0.0.12/24 brd 10.0.0.255 scope global eth0\n"
                                   "2: eth0    inet6 2001:db8::12/64 scope global \n"
                                   "3: veth9@if4    inet6 fe80::1/64 scope link \n")
        output = io.StringIO()
        with patch("builtins.open", side_effect=fake_open), patch("subprocess.run", return_value=ip), patch("sys.argv", ["collector", "[]"]), contextlib.redirect_stdout(output):
            runpy.run_path(str(SCRIPTS / "linux_metrics.py"))
        rows = json.loads(output.getvalue())["addresses"]
        self.assertEqual([(r["interface"], r["family"], r["address"]) for r in rows],
                         [("lo", "ipv4", "127.0.0.1"), ("eth0", "ipv4", "10.0.0.12"), ("eth0", "ipv6", "2001:db8::12"), ("veth9", "ipv6", "fe80::1")])
        files["/proc/net/if_inet6"] = "20010db8000000000000000000000012 02 40 00 80 eth0\n"
        output = io.StringIO()
        with patch("builtins.open", side_effect=fake_open), patch("subprocess.run", side_effect=FileNotFoundError), patch("sys.argv", ["collector", "[]"]), contextlib.redirect_stdout(output):
            runpy.run_path(str(SCRIPTS / "linux_metrics.py"))
        self.assertIn({"interface": "eth0", "family": "ipv6", "address": "2001:db8::12"}, json.loads(output.getvalue())["addresses"])

    def test_mount_selection_data_and_warm_sample(self):
        files = {
            "/proc/sys/kernel/random/boot_id": "boot-a", "/proc/uptime": "123 0", "/proc/loadavg": "0 0 0",
            "/proc/mounts": "/dev/sda1 / ext4 rw 0 0\n/dev/sdb1 /data\\040space xfs rw 0 0\nproc /proc proc rw 0 0\n",
        }
        original_open = open
        def fake_open(path, *args, **kwargs):
            return io.StringIO(files[str(path)]) if str(path) in files else original_open(path, *args, **kwargs)
        stats = types.SimpleNamespace(f_blocks=1000, f_frsize=4096, f_bavail=300, f_bfree=400, f_files=200, f_ffree=120)
        output = io.StringIO()
        # The remote Linux collector is tested on Windows too, where statvfs is absent.
        with patch("builtins.open", side_effect=fake_open), patch("os.statvfs", return_value=stats, create=True), patch("time.sleep"), patch("time.monotonic", side_effect=[10.0, 10.25]), patch("sys.argv", ["collector", '["filesystems"]', "true"]), contextlib.redirect_stdout(output):
            runpy.run_path(str(SCRIPTS / "linux_metrics.py"))
        sample = json.loads(output.getvalue())
        self.assertEqual([f["id"] for f in sample["filesystems"]], ["/", "/data space"])
        self.assertEqual(sample["filesystems"][0]["used"], 600 * 4096)
        self.assertEqual(sample["filesystems"][0]["available"], 300 * 4096)
        self.assertEqual(sample["filesystems"][0]["inodesFree"], 120)
        self.assertEqual(sample["monotonic"] - sample["previous"]["monotonic"], 0.25)


    def test_antigravity_unknown_model_does_not_block_ssh_cursor(self):
        def varint(n):
            output = []
            while n >= 128:
                output.append((n & 127) | 128)
                n >>= 7
            return bytes(output + [n])
        def num(field, value):
            return varint(field << 3) + varint(value)
        def blob(field, value):
            return varint((field << 3) | 2) + varint(len(value)) + value

        with tempfile.TemporaryDirectory() as directory:
            root = pathlib.Path(directory)
            conversations = root / "conversations"
            conversations.mkdir()
            path = conversations / "fixture.db"
            db = sqlite3.connect(path)
            db.executescript("""
                CREATE TABLE trajectory_meta(cascade_id TEXT);
                INSERT INTO trajectory_meta VALUES('session');
                CREATE TABLE gen_metadata(data BLOB);
                CREATE TABLE executor_metadata(idx INTEGER, data BLOB);
                CREATE TABLE steps(idx INTEGER, status INTEGER, metadata BLOB);
            """)
            db.execute("INSERT INTO gen_metadata VALUES(?)",
                       (blob(1, blob(19, b"gemini-3.5-flash")) + num(2, 0),))
            db.execute("INSERT INTO executor_metadata VALUES(0, ?)",
                       (blob(10, blob(1, blob(28, b"gemini-3.5-flash-low"))),))
            db.execute("INSERT INTO executor_metadata VALUES(1, ?)", (b"\\xff",))
            for idx, numeric in [(0, 10), (1, 99)]:
                metadata = (blob(1, num(1, 1000)) + blob(8, num(1, 1010)) +
                            blob(9, num(1, numeric) + num(2, 100)))
                db.execute("INSERT INTO steps VALUES(?, 3, ?)", (idx, metadata))
            db.commit()
            db.close()

            def scan(cursors):
                request = dict(path=str(root), provider="antigravity", cursors=cursors)
                code = "import runpy; runpy.run_path(" + repr(str(SCRIPTS / "remote_history.py")) + ", init_globals={'REQUEST': " + repr(request) + "})"
                result = subprocess.run([sys.executable, "-c", code], capture_output=True,
                                        text=True, check=True)
                return [json.loads(line) for line in result.stdout.splitlines()]

            first = scan({})
            batch = next(frame for frame in first if frame["kind"] == "batch")
            done = first[-1]
            self.assertEqual([event["model"] for event in batch["events"]],
                             ["gemini-3.5-flash-low", "antigravity-unknown-99"])
            self.assertEqual(done["partial"], False)
            self.assertEqual(done["issues"][0]["code"], "unknownModel")
            self.assertIsNotNone(batch["cursor"])
            self.assertNotIn("private", json.dumps(first))
            second = scan({str(path): batch["cursor"]})
            self.assertEqual([frame["kind"] for frame in second], ["done"])

            # Corrupt records must remain retryable even with unknown-model steps.
            db = sqlite3.connect(path)
            db.execute("INSERT INTO steps VALUES(2, 3, ?)", (b"\\xff",))
            db.commit()
            db.close()
            retry = scan({str(path): batch["cursor"]})
            self.assertEqual(retry[-1]["partial"], True)
            self.assertEqual(next(f for f in retry if f["kind"] == "batch")["cursor"], None)

    def test_antigravity_uuid_join_and_qoder_auto_projection(self):
        def varint(n):
            output = []
            while n >= 128:
                output.append((n & 127) | 128)
                n >>= 7
            return bytes(output + [n])
        def num(field, value):
            return varint(field << 3) + varint(value)
        def blob(field, value):
            return varint((field << 3) | 2) + varint(len(value)) + value

        with tempfile.TemporaryDirectory() as directory:
            root = pathlib.Path(directory)
            conversations = root / "conversations"
            conversations.mkdir()
            db_path = conversations / "uuid.db"
            db = sqlite3.connect(db_path)
            db.executescript("""
                CREATE TABLE trajectory_meta(cascade_id TEXT);
                INSERT INTO trajectory_meta VALUES('uuid-session');
                CREATE TABLE gen_metadata(data BLOB);
                CREATE TABLE executor_metadata(idx INTEGER, data BLOB);
                CREATE TABLE steps(idx INTEGER, status INTEGER, metadata BLOB);
            """)
            db.execute("INSERT INTO executor_metadata VALUES(0, ?)",
                       (blob(9, b"exec-high") + blob(10, blob(1, blob(28, b"gemini-4-neon-high"))),))
            db.execute("INSERT INTO executor_metadata VALUES(1, ?)",
                       (blob(9, b"exec-xhigh") + blob(10, blob(1, blob(28, b"gemini-4-neon-xhigh"))),))
            db.execute("INSERT INTO gen_metadata VALUES(?)",
                       (blob(1, num(3, 1532) + blob(19, b"gemini-4-neon")) + num(2, 1) + blob(4, b"exec-high"),))
            db.execute("INSERT INTO gen_metadata VALUES(?)",
                       (blob(1, num(3, 1535) + blob(19, b"gemini-4-neon")) + num(2, 10) + blob(4, b"exec-xhigh"),))
            db.execute("INSERT INTO gen_metadata VALUES(?)",
                       (blob(1, num(3, 1535) + blob(19, b"gemini-4-neon")) + num(2, 12) + blob(4, b"exec-missing"),))
            for idx, numeric, uid in [(1, 1532, b"exec-high"), (5, 1532, b"exec-high"), (10, 1535, b"exec-xhigh"), (12, 1535, b"exec-missing"), (15, 1535, b"exec-xhigh"), (25, 1050, b"exec-high")]:
                metadata = blob(1, num(1, 1000)) + blob(8, num(1, 1010)) + blob(9, num(1, numeric) + num(2, 100)) + blob(12, uid)
                db.execute("INSERT INTO steps VALUES(?, 3, ?)", (idx, metadata))
            db.commit()
            db.close()

            request = dict(path=str(root), provider="antigravity", cursors={})
            code = "import runpy; runpy.run_path(" + repr(str(SCRIPTS / "remote_history.py")) + ", init_globals={'REQUEST': " + repr(request) + "})"
            result = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, check=True)
            frames = [json.loads(line) for line in result.stdout.splitlines()]
            batch = next(frame for frame in frames if frame["kind"] == "batch")
            self.assertEqual(
                [event["model"] for event in batch["events"]],
                [
                    "gemini-4-neon-high",
                    "gemini-4-neon-high",
                    "gemini-4-neon-xhigh",
                    "gemini-4-neon-xhigh",
                    "gemini-4-neon-xhigh",
                    "antigravity-unknown-1050",
                ],
            )

            # Remote Qoder projection retains runtime-config and user model hints even on oversized lines, without leaking prompt text.
            qoder_root = root / "qoder-cn"
            project = qoder_root / "projects" / "p"
            project.mkdir(parents=True)
            transcript = project / "s1.jsonl"
            transcript.write_text("\n".join([
                json.dumps({"type": "runtime-config", "sessionId": "s1", "model": "kmodel_latest", "timestamp": 1796040587719}),
                json.dumps({"type": "user", "sessionId": "s1", "businessModelKey": "dfmodel", "businessIdentity": {"model_key": "dfmodel", "secret": "private-id"}, "message": {"role": "user", "content": "private-prompt-" + ("z" * 70000)}}),
                json.dumps({"type": "assistant", "timestamp": "2026-11-30T12:10:00Z", "sessionId": "s1", "message": {"id": "m1", "model": "auto", "usage": {"input_tokens": 100, "output_tokens": 10, "cache_read_input_tokens": 20}}}),
            ]) + "\n", encoding="utf-8")
            qreq = dict(path=str(qoder_root), provider="qoder-cn", cursors={})
            qcode = "import runpy; runpy.run_path(" + repr(str(SCRIPTS / "remote_history.py")) + ", init_globals={'REQUEST': " + repr(qreq) + "})"
            qres = subprocess.run([sys.executable, "-c", qcode], capture_output=True, text=True, check=True)
            qframes = [json.loads(line) for line in qres.stdout.splitlines()]
            qbatch = next(frame for frame in qframes if frame["kind"] == "batch")
            self.assertEqual([e["type"] for e in qbatch["events"]], ["runtime-config", "user", "assistant"])
            self.assertEqual(qbatch["events"][0]["model"], "kmodel_latest")
            self.assertEqual(qbatch["events"][1]["businessModelKey"], "dfmodel")
            self.assertEqual(qbatch["events"][1]["businessIdentity"], {"model_key": "dfmodel"})
            self.assertNotIn("private-prompt", qres.stdout)
            self.assertNotIn("private-id", qres.stdout)

if __name__ == "__main__":
    unittest.main()
