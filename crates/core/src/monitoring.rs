//! Native local sampling and the shared default device selection policy.
use crate::models::Host;
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};
use std::time::{Duration, Instant};
use sysinfo::{Disks, Networks, System};

pub fn recommended_filesystem(row: &Value) -> bool {
    let path = row["id"]
        .as_str()
        .unwrap_or("")
        .replace('\\', "/")
        .to_lowercase();
    let kind = row["type"].as_str().unwrap_or("").to_lowercase();
    !crate::contracts::EXCLUDED_FS_TYPES.contains(&kind.as_str())
        && !crate::contracts::EXCLUDED_FS_PATHS
            .iter()
            .any(|prefix| path == *prefix || path.starts_with(&format!("{prefix}/")))
}

/// Interfaces created for containers, VMs and bridges; their addresses are not how a host is reached.
const VIRTUAL_INTERFACES: &[&str] = &[
    "docker",
    "br-",
    "veth",
    "virbr",
    "cni",
    "flannel",
    "cali",
    "kube-",
    "lxcbr",
    "lxdbr",
    "podman",
    "vmnet",
    "vboxnet",
    "vethernet",
    "vmware",
    "virtualbox",
    "hyper-v",
];

/// Keeps reachable unicast addresses: no loopback, link-local or virtual interfaces; IPv4 first, no duplicates.
pub fn normalize_addresses(sample: &mut Value) {
    let Some(rows) = sample.get("addresses").and_then(Value::as_array) else {
        return;
    };
    let mut seen = std::collections::HashSet::new();
    let (mut v4, mut v6) = (Vec::new(), Vec::new());
    for row in rows {
        let interface = row["interface"].as_str().unwrap_or("");
        let lower = interface.to_lowercase();
        if VIRTUAL_INTERFACES
            .iter()
            .any(|prefix| lower.starts_with(prefix) || (prefix.len() > 6 && lower.contains(prefix)))
        {
            continue;
        }
        let Some(Ok(ip)) = row["address"].as_str().map(|text| {
            text.split('%')
                .next()
                .unwrap_or("")
                .parse::<std::net::IpAddr>()
        }) else {
            continue;
        };
        let reachable = match ip {
            std::net::IpAddr::V4(a) => {
                !a.is_loopback()
                    && !a.is_link_local()
                    && !a.is_unspecified()
                    && !a.is_multicast()
                    && !a.is_broadcast()
            }
            std::net::IpAddr::V6(a) => {
                !a.is_loopback()
                    && !a.is_unspecified()
                    && !a.is_multicast()
                    && (a.segments()[0] & 0xffc0) != 0xfe80
            }
        };
        if !reachable || !seen.insert(ip) {
            continue;
        }
        let entry = json!({"interface": interface, "family": if ip.is_ipv4() { "ipv4" } else { "ipv6" }, "address": ip.to_string()});
        if ip.is_ipv4() {
            v4.push(entry)
        } else {
            v6.push(entry)
        }
    }
    v4.extend(v6);
    sample["addresses"] = json!(v4);
}

pub fn filter_devices(sample: &mut Value, host: &Host) {
    normalize_addresses(sample);
    // Eligibility belongs to the machine, even when only one card is selected.
    if let Some(gpus) = sample["gpu"].as_array()
        && is_high_vram_gpus(gpus)
    {
        sample["highVramHost"] = json!(true);
    }
    for group in ["cpu", "gpu", "filesystems", "disk", "network"] {
        let selected: Vec<_> = host
            .devices
            .iter()
            .filter(|s| s.starts_with(&format!("{group}:")))
            .collect();
        if let Some(rows) = sample[group].as_array_mut() {
            rows.retain(|row| {
                if group == "cpu" && row["id"] == "cpu" {
                    return true;
                }
                if selected
                    .iter()
                    .any(|id| id.as_str() == format!("{group}:__all__"))
                {
                    return true;
                }
                if selected.is_empty() {
                    return group != "filesystems" || recommended_filesystem(row);
                }
                selected.iter().any(|id| {
                    id.as_str() == format!("{group}:{}", row["id"].as_str().unwrap_or(""))
                })
            });
        }
    }
}

pub struct LocalSampler {
    system: System,
    disks: Disks,
    networks: Networks,
    clock: Instant,
    warmed: bool,
}
impl Default for LocalSampler {
    fn default() -> Self {
        Self {
            system: System::new(),
            disks: Disks::new(),
            networks: Networks::new(),
            clock: Instant::now(),
            warmed: false,
        }
    }
}
impl LocalSampler {
    pub fn sample(&mut self, metrics: &[String]) -> Value {
        let enabled = |key: &str| metrics.iter().any(|m| m == key);
        let mut result = json!({"timestamp":crate::models::now(),"monotonic":self.clock.elapsed().as_secs_f64(),
            "bootId":System::boot_time().to_string(),"uptime":System::uptime(),"load":[],"errors":{}});
        #[cfg(unix)]
        {
            let load = System::load_average();
            result["load"] = json!([load.one, load.five, load.fifteen]);
        }
        if enabled("cpu") {
            self.system.refresh_cpu_usage();
            if !self.warmed {
                std::thread::sleep(sysinfo::MINIMUM_CPU_UPDATE_INTERVAL);
                self.system.refresh_cpu_usage();
                self.warmed = true;
            }
            let mut rows = vec![json!({"id":"cpu","utilization":self.system.global_cpu_usage()})];
            rows.extend(self.system.cpus().iter().enumerate().map(|(i,cpu)| json!({"id":format!("cpu{i}"),"name":cpu.brand(),"utilization":cpu.cpu_usage()})));
            result["cpu"] = json!(rows);
        }
        if enabled("memory") {
            self.system.refresh_memory();
            result["memory"] = json!({"total":self.system.total_memory(),"available":self.system.available_memory(),
                // On macOS available memory is not the complement of used memory.
                "used":self.system.used_memory(),
                "swapTotal":self.system.total_swap(),"swapFree":self.system.free_swap()});
        }
        if enabled("filesystems") || enabled("disk") {
            self.disks.refresh(true);
            if enabled("filesystems") {
                result["filesystems"] = json!(self.disks.iter().map(|disk| json!({
                    "id":disk.mount_point().to_string_lossy(),"device":disk.name().to_string_lossy(),
                    "type":disk.file_system().to_string_lossy(),"total":disk.total_space(),"available":disk.available_space(),
                    "used":disk.total_space().saturating_sub(disk.available_space())})).collect::<Vec<_>>());
            }
            if enabled("disk") {
                // Several volumes can share a device. Keep one counter per device.
                let rows: std::collections::BTreeMap<_, _> = self.disks.iter().map(|disk| {
                    let id = disk.name().to_string_lossy().into_owned(); let usage = disk.usage();
                    (id.clone(), json!({"id":id,"readBytes":usage.total_read_bytes,"writeBytes":usage.total_written_bytes}))
                }).collect();
                result["disk"] = json!(rows.into_values().collect::<Vec<_>>());
            }
        }
        if enabled("network") {
            self.networks.refresh(true);
            result["network"] = json!(self.networks.iter().map(|(id,net)| json!({"id":id,
                "rxBytes":net.total_received(),"txBytes":net.total_transmitted(),
                "rxErrors":net.total_errors_on_received(),"txErrors":net.total_errors_on_transmitted()})).collect::<Vec<_>>());
        } else {
            // Addresses are shown for every host, so the interface list is kept current either way.
            self.networks.refresh(true);
        }
        result["addresses"] = json!(self.networks.iter().flat_map(|(id, net)| net.ip_networks().iter().map(move |ip| json!({
            "interface": id, "family": if ip.addr.is_ipv4() { "ipv4" } else { "ipv6" }, "address": ip.addr.to_string()}))).collect::<Vec<_>>());
        if enabled("gpu") {
            match nvidia() {
                Ok(rows) => result["gpu"] = json!(rows),
                Err(reason) => {
                    result["gpu"] = json!([]);
                    result["errors"]["gpu"] = json!(reason);
                }
            }
        }
        result["monotonic"] = json!(self.clock.elapsed().as_secs_f64());
        result
    }
}

const HIGH_VRAM_BYTES: f64 = 48_000_000_000.0;

fn is_high_vram_gpus(rows: &[Value]) -> bool {
    rows.len() >= 2
        || rows
            .iter()
            .filter_map(|g| g["memoryTotalMiB"].as_f64())
            .sum::<f64>()
            * 1_048_576.0
            >= HIGH_VRAM_BYTES
}

// GPU UUIDs and PIDs are local join keys, not part of the displayed sample.
fn parse_nvidia_gpus(stdout: &str) -> Result<Vec<(Option<String>, Value)>, String> {
    stdout.lines().filter(|l| !l.trim().is_empty()).map(|line| {
        let parts: Vec<_> = line.split(',').map(str::trim).collect();
        if !matches!(parts.len(), 7 | 8) { return Err("GPU 返回数据格式不正确".into()) }
        let number = |i: usize| parts[i].parse::<f64>().ok().filter(|n| n.is_finite());
        let uuid = parts.get(7).copied().filter(|s| !matches!(*s, "" | "N/A" | "[N/A]")).map(str::to_owned);
        Ok((uuid, json!({"id":parts[0],"name":parts[1],"utilization":number(2),"memoryUsedMiB":number(3),
            "memoryTotalMiB":number(4),"temperature":number(5),"powerWatts":number(6)})))
    }).collect()
}

type GPUApp = (String, u32, f64);
fn parse_nvidia_apps(stdout: &str) -> Vec<GPUApp> {
    stdout
        .lines()
        .filter_map(|line| {
            let mut fields = line.split(',').map(str::trim);
            let uuid = fields.next()?;
            let pid = fields.next()?.parse::<u32>().ok()?;
            let size = fields.next()?.parse::<f64>().ok()?;
            (!uuid.is_empty()
                && pid > 0
                && size.is_finite()
                && size > 0.0
                && fields.next().is_none())
            .then(|| (uuid.to_owned(), pid, size))
        })
        .collect()
}

fn gpu_process_sizes(apps: &[GPUApp]) -> HashMap<(&str, u32), f64> {
    let mut sizes = HashMap::new();
    for (uuid, pid, mib) in apps {
        let size = sizes.entry((uuid.as_str(), *pid)).or_insert(0.0_f64);
        *size = size.max(*mib);
    }
    sizes
}

fn attach_gpu_memory_users(
    rows: &mut [(Option<String>, Value)],
    apps: &[GPUApp],
    resolve_user: impl Fn(u32) -> Option<String>,
) {
    let sizes = gpu_process_sizes(apps);
    for (uuid, gpu) in rows {
        let Some(uuid) = uuid else { continue };
        let mut users = HashMap::new();
        for (&(key, pid), size) in &sizes {
            if key == uuid
                && let Some(user) = resolve_user(pid)
            {
                *users.entry(user).or_insert(0.0_f64) += size;
            }
        }
        if !users.is_empty() {
            let mut entries: Vec<_> = users.into_iter().collect();
            entries.sort_by(|a, b| b.1.total_cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
            gpu["memoryUsers"] = Value::Array(
                entries
                    .into_iter()
                    .map(|(user, size)| json!({"user":user,"memoryUsedMiB":size}))
                    .collect(),
            );
        }
    }
}

#[cfg(target_os = "linux")]
fn gpu_process_owners(pids: HashSet<u32>) -> HashMap<u32, String> {
    use std::os::unix::fs::MetadataExt;
    let mut names = HashMap::new();
    pids.into_iter()
        .filter_map(|pid| {
            let uid = std::fs::metadata(format!("/proc/{pid}")).ok()?.uid();
            let name = names.entry(uid).or_insert_with(|| {
                let mut entry = std::mem::MaybeUninit::<libc::passwd>::uninit();
                let mut result = std::ptr::null_mut();
                let mut buffer = vec![0_u8; 16384];
                // SAFETY: entry and buffer live until the name is copied; only read a successful result.
                unsafe {
                    if libc::getpwuid_r(
                        uid,
                        entry.as_mut_ptr(),
                        buffer.as_mut_ptr().cast(),
                        buffer.len(),
                        &mut result,
                    ) == 0
                        && !result.is_null()
                        && !(*result).pw_name.is_null()
                    {
                        return std::ffi::CStr::from_ptr((*result).pw_name)
                            .to_string_lossy()
                            .into_owned();
                    }
                }
                format!("uid:{uid}")
            });
            Some((pid, name.clone()))
        })
        .collect()
}

#[cfg(all(unix, not(target_os = "linux")))]
fn gpu_process_owners(pids: HashSet<u32>) -> HashMap<u32, String> {
    if pids.is_empty() {
        return HashMap::new();
    }
    let mut command = std::process::Command::new("ps");
    command.args(["-o", "pid=,user=", "-p"]).arg(
        pids.iter()
            .map(u32::to_string)
            .collect::<Vec<_>>()
            .join(","),
    );
    let output = crate::process::run(command, vec![], Duration::from_secs(5)).unwrap_or_default();
    String::from_utf8_lossy(&output)
        .lines()
        .filter_map(|line| {
            let mut fields = line.split_whitespace();
            Some((fields.next()?.parse().ok()?, fields.next()?.to_owned()))
        })
        .collect()
}

#[cfg(not(unix))]
fn gpu_process_owners(_: HashSet<u32>) -> HashMap<u32, String> {
    HashMap::new()
}

fn nvidia_query(query: &str) -> anyhow::Result<String> {
    let mut command = std::process::Command::new("nvidia-smi");
    command.args([query, "--format=csv,noheader,nounits"]);
    let bytes = crate::process::run(command, vec![], Duration::from_secs(5))?;
    Ok(String::from_utf8_lossy(&bytes).into_owned())
}

fn nvidia() -> Result<Vec<Value>, String> {
    let output = nvidia_query("--query-gpu=index,name,utilization.gpu,memory.used,memory.total,temperature.gpu,power.draw,uuid")
        .map_err(|_| "本机暂无可用的 NVIDIA GPU 指标；其他 GPU 暂不支持".to_string())?;
    let mut rows = parse_nvidia_gpus(&output)?;
    if cfg!(unix)
        && rows.iter().any(|(uuid, g)| {
            uuid.is_some() && g["memoryUsedMiB"].as_f64().unwrap_or_default() > 0.0
        })
        && is_high_vram_gpus(&rows.iter().map(|(_, g)| g.clone()).collect::<Vec<_>>())
    {
        let query = |kind: &str| {
            parse_nvidia_apps(
                &nvidia_query(&format!("--query-{kind}=gpu_uuid,pid,used_gpu_memory"))
                    .unwrap_or_default(),
            )
        };
        let mut apps = query("compute-apps");
        let sizes = gpu_process_sizes(&apps);
        if rows.iter().any(|(uuid, g)| {
            let compute: f64 = sizes
                .iter()
                .filter(|((key, _), _)| Some(*key) == uuid.as_deref())
                .map(|(_, size)| size)
                .sum();
            g["memoryUsedMiB"].as_f64().unwrap_or_default() - compute > 128.0
        }) {
            apps.extend(query("graphics-apps"));
        }
        let owners = gpu_process_owners(apps.iter().map(|(_, pid, _)| *pid).collect());
        attach_gpu_memory_users(&mut rows, &apps, |pid| owners.get(&pid).cloned());
    }
    Ok(rows.into_iter().map(|(_, gpu)| gpu).collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn gpu_filter_preserves_machine_eligibility() {
        let host = Host {
            devices: vec!["gpu:0".into()],
            ..Default::default()
        };
        let mut dual =
            json!({"gpu":[{"id":"0","memoryTotalMiB":24576},{"id":"1","memoryTotalMiB":24576}]});
        let mut single = json!({"gpu":[dual["gpu"][0]]});
        filter_devices(&mut dual, &host);
        filter_devices(&mut single, &host);
        assert_eq!(dual["gpu"], single["gpu"]);
        assert_eq!(dual["highVramHost"], true);
        assert!(single.get("highVramHost").is_none());
    }

    #[test]
    fn gpu_user_threshold_and_legacy_rows() {
        assert!(!is_high_vram_gpus(&[json!({"memoryTotalMiB":40960})]));
        assert!(is_high_vram_gpus(&[json!({"memoryTotalMiB":46068})]));
        assert!(is_high_vram_gpus(&[json!({}), json!({})]));
        let rows = parse_nvidia_gpus(
            "0, Legacy, 1, 123, 24576, N/A, N/A\n1, New, 2, 321, 46068, 50, 123, GPU-B",
        )
        .unwrap();
        assert_eq!(rows[0].0, None);
        assert!(rows[0].1["temperature"].is_null());
        assert_eq!(rows[1].0.as_deref(), Some("GPU-B"));
        assert_eq!(rows[1].1["memoryTotalMiB"], 46068.0);
        assert!(rows[1].1.get("uuid").is_none());
    }

    #[test]
    fn gpu_users_merge_processes_per_device() {
        let mut rows = parse_nvidia_gpus(
            "0, A, 1, 500, 8192, 55, 67, GPU-A\n1, B, 0, 100, 8192, 50, 45, GPU-B",
        )
        .unwrap();
        let apps = parse_nvidia_apps(
            "GPU-A,1,50\nGPU-A,1,80\nGPU-A,2,120\nGPU-A,3,200\nGPU-A,4,25\nGPU-A,5,10\nGPU-B,1,100\nGPU-B,3,N/A\nGPU-B,2,0\nGPU-A,3,inf\ninvalid",
        );
        assert_eq!(apps.len(), 7);
        attach_gpu_memory_users(&mut rows, &apps, |pid| match pid {
            1 | 2 => Some("bob".into()),
            3 => Some("alice".into()),
            4 => Some("amy".into()),
            _ => None,
        });
        assert_eq!(
            rows[0].1["memoryUsers"],
            json!([{"user":"alice","memoryUsedMiB":200.0},{"user":"bob","memoryUsedMiB":200.0},{"user":"amy","memoryUsedMiB":25.0}])
        );
        assert_eq!(
            rows[1].1["memoryUsers"],
            json!([{"user":"bob","memoryUsedMiB":100.0}])
        );
    }

    #[test]
    fn addresses_keep_reachable_unicast_ipv4_first() {
        let mut sample = json!({"addresses": [
            {"interface": "lo", "family": "ipv4", "address": "127.0.0.1"},
            {"interface": "eth0", "family": "ipv6", "address": "2001:db8::12"},
            {"interface": "eth0", "family": "ipv6", "address": "fe80::1%eth0"},
            {"interface": "eth0", "family": "ipv4", "address": "10.0.0.12"},
            {"interface": "docker0", "family": "ipv4", "address": "172.17.0.1"},
            {"interface": "vEthernet (WSL)", "family": "ipv4", "address": "172.20.0.1"},
            {"interface": "wlan0", "family": "ipv4", "address": "169.254.3.4"},
            {"interface": "eth1", "family": "ipv4", "address": "10.0.0.12"},
            {"interface": "eth1", "family": "ipv4", "address": "192.168.1.20"},
            {"interface": "eth0", "family": "ipv6", "address": "not-an-ip"}
        ]});
        normalize_addresses(&mut sample);
        let list: Vec<_> = sample["addresses"]
            .as_array()
            .unwrap()
            .iter()
            .map(|r| r["address"].as_str().unwrap())
            .collect();
        assert_eq!(list, ["10.0.0.12", "192.168.1.20", "2001:db8::12"]);
        assert_eq!(sample["addresses"][2]["family"], "ipv6");
        let mut old = json!({"cpu": []});
        normalize_addresses(&mut old);
        assert!(old.get("addresses").is_none());
    }

    #[test]
    fn local_sample_lists_addresses_without_network_metrics() {
        let sample = LocalSampler::default().sample(&["memory".to_string()]);
        assert!(sample["addresses"].is_array());
        assert!(sample.get("network").is_none());
    }
}
