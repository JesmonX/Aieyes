import json
import math
import os
import re
import subprocess
import sys
import time

try:
    import pwd
except ImportError:
    pwd = None

enabled = set(json.loads(sys.argv[1]))
out = {"timestamp": time.time(), "monotonic": time.monotonic(), "errors": {}}

def read(path):
    with open(path) as stream:
        return stream.read()

def collect(name, operation):
    if name in enabled:
        try:
            out[name] = operation()
        except (OSError, ValueError, subprocess.SubprocessError, IndexError) as error:
            out["errors"][name] = type(error).__name__

out["bootId"] = read("/proc/sys/kernel/random/boot_id").strip()
out["uptime"] = float(read("/proc/uptime").split()[0])
out["load"] = [float(v) for v in read("/proc/loadavg").split()[:3]]

def cpu():
    result = []
    for line in read("/proc/stat").splitlines():
        fields = line.split()
        if fields[0].startswith("cpu"):
            values = [int(v) for v in fields[1:9]]
            values += [0] * (8 - len(values))
            result.append({"id": fields[0], "total": sum(values), "idle": values[3] + values[4],
                           "user": values[0] + values[1], "system": values[2], "iowait": values[4], "steal": values[7]})
    return result

def memory():
    values = {}
    for line in read("/proc/meminfo").splitlines():
        fields = line.replace(":", "").split()
        values[fields[0]] = int(fields[1]) * 1024
    return {"total": values["MemTotal"], "available": values.get("MemAvailable", values.get("MemFree", 0)),
            "cached": values.get("Cached", 0), "buffers": values.get("Buffers", 0),
            "swapTotal": values.get("SwapTotal", 0), "swapFree": values.get("SwapFree", 0)}

def unescape(value):
    return re.sub(r"\\([0-7]{3})", lambda m: chr(int(m.group(1), 8)), value)

def filesystems():
    result = []
    skip = {"proc", "sysfs", "devpts", "cgroup", "cgroup2", "securityfs", "debugfs", "tracefs", "pstore", "configfs", "mqueue", "hugetlbfs", "fusectl", "autofs", "rpc_pipefs", "binfmt_misc"}
    for line in read("/proc/mounts").splitlines():
        fields = line.split()
        if fields[2] in skip:
            continue
        path = unescape(fields[1])
        try:
            stats = os.statvfs(path)
        except OSError:
            continue
        if not stats.f_blocks:
            continue
        result.append({"id": path, "device": unescape(fields[0]), "type": fields[2],
                       "total": stats.f_blocks * stats.f_frsize, "available": stats.f_bavail * stats.f_frsize,
                       "used": (stats.f_blocks - stats.f_bfree) * stats.f_frsize,
                       "inodes": stats.f_files, "inodesFree": stats.f_ffree})
    return result

def disks():
    result = []
    for line in read("/proc/diskstats").splitlines():
        f = line.split()
        if len(f) >= 14 and not f[2].startswith(("loop", "ram")):
            result.append({"id": f[2], "reads": int(f[3]), "readBytes": int(f[5]) * 512,
                           "writes": int(f[7]), "writeBytes": int(f[9]) * 512, "busyMs": int(f[12])})
    return result

def network():
    result = []
    for line in read("/proc/net/dev").splitlines()[2:]:
        name, counts = line.split(":", 1)
        f = counts.split()
        result.append({"id": name.strip(), "rxBytes": int(f[0]), "rxPackets": int(f[1]), "rxErrors": int(f[2]),
                       "rxDrops": int(f[3]), "txBytes": int(f[8]), "txPackets": int(f[9]), "txErrors": int(f[10]), "txDrops": int(f[11])})
    return result

def _query_gpu_apps(kind):
    try:
        process = subprocess.run(["nvidia-smi", "--query-" + kind + "=gpu_uuid,pid,used_gpu_memory",
                                  "--format=csv,noheader,nounits"], capture_output=True, text=True, timeout=5, check=True)
    except (OSError, ValueError, subprocess.SubprocessError):
        return  # Process queries are optional; retain the device totals.
    for line in process.stdout.splitlines():
        try:
            uuid, pid, mib = (part.strip() for part in line.split(","))
            pid, mib = int(pid), float(mib)
        except ValueError:
            continue
        if 0 < pid <= 2147483647 and math.isfinite(mib) and mib > 0:
            yield uuid, pid, mib

def _gpu_users(devices):
    by_gpu_pid = {}
    for kind in ("compute-apps", "graphics-apps"):
        for uuid, pid, mib in _query_gpu_apps(kind):
            if uuid in devices:
                # A C+G process may appear in both queries.
                by_gpu_pid[uuid, pid] = max(mib, by_gpu_pid.get((uuid, pid), 0))
        if not any((gpu["memoryUsedMiB"] or 0) - sum(size for (key, _), size in by_gpu_pid.items() if key == uuid) > 128
                   for uuid, gpu in devices.items()):
            break

    owners, names = {}, {}
    for pid in {pid for _, pid in by_gpu_pid}:
        try:
            uid = os.stat(f"/proc/{pid}").st_uid
        except OSError:
            continue  # Exited or hidden by /proc permissions.
        if uid not in names:
            try:
                names[uid] = pwd.getpwuid(uid).pw_name if pwd else f"uid:{uid}"
            except (KeyError, OSError, OverflowError):
                names[uid] = f"uid:{uid}"
        owners[pid] = names[uid]
    totals = {}
    for (uuid, pid), mib in by_gpu_pid.items():
        user = owners.get(pid)
        if user:
            users = totals.setdefault(uuid, {})
            users[user] = users.get(user, 0) + mib
    for uuid, users in totals.items():
        devices[uuid]["memoryUsers"] = [{"user": name, "memoryUsedMiB": size}
                                        for name, size in sorted(users.items(), key=lambda item: (-item[1], item[0]))]

def gpu(include_users=True):
    fields = "index,name,utilization.gpu,memory.used,memory.total,temperature.gpu,power.draw,uuid"
    devices = {}
    process = subprocess.run(["nvidia-smi", "--query-gpu=" + fields, "--format=csv,noheader,nounits"],
                             capture_output=True, text=True, timeout=5, check=True)
    result = []
    for line in process.stdout.splitlines():
        f = [v.strip() for v in line.split(",")]
        number = lambda index: float(f[index]) if re.fullmatch(r"[0-9.]+", f[index]) else None
        result.append({"id": f[0], "name": f[1], "utilization": number(2), "memoryUsedMiB": number(3),
                       "memoryTotalMiB": number(4), "temperature": number(5), "powerWatts": number(6)})
        if len(f) == 8 and f[7] not in ("", "N/A", "[N/A]"):
            devices[f[7]] = result[-1]
    if (include_users and devices and (len(result) >= 2 or
            sum(g["memoryTotalMiB"] or 0 for g in result) * 1048576 >= 48_000_000_000)
            and any((g["memoryUsedMiB"] or 0) > 0 for g in result)):
        _gpu_users(devices)
    return result

def addresses():
    # Raw interface addresses; the core filters loopback, link-local and virtual interfaces.
    rows = []
    try:
        process = subprocess.run(["ip", "-o", "addr", "show"], capture_output=True, text=True, timeout=2, check=True)
        for line in process.stdout.splitlines():
            f = line.split()
            if len(f) >= 4 and f[2] in ("inet", "inet6") and "/" in f[3]:
                rows.append({"interface": f[1].split("@")[0], "family": "ipv4" if f[2] == "inet" else "ipv6", "address": f[3].split("/")[0]})
    except (OSError, ValueError, subprocess.SubprocessError):
        rows = []
    if rows:
        return rows
    try:
        import ipaddress
        for line in read("/proc/net/if_inet6").splitlines():
            f = line.split()
            if len(f) == 6 and len(f[0]) == 32:
                text = ":".join(f[0][i:i + 4] for i in range(0, 32, 4))
                rows.append({"interface": f[5], "family": "ipv6", "address": str(ipaddress.ip_address(text))})
    except (OSError, ValueError):
        pass
    try:
        import fcntl
        import socket
        import struct
        probe = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        try:
            for line in read("/proc/net/dev").splitlines()[2:]:
                name = line.split(":", 1)[0].strip()
                try:
                    packed = fcntl.ioctl(probe.fileno(), 0x8915, struct.pack("256s", name[:15].encode()))
                    rows.insert(0, {"interface": name, "family": "ipv4", "address": socket.inet_ntoa(packed[20:24])})
                except OSError:
                    continue
        finally:
            probe.close()
    except (OSError, ValueError, ImportError):
        pass
    return rows

warm = len(sys.argv) > 2 and sys.argv[2] == "true"
for key, function in (("cpu", cpu), ("memory", memory), ("filesystems", filesystems), ("disk", disks), ("network", network), ("gpu", lambda: gpu(include_users=not warm))):
    collect(key, function)
host_addresses = addresses()
if warm:
    previous = dict(out)
    time.sleep(0.25)
    out = {"timestamp": time.time(), "monotonic": time.monotonic(), "errors": {},
           "bootId": previous["bootId"], "uptime": previous["uptime"], "load": previous["load"]}
    for key, function in (("cpu", cpu), ("memory", memory), ("filesystems", filesystems), ("disk", disks), ("network", network), ("gpu", gpu)):
        collect(key, function)
    out["previous"] = previous
out["addresses"] = host_addresses
print(json.dumps(out, separators=(",", ":")))
