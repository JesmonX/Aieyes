#!/usr/bin/env python3
"""Phase 2 A/B verification:
1) Single-daemon multiplexed aieyes-core (AIEYES_CORE_MULTIPLEX=1) vs legacy multi-process (0)
2) GPU/WindowServer compositing: legacy 60fps dynamic shadow-blur vs Phase 2 fixed-radius + vector halo (15/20fps)
"""
from __future__ import annotations
import argparse
import json
import os
import re
import shutil
import subprocess
import tempfile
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
    mult = {"": 1, "B": 1, "K": 1024, "M": 1024**2, "G": 1024**3, "T": 1024**4}.get(m.group(2).upper(), 1)
    return int(val * mult)


def parse_int(raw: str) -> int:
    raw = raw.strip().rstrip("+-").split("/")[0]
    try:
        return int(raw)
    except ValueError:
        return 0


def parse_cpu_time_ms(raw: str) -> float:
    parts = raw.strip().split(":")
    try:
        if len(parts) == 2:
            return (int(parts[0]) * 60.0 + float(parts[1])) * 1000.0
        if len(parts) == 3:
            return (int(parts[0]) * 3600.0 + int(parts[1]) * 60.0 + float(parts[2])) * 1000.0
    except ValueError:
        pass
    return 0.0


def find_windowserver_pid() -> int:
    out = subprocess.check_output(["pgrep", "-x", "WindowServer"], text=True).strip()
    return int(out.splitlines()[0])


def sample_two_pids(pid_a: int, pid_b: int, duration_s: int) -> dict:
    """Simultaneously sample UI driver PID and WindowServer PID via one `top` invocation."""
    t0 = time.monotonic()
    out = subprocess.check_output(
        ["top", "-l", "2", "-s", str(duration_s), "-stats", "pid,cpu,time,idlew,power,mem,threads,csw"],
        text=True,
        stderr=subprocess.DEVNULL,
    )
    elapsed = time.monotonic() - t0
    samples = {pid_a: [], pid_b: []}
    for line in out.splitlines():
        s = line.strip()
        if not s:
            continue
        toks = s.split()
        if len(toks) < 8 or not toks[0].isdigit():
            continue
        p = int(toks[0])
        if p in samples:
            samples[p].append({
                "cpuPct": float(toks[1]) if toks[1].replace(".", "", 1).isdigit() else 0.0,
                "timeMs": parse_cpu_time_ms(toks[2]),
                "idlew": parse_int(toks[3]),
                "power": float(toks[4]) if toks[4].replace(".", "", 1).isdigit() else 0.0,
                "memBytes": parse_size_bytes(toks[5]),
                "threads": parse_int(toks[6]),
                "csw": parse_int(toks[7]),
            })

    def summarize(rows: list[dict]) -> dict:
        if len(rows) < 2:
            return {}
        a, b = rows[0], rows[-1]
        return {
            "durationSec": round(elapsed, 2),
            "cpuMs": round(max(0.0, b["timeMs"] - a["timeMs"]), 2),
            "cpuPercent": round(b["cpuPct"], 2),
            "powerScore": round(b["power"], 2),
            "idleWakeups": max(0, b["idlew"] - a["idlew"]),
            "idleWakeupsPerSec": round(max(0, b["idlew"] - a["idlew"]) / max(0.1, elapsed), 2),
            "contextSwitches": max(0, b["csw"] - a["csw"]),
            "contextSwitchesPerSec": round(max(0, b["csw"] - a["csw"]) / max(0.1, elapsed), 2),
            "memBytes": b["memBytes"],
            "threads": b["threads"],
        }

    return {"ui": summarize(samples[pid_a]), "windowServer": summarize(samples[pid_b])}


def run_multiplex_compare(driver: str, core: str, duration_s: int, multiplex: bool) -> dict:
    tmp = tempfile.mkdtemp(prefix="aieyes-p2-mux-")
    try:
        out_json = Path(tmp) / "ui.json"
        env = os.environ.copy()
        env["AIEYES_CORE_PATH"] = core
        env["AIEYES_DATA_DIR"] = str(Path(tmp) / "data")
        env["AIEYES_AUTO_SCAN"] = "off"
        env["AIEYES_CORE_MULTIPLEX"] = "1" if multiplex else "0"
        proc = subprocess.run(
            [driver, str(out_json), str(duration_s)],
            env=env,
            capture_output=True,
            text=True,
            timeout=duration_s * 4 + 45,
        )
        if proc.returncode != 0:
            raise RuntimeError(f"driver failed ({proc.returncode}): {proc.stderr[-800:]}")
        return json.loads(out_json.read_text(encoding="utf-8"))["appModelIdle"]
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


def run_gpu_compare(driver: str, mode: str, sample_s: int) -> dict:
    ws_pid = find_windowserver_pid()
    proc = subprocess.Popen(
        [driver, "--gpu-bench", mode, str(sample_s + 5)],
        stdout=subprocess.PIPE,
        stderr=subprocess.DEVNULL,
        text=True,
    )
    try:
        ready = proc.stdout.readline().strip()
        if not ready.startswith("GPU_BENCH_READY"):
            raise RuntimeError(f"unexpected GPU bench output: {ready!r}")
        time.sleep(1.0)  # settle window creation
        metrics = sample_two_pids(proc.pid, ws_pid, sample_s)
        proc.wait(timeout=sample_s + 15)
        return metrics
    finally:
        if proc.poll() is None:
            proc.kill()
            proc.wait()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--core", required=True)
    ap.add_argument("--ui-driver", required=True)
    ap.add_argument("--rounds", type=int, default=2)
    ap.add_argument("--output", required=True)
    args = ap.parse_args()

    core = str(Path(args.core).resolve())
    driver = str(Path(args.ui_driver).resolve())
    report = {
        "coreBinary": core,
        "uiDriver": driver,
        "timestamp": time.strftime("%Y-%m-%dT%H:%M:%S%z"),
        "multiplexComparison": [],
        "gpuCompositingComparison": [],
    }

    for r in range(1, args.rounds + 1):
        print(f"[Round {r}/{args.rounds}] Multi-process (legacy=0)...", flush=True)
        legacy = run_multiplex_compare(driver, core, 12, multiplex=False)
        print(f"[Round {r}/{args.rounds}] Single-daemon (multiplex=1)...", flush=True)
        mux = run_multiplex_compare(driver, core, 12, multiplex=True)
        report["multiplexComparison"].append({"round": r, "legacyMultiProcess": legacy, "singleDaemonMultiplex": mux})

        print(f"[Round {r}/{args.rounds}] WindowServer desktop baseline (no bench window)...", flush=True)
        ws_pid = find_windowserver_pid()
        gpu_base = sample_two_pids(os.getpid(), ws_pid, 10)["windowServer"]
        print(f"[Round {r}/{args.rounds}] GPU/WindowServer compositing legacy (60fps shadow blur)...", flush=True)
        gpu_legacy = run_gpu_compare(driver, "legacy", 10)
        print(f"[Round {r}/{args.rounds}] GPU/WindowServer compositing optimized (pre-rendered glow + vector halo 15/20fps)...", flush=True)
        gpu_opt = run_gpu_compare(driver, "production", 10)
        report["gpuCompositingComparison"].append({
            "round": r,
            "desktopBaselineWindowServer": gpu_base,
            "legacy60fpsBlur": gpu_legacy,
            "optimizedPreRenderedVector": gpu_opt,
        })

    out = Path(args.output)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(report, indent=2, sort_keys=True), encoding="utf-8")
    print(f"Wrote {out}")
    print(json.dumps(report, indent=2))


if __name__ == "__main__":
    main()
