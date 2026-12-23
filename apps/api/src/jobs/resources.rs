use super::monitor::{self, Memory};
use std::{
    sync::{
        Arc, Mutex,
        atomic::{AtomicUsize, Ordering},
    },
    time::{Duration, Instant},
};
use tokio::sync::Notify;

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
    busy: Arc<AtomicUsize>,
    ledger: Arc<Ledger>,
    process: Mutex<monitor::Process>,
    pub(crate) rates: super::metrics::Rates,
    pub(crate) stages: super::stages::Stages,
}
#[derive(Default)]
struct Ledger {
    state: Mutex<State>,
    // FIFO admission prevents a stream of small requests starving a large image.
    queue: tokio::sync::Mutex<()>,
    changed: Notify,
}
#[derive(Default)]
struct State {
    memory: Memory,
    sampled: Option<Instant>,
    fast: bool,
    cpus: usize,
    slots: usize,
    ceiling: usize,
    used: u64,
    holders: usize,
    exclusive: bool,
}
impl State {
    fn refresh(&mut self) {
        if self
            .sampled
            .is_some_and(|t| t.elapsed() >= Duration::from_secs(1))
        {
            self.update(monitor::memory(), cpus());
            self.sampled = Some(Instant::now());
        }
    }
    fn update(&mut self, memory: Memory, cpus: usize) {
        self.memory = memory;
        self.cpus = cpus;
        self.ceiling = if memory.tight() {
            1
        } else {
            (self.ceiling + 1)
                .min(cpus)
                .min(8)
                .min((memory.total() / 768).max(1) as usize)
        };
    }
    fn capacity(&self) -> usize {
        self.slots.min(self.ceiling)
    }
    fn budget(&self) -> u64 {
        let total = self.memory.total();
        if self.fast && self.memory.host.is_some() && self.memory.free.is_some() {
            (total.saturating_mul(4) / 5).max(1)
        } else {
            (total / 2).clamp(128, 8192).min(total.max(1))
        }
    }
    fn acquire(&mut self, cost: Option<u64>) -> Option<u64> {
        self.refresh();
        let budget = self.budget();
        // Available memory includes reclaimable cache. Leave room for other services.
        // Limit outstanding reservations even before the workers touch their pages.
        let room = self
            .memory
            .free
            .map_or(budget, |free| free.saturating_mul(9) / 10)
            .max(1);
        let limit = budget.min(room);
        let requested = cost.unwrap_or(budget);
        let amount = requested.min(limit);
        // A job may already hold a CPU slot when the administrator lowers
        // the limit. Recheck here too, including detached blocking codecs.
        if self.exclusive
            || self.holders >= self.capacity()
            || self.used.saturating_add(amount) > limit
            || (self.memory.tight() && room < requested.min(budget).min(384))
        {
            return None;
        }
        self.holders += 1;
        self.used += amount;
        self.exclusive = cost.is_none() || requested >= limit;
        Some(amount)
    }
}
pub(crate) struct Reservation {
    ledger: Arc<Ledger>,
    amount: u64,
}
impl Drop for Reservation {
    fn drop(&mut self) {
        let mut state = self.ledger.state.lock().unwrap();
        state.holders -= 1;
        state.used -= self.amount;
        if state.used == 0 {
            state.exclusive = false;
        }
        self.ledger.changed.notify_one();
    }
}
fn cpus() -> usize {
    std::thread::available_parallelism().map_or(1, usize::from)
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
        let cap = cap.min(self.capacity_now());
        self.busy
            .fetch_update(Ordering::AcqRel, Ordering::Acquire, |n| {
                (n < cap).then_some(n + 1)
            })
            .ok()?;
        Some(Slot(self.busy.clone()))
    }

    pub(crate) fn capacity_now(&self) -> usize {
        let mut state = self.ledger.state.lock().unwrap();
        state.refresh();
        state.capacity()
    }
    pub(crate) async fn slot(&self) -> Slot {
        loop {
            if let Some(s) = self.try_slot(self.cores) {
                return s;
            }
            tokio::time::sleep(std::time::Duration::from_millis(30)).await;
        }
    }

    pub(crate) fn detect() -> Self {
        let memory = monitor::memory();
        let r = Self::new(cpus(), memory);
        r.ledger.state.lock().unwrap().sampled = Some(Instant::now());
        r
    }
    fn new(cpus: usize, memory: Memory) -> Self {
        let cores = cpus.clamp(1, 8).min((memory.total() / 768).max(1) as usize);
        let state = State {
            cpus,
            memory,
            ceiling: if memory.tight() { 1 } else { cpus.min(8) },
            slots: 1,
            ..Default::default()
        };
        Self {
            cores,
            busy: Default::default(),
            ledger: Arc::new(Ledger {
                state: Mutex::new(state),
                ..Default::default()
            }),
            process: Default::default(),
            stages: Default::default(),
            rates: Default::default(),
        }
    }
    pub(crate) fn configure(&self, mode: Performance, workers: i64) {
        let mut state = self.ledger.state.lock().unwrap();
        state.slots = self.capacity(mode, workers);
        state.fast = matches!(mode, Performance::Fast);
        self.ledger.changed.notify_one();
    }
    pub(super) fn pressure(&self) -> bool {
        let mut state = self.ledger.state.lock().unwrap();
        state.refresh();
        state.memory.tight()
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

    pub(crate) fn decode_budget(permit: &Reservation, bytes: u64) -> u64 {
        (permit.amount << 20).saturating_sub(bytes.saturating_mul(2)) / 6
    }
    pub(crate) async fn reserve(
        &self,
        pixels: Option<u64>,
        bytes: u64,
        video: bool,
    ) -> Arc<Reservation> {
        if video {
            self.claim(Some(
                256 + (pixels.unwrap_or_default().saturating_mul(128) >> 20),
            ))
            .await
        } else {
            self.claim(image_cost(pixels, bytes, false)).await
        }
    }
    pub(crate) async fn reserve_picture(
        &self,
        hint: yo_media::ImageHint,
        bytes: u64,
        settings: &crate::imports::settings::ImageSettings,
    ) -> Arc<Reservation> {
        let simple = hint.baseline
            && settings.format == crate::imports::settings::ImageFormat::Webp
            && settings.max_width.is_none();
        self.claim(image_cost(hint.pixels, bytes, simple)).await
    }
    async fn claim(&self, cost: Option<u64>) -> Arc<Reservation> {
        let _turn = self.ledger.queue.lock().await;
        loop {
            if let Some(amount) = self.ledger.state.lock().unwrap().acquire(cost) {
                return Arc::new(Reservation {
                    ledger: self.ledger.clone(),
                    amount,
                });
            }
            tokio::select! {
                _ = self.ledger.changed.notified() => (),
                _ = tokio::time::sleep(Duration::from_secs(1)) => (),
            }
        }
    }
}
fn image_cost(pixels: Option<u64>, bytes: u64, simple: bool) -> Option<u64> {
    // Budget for input and a repair copy, transforms and codec scratch.
    // Baseline RGB8 JPEG to full-size WebP needs no 16-bit or resize buffers.
    pixels.map(|n| 96 + (bytes >> 19) + (n.saturating_mul(if simple { 24 } else { 48 }) >> 20))
}

#[derive(serde::Serialize, utoipa::ToSchema)]
#[serde(rename_all = "camelCase")]
pub(crate) struct TranscodeResources {
    cpus: usize,
    cpu: Option<f32>,
    rss_mib: Option<u64>,
    host_mib: Option<u64>,
    container_mib: Option<u64>,
    available_mib: Option<u64>,
    reserved_mib: u64,
    budget_mib: u64,
    configured: usize,
    capacity: usize,
    busy: usize,
    encoding: usize,
    waiting_resources: usize,
    pressure: bool,
}
impl Resources {
    pub(super) fn report(&self) -> TranscodeResources {
        let (encoding, waiting_resources) = self.stages.counts();
        let mut state = self.ledger.state.lock().unwrap();
        state.refresh();
        let mut result = TranscodeResources {
            cpus: state.cpus,
            cpu: None,
            rss_mib: None,
            host_mib: state.memory.host,
            container_mib: state.memory.container,
            available_mib: state.memory.free,
            reserved_mib: state.used,
            budget_mib: state.budget(),
            configured: state.slots,
            capacity: state.capacity(),
            busy: self.busy.load(Ordering::Acquire),
            encoding,
            waiting_resources,
            pressure: state.memory.tight(),
        };
        drop(state);
        (result.cpu, result.rss_mib) = self.process.lock().unwrap().sample(result.cpus);
        result
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn test_resources(cpus: usize, mib: u64) -> Resources {
        Resources::new(
            cpus,
            Memory {
                host: Some(mib),
                free: Some(mib),
                ..Default::default()
            },
        )
    }
    #[test]
    fn effective_memory_and_recovery() {
        for gib in [4, 8, 16, 32] {
            let mut s = State {
                fast: true,
                slots: 8,
                ceiling: 8,
                ..Default::default()
            };
            let memory = Memory {
                host: Some(65536),
                container: Some(gib * 1024),
                free: Some(gib * 1024),
                critical: false,
            };
            s.update(memory, 8);
            assert_eq!(s.budget(), gib * 1024 * 4 / 5);
            s.fast = false;
            assert_eq!(s.budget(), (gib * 512).min(8192));
            s.update(
                Memory {
                    free: Some(120),
                    ..memory
                },
                8,
            );
            assert_eq!(s.capacity(), 1);
            s.update(memory, 8);
            assert_eq!(s.capacity(), 2);
            s.update(memory, 1);
            assert_eq!(s.capacity(), 1);
            s.fast = true;
            s.update(
                Memory {
                    free: None,
                    ..memory
                },
                8,
            );
            assert_eq!(s.budget(), (gib * 512).min(8192));
        }
    }
    #[tokio::test]
    async fn live_budget_and_detached_reservations() {
        use futures_util::FutureExt;
        let r = test_resources(8, 16384);
        let pixels = Some(100_000_000);
        let cost = image_cost(pixels, 32 << 20, true);
        assert!(cost < image_cost(pixels, 32 << 20, false));
        r.configure(Performance::Fast, 1);
        let mut permits = Vec::new();
        for _ in 0..5 {
            permits.push(r.claim(cost).now_or_never().unwrap());
        }
        assert!(r.claim(cost).now_or_never().is_none());
        let blocking = permits[0].clone();
        r.configure(Performance::Eco, 1);
        assert!(r.claim(Some(256)).now_or_never().is_none());
        drop(permits);
        assert!(r.claim(None).now_or_never().is_none());
        drop(blocking);
        let unknown = r.claim(None).await;
        r.configure(Performance::Fast, 1);
        assert!(r.claim(Some(256)).now_or_never().is_none());
        drop(unknown);
        let first = r.claim(cost).await;
        assert!(Resources::decode_budget(&first, 32 << 20) > 300_000_000);
        let mut state = r.ledger.state.lock().unwrap();
        state.update(
            Memory {
                host: Some(16384),
                container: Some(2048),
                free: Some(2048),
                critical: false,
            },
            8,
        );
        assert!(state.acquire(Some(128)).is_none());
    }
    #[test]
    fn both_queues_share_slots_across_capacity_changes() {
        let r = test_resources(8, 8192);
        r.configure(Performance::Fast, 2);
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
        let r = test_resources(4, 3900);
        assert_eq!(r.capacity(Performance::Auto, 2), 3);
        assert_eq!(r.capacity(Performance::Custom, 8), 4);
        assert_eq!(test_resources(16, 800).cores, 1);
        let large = r.reserve(Some(40_000_000), 0, false).await;
        assert!(r.ledger.state.lock().unwrap().acquire(Some(512)).is_none());
        assert!(Resources::decode_budget(&large, 0) > 192 << 20);
        let small = test_resources(1, 512).reserve(None, 0, false).await;
        assert!(Resources::decode_budget(&small, 0) < 64 << 20);
        assert_eq!(Resources::decode_budget(&small, 128 << 20), 0);
        drop(large);
        assert!(r.ledger.state.lock().unwrap().used == 0);
    }
}
