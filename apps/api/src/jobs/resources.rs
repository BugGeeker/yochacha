use std::sync::{
    Arc,
    atomic::{AtomicUsize, Ordering},
};
use tokio::sync::{OwnedSemaphorePermit, Semaphore};

#[derive(Clone, Copy, serde::Serialize, serde::Deserialize, utoipa::ToSchema, sqlx::Type)]
#[serde(rename_all = "lowercase")]
#[sqlx(type_name = "TEXT", rename_all = "lowercase")]
pub(crate) enum Performance {
    Auto,
    Eco,
    Balanced,
    Fast,
    Custom,
}

pub(crate) struct Resources {
    pub(crate) cores: usize,
    slots: AtomicUsize,
    busy: Arc<AtomicUsize>,
    budget: u32,
    memory: Arc<Semaphore>,
}

#[cfg(target_os = "linux")]
fn memory_mib() -> (u64, u64) {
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
    let mut size = read("MemTotal:").unwrap_or(2048);
    let mut free = read("MemAvailable:").unwrap_or(size);
    let bytes = |p: &std::path::Path| {
        read_to_string(p)
            .ok()?
            .trim()
            .parse::<u64>()
            .ok()
            .map(|x| x >> 20)
    };
    // Docker can expose either a namespaced root or the host's cgroup tree.
    let groups = read_to_string("/proc/self/cgroup").unwrap_or_default();
    for line in groups.lines() {
        let mut fields = line.splitn(3, ':').skip(1);
        let (Some(controllers), Some(path)) = (fields.next(), fields.next()) else {
            continue;
        };
        let (base, limit, used) = if controllers.is_empty() {
            ("/sys/fs/cgroup", "memory.max", "memory.current")
        } else if controllers.split(',').any(|c| c == "memory") {
            (
                "/sys/fs/cgroup/memory",
                "memory.limit_in_bytes",
                "memory.usage_in_bytes",
            )
        } else {
            continue;
        };
        let base = std::path::Path::new(base);
        let root = base.join(path.trim_start_matches('/'));
        for folder in root.ancestors().take_while(|f| f.starts_with(base)) {
            if let Some(max) = bytes(&folder.join(limit)) {
                size = size.min(max);
                if let Some(current) = bytes(&folder.join(used)) {
                    let cache = read_to_string(folder.join("memory.stat"))
                        .unwrap_or_default()
                        .lines()
                        .find_map(|l| l.strip_prefix("inactive_file ")?.parse::<u64>().ok())
                        .unwrap_or_default()
                        >> 20;
                    free = free.min(max.saturating_sub(current.saturating_sub(cache)));
                }
            }
        }
    }
    (size, free)
}

#[cfg(not(target_os = "linux"))]
fn memory_mib() -> (u64, u64) {
    #[cfg(target_os = "macos")]
    if let Ok(out) = std::process::Command::new("/usr/sbin/sysctl")
        .args(["-n", "hw.memsize"])
        .output()
        && let Ok(bytes) = String::from_utf8_lossy(&out.stdout).trim().parse::<u64>()
    {
        return (bytes >> 20, bytes >> 20);
    }
    #[cfg(windows)]
    {
        use windows_sys::Win32::System::SystemInformation::{GlobalMemoryStatusEx, MEMORYSTATUSEX};
        let mut status = MEMORYSTATUSEX {
            dwLength: std::mem::size_of::<MEMORYSTATUSEX>() as u32,
            ..Default::default()
        };
        // SAFETY: status is writable and dwLength describes this buffer.
        if unsafe { GlobalMemoryStatusEx(&mut status) } != 0 {
            return (status.ullTotalPhys >> 20, status.ullAvailPhys >> 20);
        }
    }
    (2048, 2048)
}

pub(crate) struct Slot(Arc<AtomicUsize>);
impl Drop for Slot {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::Release);
    }
}
impl Resources {
    // Both schedulers claim a slot before dispatching work, even when the
    // performance setting is changed while an older job is still running.
    pub(super) fn try_slot(&self, cap: usize) -> Option<Slot> {
        self.busy
            .fetch_update(Ordering::AcqRel, Ordering::Acquire, |n| {
                (n < cap).then_some(n + 1)
            })
            .ok()?;
        Some(Slot(self.busy.clone()))
    }
    pub(crate) fn capacity_now(&self) -> usize {
        if self.pressure() { 1 } else { self.slots() }
    }
    pub(crate) async fn slot(&self) -> Slot {
        loop {
            if let Some(s) = self.try_slot(self.capacity_now()) {
                return s;
            }
            tokio::time::sleep(std::time::Duration::from_millis(30)).await;
        }
    }

    pub(crate) fn detect() -> Self {
        let cpus = std::thread::available_parallelism().map_or(1, usize::from);
        Self::new(cpus, memory_mib().0)
    }
    fn new(cpus: usize, mib: u64) -> Self {
        let budget = (mib / 2).clamp(128, 8192) as u32;
        Self {
            slots: AtomicUsize::new(1),
            busy: Default::default(),
            cores: cpus.clamp(1, 8).min((budget / 384).max(1) as usize),
            budget,
            memory: Arc::new(Semaphore::new(budget as usize)),
        }
    }
    pub(crate) fn configure(&self, mode: Performance, workers: i64) {
        self.slots
            .store(self.capacity(mode, workers), Ordering::Release);
    }
    pub(super) fn slots(&self) -> usize {
        self.slots.load(Ordering::Acquire)
    }
    fn capacity(&self, mode: Performance, workers: i64) -> usize {
        let n = self.cores;
        match mode {
            Performance::Eco => 1,
            Performance::Balanced => n.div_ceil(2),
            Performance::Auto => {
                if n <= 2 {
                    n
                } else {
                    n - 1
                }
            }
            Performance::Fast => n,
            Performance::Custom => workers.clamp(1, n as i64) as usize,
        }
    }
    pub(super) fn pressure(&self) -> bool {
        #[cfg(any(target_os = "linux", windows))]
        {
            memory_mib().1 < 384
        }
        #[cfg(target_os = "macos")]
        {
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
        }
        #[cfg(not(any(target_os = "linux", target_os = "macos", windows)))]
        {
            false
        }
    }
    // Keep room for input, a repaired copy, transforms and encoder scratch.
    // The decoder checks actual output size even when the partial header had no dimensions.
    pub(crate) fn decode_budget(permit: &OwnedSemaphorePermit, bytes: u64) -> u64 {
        let reserved = (permit.num_permits() as u64) << 20;
        reserved.saturating_sub(bytes.saturating_mul(2)) / 6
    }

    // Reserve before decoding. Oversized or unknown images run alone.
    pub(crate) async fn reserve(
        &self,
        pixels: Option<u64>,
        bytes: u64,
        video: bool,
    ) -> Arc<OwnedSemaphorePermit> {
        let cost = if video {
            256 + pixels
                .unwrap_or_default()
                .saturating_mul(128)
                .saturating_div(1 << 20)
        } else {
            pixels.map_or(self.budget as u64, |n| {
                // Allow 8 decoded bytes per pixel for 16-bit RGBA.
                96 + (bytes >> 19) + (n.saturating_mul(48) >> 20)
            })
        };
        let amount = cost.min(u64::from(self.budget)) as u32;
        Arc::new(
            self.memory
                .clone()
                .acquire_many_owned(amount)
                .await
                .expect("memory budget stays open"),
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn both_queues_share_slots_across_capacity_changes() {
        let r = Resources::new(8, 8192);
        let library = r.try_slot(2).unwrap();
        let direct = r.try_slot(2).unwrap();
        assert!(r.try_slot(2).is_none());
        drop(library);
        assert!(r.try_slot(1).is_none());
        drop(direct);
        assert!(r.try_slot(1).is_some());
    }
    #[tokio::test]
    async fn limits() {
        let r = Resources::new(4, 3900);
        assert_eq!(r.capacity(Performance::Auto, 2), 3);
        assert_eq!(r.capacity(Performance::Custom, 8), 4);
        assert_eq!(Resources::new(16, 800).cores, 1);
        let large = r.reserve(Some(40_000_000), 0, false).await;
        assert!(r.memory.try_acquire_many(512).is_err());
        assert!(Resources::decode_budget(&large, 0) > 192 << 20);
        let small = Resources::new(1, 512).reserve(None, 0, false).await;
        assert!(Resources::decode_budget(&small, 0) < 64 << 20);
        assert_eq!(Resources::decode_budget(&small, 128 << 20), 0);
        drop(large);
        assert!(r.memory.try_acquire_many(r.budget).is_ok());
    }
}
