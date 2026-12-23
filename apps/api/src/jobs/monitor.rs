use super::resources::TranscodeResources;
use crate::{auth::User, http::error::Result, state::App};
use axum::{Json, extract::State};

use std::time::{Duration, Instant};
use sysinfo::{Pid, ProcessRefreshKind, ProcessesToUpdate, System};

#[derive(Clone, Copy, Default)]
pub(super) struct Memory {
    pub host: Option<u64>,
    pub container: Option<u64>,
    pub free: Option<u64>,
    pub critical: bool,
    // A missing controller reading must not erase a known, tighter bound.
    pub incomplete: bool,
}
impl Memory {
    pub fn total(self) -> u64 {
        self.host
            .unwrap_or(2048)
            .min(self.container.unwrap_or(u64::MAX))
    }
    pub fn tight(self) -> bool {
        self.critical
            || self
                .free
                .is_some_and(|n| n < (self.total() / 16).clamp(384, 1536))
    }
}

#[cfg(target_os = "linux")]
pub(super) fn memory() -> Memory {
    use std::fs::read_to_string;
    let info = read_to_string("/proc/meminfo").unwrap_or_default();
    let read = |key: &str| {
        info.lines()
            .find_map(|s| {
                s.strip_prefix(key)?
                    .split_whitespace()
                    .next()?
                    .parse::<u64>()
                    .ok()
            })
            .map(|v| v / 1024)
    };
    let host = read("MemTotal:");
    let groups = read_to_string("/proc/self/cgroup").unwrap_or_default();
    cgroup(
        host,
        read("MemAvailable:"),
        &groups,
        std::path::Path::new("/sys/fs/cgroup"),
    )
}

// Docker can expose either a namespaced root or the host's cgroup tree.
#[cfg(any(target_os = "linux", test))]
fn cgroup(
    host: Option<u64>,
    mut free: Option<u64>,
    groups: &str,
    root: &std::path::Path,
) -> Memory {
    use std::fs::read_to_string;
    let mut container: Option<u64> = None;
    let mut incomplete = free.is_none();
    let bytes = |p: &std::path::Path| {
        read_to_string(p)
            .ok()?
            .trim()
            .parse::<u64>()
            .ok()
            .map(|x| x >> 20)
    };
    for line in groups.lines() {
        let mut fields = line.splitn(3, ':').skip(1);
        let (Some(controllers), Some(path)) = (fields.next(), fields.next()) else {
            continue;
        };
        let (base, limit, used) = if controllers.is_empty() {
            (root.to_owned(), "memory.max", "memory.current")
        } else if controllers.split(',').any(|c| c == "memory") {
            (
                root.join("memory"),
                "memory.limit_in_bytes",
                "memory.usage_in_bytes",
            )
        } else {
            continue;
        };
        let group = std::path::Path::new(path.trim_start_matches('/'));
        let location = if group
            .components()
            .all(|c| matches!(c, std::path::Component::Normal(_)))
        {
            base.join(group)
        } else {
            base.clone()
        };
        for folder in location.ancestors().take_while(|f| f.starts_with(&base)) {
            if let Some(max) = bytes(&folder.join(limit)) {
                container = Some(container.unwrap_or(u64::MAX).min(max));
                if let Some(current) = bytes(&folder.join(used)) {
                    let cache = read_to_string(folder.join("memory.stat"))
                        .unwrap_or_default()
                        .lines()
                        .find_map(|l| {
                            l.strip_prefix(if controllers.is_empty() {
                                "inactive_file "
                            } else {
                                "total_inactive_file "
                            })?
                            .parse::<u64>()
                            .ok()
                        })
                        .unwrap_or_default()
                        >> 20;
                    let available = max.saturating_sub(current.saturating_sub(cache));
                    free = Some(free.map_or(available, |v| v.min(available)));
                } else if max <= host.unwrap_or(u64::MAX) {
                    incomplete = true;
                }
            }
        }
    }
    Memory {
        host,
        free,
        container: container.filter(|m| *m < (1 << 40)),
        critical: false,
        incomplete,
    }
}

#[cfg(not(target_os = "linux"))]
pub(super) fn memory() -> Memory {
    let Ok(mut sys) = System::new() else {
        return Memory::default();
    };
    sys.refresh_memory_specifics(sysinfo::MemoryRefreshKind::nothing().with_ram());
    let host = (sys.total_memory() > 0).then_some(sys.total_memory() >> 20);
    let free = host.map(|_| sys.available_memory() >> 20);
    #[cfg(target_os = "macos")]
    let critical = {
        let mut level = 0i32;
        let mut size = std::mem::size_of_val(&level);
        // SAFETY: read one int into a live buffer of exactly that size, no setter.
        let rc = unsafe {
            libc::sysctlbyname(
                c"kern.memorystatus_vm_pressure_level".as_ptr(),
                (&raw mut level).cast(),
                &mut size,
                std::ptr::null_mut(),
                0,
            )
        };
        rc == 0 && level >= 4
    };
    #[cfg(not(target_os = "macos"))]
    let critical = false;
    Memory {
        host,
        free,
        container: None,
        critical,
        incomplete: false,
    }
}

#[derive(Default)]
pub(super) struct Process {
    system: Option<System>,
    last: Option<Instant>,
    cpu: Option<f32>,
    rss: Option<u64>,
}
impl Process {
    pub fn sample(&mut self, cpus: usize) -> (Option<f32>, Option<u64>) {
        let age = self.last.map(|v| v.elapsed());
        if age.is_none_or(|a| a >= Duration::from_millis(2800)) {
            let pid = Pid::from_u32(std::process::id());
            if self.system.is_none() {
                self.system = System::new().ok();
            }
            let Some(system) = &mut self.system else {
                return (None, None);
            };
            let count = system.refresh_processes_specifics(
                ProcessesToUpdate::Some(&[pid]),
                true,
                ProcessRefreshKind::nothing()
                    .without_tasks()
                    .with_cpu()
                    .with_memory(),
            );
            let process = system.process(pid).filter(|_| count > 0);
            self.rss = process.map(|p| p.memory() >> 20);
            self.cpu = process
                .filter(|_| age.is_some_and(|a| a < Duration::from_secs(10)))
                .map(|p| (p.cpu_usage() / cpus.max(1) as f32).clamp(0., 100.));
            self.last = Some(Instant::now());
        }
        (self.cpu, self.rss)
    }
}

/// Service-wide aggregates. CPU is normalized to the service's available processors.
/// CPU and resident memory exclude external FFmpeg processes.
#[utoipa::path(get,path="/admin/resources",operation_id="getTranscodeResources",
 responses((status=200,body=TranscodeResources)))]
pub(super) async fn resources(
    State(app): State<App>,
    user: User,
) -> Result<Json<TranscodeResources>> {
    user.admin()?;
    let report = tokio::task::spawn_blocking(move || app.resources.report()).await?;
    user.check()?;
    Ok(Json(report))
}

#[test]
fn effective_cgroup_includes_parent_and_reclaimable_pages() {
    use std::fs::{create_dir, write};
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path();
    let put = |file: &str, mib: u64| write(root.join(file), (mib << 20).to_string()).unwrap();
    create_dir(root.join("app")).unwrap();
    put("memory.max", 16384);
    put("memory.current", 14000);
    write(
        root.join("memory.stat"),
        format!("inactive_file {}", 1024u64 << 20),
    )
    .unwrap();
    put("app/memory.max", 8192);
    put("app/memory.current", 512);
    let sample = cgroup(Some(32768), Some(24000), "0::/app", root);
    assert_eq!(sample.container, Some(8192));
    assert_eq!(sample.free, Some(16384 - 14000 + 1024));
    put("app/memory.max", 4096);
    assert_eq!(
        cgroup(Some(32768), Some(128), "0::/app", root).free,
        Some(128)
    );
    std::fs::remove_file(root.join("app/memory.current")).unwrap();
    let partial = cgroup(Some(32768), Some(128), "0::/app", root);
    assert!(partial.incomplete && partial.tight());
    assert_eq!(partial.free, Some(128));
    let parent = cgroup(Some(32768), None, "0::/app", root);
    assert!(parent.incomplete);
    assert_eq!(parent.free, Some(16384 - 14000 + 1024));
    create_dir(root.join("memory")).unwrap();
    put("memory/memory.limit_in_bytes", 4096);
    put("memory/memory.usage_in_bytes", 3800);
    write(
        root.join("memory/memory.stat"),
        format!("total_inactive_file {}", 512u64 << 20),
    )
    .unwrap();
    let legacy = cgroup(Some(32768), Some(8000), "3:memory:/", root);
    assert_eq!(legacy.total(), 4096);
    assert_eq!(legacy.free, Some(4096 - 3800 + 512));
}
