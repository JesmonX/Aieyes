#!/usr/bin/env python3
"""Controlled A/B benchmark for Aieyes power (wakeups/CSW/power), CPU, and memory.

Uses isolated temporary data directories only; never touches /Applications/Aieyes.app
or ~/Library/Application Support/Aieyes.
"""
from __future__ import annotations
import argparse
import json
import os
import re
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path


def parse_size_bytes(raw: str) -> int:
    raw = raw.strip().rstrip("+-")
    if not raw or raw == "N/A":
        return 0
    m = re.match(r"^([0-9.]+)([BKMGTP]?)$", raw, re.I)
    if not m:
        return 0
    val = float(m.group(1))
    unit = m.group(2).upper()
    mult = {"": 1, "B": 1, "K": 1024, "M": 1024**2, "G": 1024**3, "T": 1024**4}.get(unit, 1)
    return int(val * mult)


def parse_int(raw: str) -> int:
    raw = raw.strip().rstrip("+-")
    if "/" in raw:
        raw = raw.split("/")[0]
    try:
        return int(raw)
    except ValueError:
        return 0


def parse_cpu_time_ms(raw: str) -> float:
    raw = raw.strip()
    # Formats: MM:SS.cc or HH:MM:SS or H:MM.cc
    parts = raw.split(":")
    try:
        if len(parts) == 2:
            return (int(parts[0]) * 60.0 + float(parts[1])) * 1000.0
        if len(parts) == 3:
            return (int(parts[0]) * 3600.0 + int(parts[1]) * 60.0 + float(parts[2])) * 1000.0
    except ValueError:
        pass
    return 0.0


def sample_pid_window(pid: int, duration_s: float) -> dict:
    """Measure CPU ms, IDLEW delta, CSW delta, POWER, MEM, RSS, and threads via macOS top + ps."""
    def ps_cpu_rss(p: int) -> tuple[float, int]:
        out = subprocess.check_output(["ps", "-o", "time=,rss=", "-p", str(p)], text=True).strip()
        if not out:
            return 0.0, 0
        toks = out.split()
        return parse_cpu_time_ms(toks[0]), int(toks[1]) * 1024

    def parse_top_row(txt: str, p: int) -> list[dict]:
        rows = []
        for line in txt.splitlines():
            s = line.strip()
            if not s or not s.startswith(f"{p} "):
                continue
            toks = s.split()
            # PID CPU TIME IDLEW POWER MEM #TH CSW
            if len(toks) >= 8:
                rows.append({
                    "cpu_pct": float(toks[1]) if toks[1].replace(".", "", 1).isdigit() else 0.0,
                    "time_ms": parse_cpu_time_ms(toks[2]),
                    "idlew": parse_int(toks[3]),
                    "power": float(toks[4]) if toks[4].replace(".", "", 1).isdigit() else 0.0,
                    "mem_bytes": parse_size_bytes(toks[5]),
                    "threads": parse_int(toks[6]),
                    "csw": parse_int(toks[7]),
                })
        return rows

    cpu_before, rss_before = ps_cpu_rss(pid)
    t0 = time.monotonic()
    # top -l 2 -s <sec> prints baseline immediately then waits <sec> and prints second sample
    interval = max(1, int(round(duration_s)))
    top_out = subprocess.check_output(
        ["top", "-l", "2", "-s", str(interval), "-pid", str(pid),
         "-stats", "pid,cpu,time,idlew,power,mem,threads,csw"],
        text=True,
        stderr=subprocess.DEVNULL,
    )
    elapsed = time.monotonic() - t0
    cpu_after, rss_after = ps_cpu_rss(pid)
    rows = parse_top_row(top_out, pid)
    if len(rows) >= 2:
        first, last = rows[0], rows[-1]
        idlew_delta = max(0, last["idlew"] - first["idlew"])
        csw_delta = max(0, last["csw"] - first["csw"])
        cpu_ms = max(0.0, last["time_ms"] - first["time_ms"])
        if cpu_ms == 0.0 and cpu_after > cpu_before:
            cpu_ms = cpu_after - cpu_before
        return {
            "durationSec": round(elapsed, 2),
            "cpuMs": round(cpu_ms, 2),
            "cpuPercent": round(last["cpu_pct"], 2),
            "idleWakeups": idlew_delta,
            "idleWakeupsPerSec": round(idlew_delta / max(0.1, elapsed), 2),
            "contextSwitches": csw_delta,
            "contextSwitchesPerSec": round(csw_delta / max(0.1, elapsed), 2),
            "powerScore": round(last["power"], 2),
            "memBytes": last["mem_bytes"],
            "rssBytes": rss_after,
            "threads": last["threads"],
        }
    return {
        "durationSec": round(elapsed, 2),
        "cpuMs": round(max(0.0, cpu_after - cpu_before), 2),
        "rssBytes": rss_after,
    }


class RpcClient:
    def __init__(self, core_bin: str, data_dir: str, extra_args: list[str] | None = None):
        env = os.environ.copy()
        env["AIEYES_DATA_DIR"] = data_dir
        env["AIEYES_AUTO_SCAN"] = "off"
        args = [core_bin, "--data-dir", data_dir] + (extra_args or ["--no-background-workers"])
        self.proc = subprocess.Popen(
            args,
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            env=env,
        )
        self.next_id = 1

    def call(self, method: str, params: dict | None = None) -> tuple[dict, float]:
        req_id = self.next_id
        self.next_id += 1
        payload = json.dumps({"jsonrpc": "2.0", "id": req_id, "method": method, "params": params or {}}) + "\n"
        t0 = time.perf_counter()
        self.proc.stdin.write(payload.encode("utf-8"))
        self.proc.stdin.flush()
        while True:
            line = self.proc.stdout.readline()
            if not line:
                raise RuntimeError(f"core exited unexpectedly during {method}")
            msg = json.loads(line.decode("utf-8"))
            if msg.get("id") == req_id:
                dt_ms = (time.perf_counter() - t0) * 1000.0
                if "error" in msg:
                    raise RuntimeError(f"RPC {method} error: {msg['error']}")
                return msg.get("result"), dt_ms

    def close(self):
        try:
            if self.proc.stdin:
                self.proc.stdin.close()
        except Exception:
            pass
        try:
            self.proc.wait(timeout=3)
        except Exception:
            self.proc.kill()
            self.proc.wait()


def count_sqlite_data_version_changes(db_path: Path, duration_s: float) -> dict:
    """Poll SQLite PRAGMA data_version + WAL mtime to count cross-process write transactions."""
    conn = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True)
    wal_path = Path(str(db_path) + "-wal")
    last_ver = conn.execute("PRAGMA data_version").fetchone()[0]
    last_wal = (wal_path.stat().st_mtime_ns, wal_path.stat().st_size) if wal_path.exists() else (0, 0)
    changes = 0
    wal_changes = 0
    end = time.monotonic() + duration_s
    while time.monotonic() < end:
        time.sleep(0.2)
        ver = conn.execute("PRAGMA data_version").fetchone()[0]
        if ver != last_ver:
            changes += 1
            last_ver = ver
        cur_wal = (wal_path.stat().st_mtime_ns, wal_path.stat().st_size) if wal_path.exists() else (0, 0)
        if cur_wal != last_wal:
            wal_changes += 1
            last_wal = cur_wal
    conn.close()
    return {"dataVersionChanges": changes, "walMutations": wal_changes}


def bench_channels_idle(core_bin: str, duration_s: float) -> dict:
    tmp = tempfile.mkdtemp(prefix="aieyes-bench-chan-")
    try:
        client = RpcClient(core_bin, tmp, ["--no-background-workers"])
        try:
            client.call("hello")
            client.call("channels.start")
            time.sleep(1.5)  # warm up threads & initial workerError clear
            db_path = Path(tmp) / "aieyes.sqlite"
            db_stats = {}
            t = threading.Thread(
                target=lambda: db_stats.update(count_sqlite_data_version_changes(db_path, duration_s))
            )
            t.start()
            metrics = sample_pid_window(client.proc.pid, duration_s)
            t.join()
            metrics.update(db_stats)
            return metrics
        finally:
            client.close()
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


def make_synthetic_sessions(root: Path, count: int = 60, active: bool = True) -> Path:
    codex_dir = root / "codex_home"
    day_dir = codex_dir / "sessions" / "2026" / "12" / "29"
    day_dir.mkdir(parents=True, exist_ok=True)
    now_ms = int(time.time() * 1000)
    for i in range(count):
        p = day_dir / f"rollout-2026-12-29T10-00-{i:02d}-00000000-0000-4000-8000-{i:012d}.jsonl"
        ts = now_ms - (i + 1) * 600_000
        lines = [
            json.dumps({"timestamp": ts, "type": "session_meta", "payload": {"id": f"00000000-0000-4000-8000-{i:012d}", "cwd": "/tmp/project", "originator": "codex_cli_rs"}}),
            json.dumps({"timestamp": ts + 1000, "type": "turn_context", "payload": {"turn_id": f"turn-{i}", "cwd": "/tmp/project"}}),
            json.dumps({"timestamp": ts + 2000, "type": "event_msg", "payload": {"type": "task_complete", "turn_id": f"turn-{i}"}}),
        ]
        p.write_text("\n".join(lines) + "\n", encoding="utf-8")
    if active:
        p = day_dir / "rollout-2026-12-29T11-00-00-11111111-2222-4333-8444-555555555555.jsonl"
        lines = [
            json.dumps({"timestamp": now_ms - 5000, "type": "session_meta", "payload": {"id": "11111111-2222-4333-8444-555555555555", "cwd": "/tmp/active", "originator": "codex_cli_rs"}}),
            json.dumps({"timestamp": now_ms - 4000, "type": "turn_context", "payload": {"turn_id": "turn-active", "cwd": "/tmp/active"}}),
            json.dumps({"timestamp": now_ms - 2000, "type": "event_msg", "payload": {"type": "task_started", "turn_id": "turn-active"}}),
        ]
        p.write_text("\n".join(lines) + "\n", encoding="utf-8")
    return codex_dir


def bench_sessions_poll(core_bin: str, duration_s: float, interval_s: float, active: bool) -> dict:
    tmp = tempfile.mkdtemp(prefix="aieyes-bench-sess-")
    try:
        codex_dir = make_synthetic_sessions(Path(tmp), count=60, active=active)
        client = RpcClient(core_bin, tmp, ["--no-background-workers"])
        try:
            settings, _ = client.call("settings.get")
            settings["sources"] = [{
                "id": "bench-codex",
                "provider": "codex",
                "name": "Codex Bench",
                "path": str(codex_dir),
                "enabled": True,
                "sessionEnabled": True,
            }]
            client.call("settings.save", settings)
            # Warm up discovery & FSEvents watcher
            client.call("sessions.list")
            time.sleep(0.5)
            client.call("sessions.list")

            latencies = []
            stop_evt = threading.Event()

            def poller():
                while not stop_evt.is_set():
                    t_start = time.monotonic()
                    try:
                        _, dt = client.call("sessions.list")
                        latencies.append(dt)
                    except Exception:
                        break
                    rem = interval_s - (time.monotonic() - t_start)
                    if rem > 0:
                        stop_evt.wait(rem)

            thread = threading.Thread(target=poller, daemon=True)
            thread.start()
            metrics = sample_pid_window(client.proc.pid, duration_s)
            stop_evt.set()
            thread.join(timeout=5)
            latencies.sort()
            metrics["calls"] = len(latencies)
            if latencies:
                metrics["rpcP50Ms"] = round(latencies[len(latencies) // 2], 2)
                metrics["rpcP95Ms"] = round(latencies[min(len(latencies) - 1, int(len(latencies) * 0.95))], 2)
                metrics["rpcMeanMs"] = round(sum(latencies) / len(latencies), 2)
            return metrics
        finally:
            client.close()
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


def bench_quota_resume_idle(core_bin: str, duration_s: float) -> dict:
    tmp = tempfile.mkdtemp(prefix="aieyes-bench-qr-")
    try:
        # Disable auto-scan & price sync via --no-background-workers + --quota-auto-resume
        # so we isolate quota_resume thread behavior cleanly
        client = RpcClient(core_bin, tmp, ["--no-background-workers", "--quota-auto-resume"])
        try:
            client.call("hello")
            time.sleep(1.5)  # allow first tick cleanup
            db_path = Path(tmp) / "aieyes.sqlite"
            db_stats = {}
            t = threading.Thread(
                target=lambda: db_stats.update(count_sqlite_data_version_changes(db_path, duration_s))
            )
            t.start()
            metrics = sample_pid_window(client.proc.pid, duration_s)
            t.join()
            metrics.update(db_stats)
            return metrics
        finally:
            client.close()
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


def run_ui_driver(ui_driver: str, core_bin: str, duration_s: float) -> dict:
    tmp = tempfile.mkdtemp(prefix="aieyes-bench-ui-")
    try:
        out_json = Path(tmp) / "ui-report.json"
        env = os.environ.copy()
        env["AIEYES_CORE_PATH"] = core_bin
        env["AIEYES_DATA_DIR"] = str(Path(tmp) / "data")
        env["AIEYES_AUTO_SCAN"] = "off"
        proc = subprocess.run(
            [ui_driver, str(out_json), str(int(duration_s))],
            env=env,
            capture_output=True,
            text=True,
            timeout=max(60, int(duration_s) * 4 + 30),
        )
        if proc.returncode != 0:
            return {"error": f"UI driver failed ({proc.returncode}): {proc.stderr[-800:]}"}
        return json.loads(out_json.read_text(encoding="utf-8"))
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--core", required=True, help="Path to aieyes-core binary")
    ap.add_argument("--ui-driver", default=None, help="Optional path to verify-power-cpu-mem binary")
    ap.add_argument("--duration", type=float, default=16.0, help="Measurement window seconds per scenario")
    ap.add_argument("--output", required=True, help="Output JSON path")
    args = ap.parse_args()

    core = str(Path(args.core).resolve())
    report = {
        "coreBinary": core,
        "durationSec": args.duration,
        "timestamp": time.strftime("%Y-%m-%dT%H:%M:%S%z"),
        "scenarios": {},
    }

    print(f"[1/4] Channels idle ({args.duration}s)...", flush=True)
    report["scenarios"]["channels_idle"] = bench_channels_idle(core, args.duration)

    print(f"[2/4] sessions.list 1Hz active ({args.duration}s)...", flush=True)
    report["scenarios"]["sessions_1hz_active"] = bench_sessions_poll(core, args.duration, 1.0, active=True)

    print(f"[3/4] quota_resume idle ({args.duration}s)...", flush=True)
    report["scenarios"]["quota_resume_idle"] = bench_quota_resume_idle(core, args.duration)

    if args.ui_driver:
        print(f"[4/4] macOS UI driver ({args.duration}s)...", flush=True)
        report["scenarios"]["macos_ui"] = run_ui_driver(str(Path(args.ui_driver).resolve()), core, args.duration)
    else:
        print("[4/4] Skipping macOS UI driver (not provided)", flush=True)

    out = Path(args.output)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(report, indent=2, sort_keys=True), encoding="utf-8")
    print(f"Wrote {out}")
    print(json.dumps(report["scenarios"], indent=2))


if __name__ == "__main__":
    main()
