use super::monitor::{self, Memory};
use crate::http::error::{Error, Result};
use std::{
    sync::{
        Arc, Mutex,
        atomic::{AtomicUsize, Ordering},
    },
    time::{Duration, Instant},
};
use tokio::sync::Notify;

mod av1;

pub(super) const LOW_MEMORY: Error = Error(
    axum::http::StatusCode::CONFLICT,
    "可用内存不足，请释放内存后重试",
);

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
    // Only decoded baseline RGB frames that were live at the last system
    // sample may be deducted from outstanding (not yet allocated) memory.
    live_rgb: u64,
    sampled_rgb: u64,
    sample_id: u64,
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
        self.sampled_rgb = self.live_rgb;
        self.sample_id = self.sample_id.wrapping_add(1);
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
    fn fast_budget(&self) -> bool {
        self.fast
            && self.memory.host.is_some()
            && self.memory.free.is_some()
            && !self.memory.incomplete
    }
    fn budget(&self) -> u64 {
        let total = self.memory.total();
        if self.fast_budget() {
            (total.saturating_mul(4) / 5).max(1)
        } else {
            (total / 2).clamp(128, 8192).min(total.max(1))
        }
    }
    fn acquire(&mut self, cost: Cost) -> Option<Allocation> {
        let budget = self.budget();
        // Re-evaluate the mode and headroom even for an already queued image.
        let rgb = cost
            .rgb
            .filter(|plan| self.fast_budget() && !self.memory.tight() && plan.amount <= budget);
        let (requested, minimum) = match rgb {
            Some(plan) => (plan.amount, plan.amount),
            None => (cost.estimate.unwrap_or(budget), cost.minimum().min(budget)),
        };
        // Free memory already excludes live RGB frames. Count them once, but
        // never discount queued work, anticipated scratch or the global budget.
        let room = self.memory.free.map_or(budget, |free| {
            let accounted = if rgb.is_some() { self.sampled_rgb } else { 0 };
            (free.saturating_mul(9) / 10).saturating_add(accounted)
        });
        let limit = budget.min(room);
        let amount = requested.min(limit);
        // A job may already hold a CPU slot when the administrator lowers
        // the limit. Recheck here too, including detached blocking codecs.
        if self.exclusive
            || self.holders >= self.capacity()
            || self.used.saturating_add(amount) > limit
            || amount < minimum
        {
            return None;
        }
        self.holders += 1;
        self.used += amount;
        self.exclusive = cost.estimate.is_none() || requested >= limit;
        Some(Allocation {
            amount,
            rgb_bytes: rgb.map(|plan| plan.decoded),
            compact_pixels: None,
            clipped: cost.estimate.is_none() && amount < budget.min(cost.ceiling),
        })
    }
}
struct Allocation {
    amount: u64,
    rgb_bytes: Option<u64>,
    clipped: bool,
    compact_pixels: Option<u64>,
}
pub(crate) struct Reservation {
    ledger: Arc<Ledger>,
    allocation: Allocation,
}
// Borrow the permit so its reservation always outlives the frame, even if
// the async task is cancelled while a blocking codec is still running.
pub(super) struct LiveFrame<'a> {
    ledger: &'a Ledger,
    mib: u64,
    born: u64,
}
impl Drop for LiveFrame<'_> {
    fn drop(&mut self) {
        let mut state = self.ledger.state.lock().unwrap();
        state.live_rgb -= self.mib;
        // A frame born and released between samples was never credited.
        if self.born != state.sample_id {
            state.sampled_rgb -= self.mib;
        }
    }
}
impl Reservation {
    pub(super) fn compact_avif(&self) -> bool {
        self.allocation.compact_pixels.is_some()
    }

    pub(super) fn decoded_frame(&self) -> Option<LiveFrame<'_>> {
        let mib = self.allocation.rgb_bytes? >> 20;
        let mut state = self.ledger.state.lock().unwrap();
        state.live_rgb += mib;
        Some(LiveFrame {
            ledger: &self.ledger,
            mib,
            born: state.sample_id,
        })
    }
    // An incomplete header may only reveal the required size after admission.
    pub(crate) fn failure(&self, error: yo_media::Failure) -> Error {
        if self.allocation.clipped && matches!(error, yo_media::Failure::ImageTooLarge) {
            LOW_MEMORY
        } else {
            error.into()
        }
    }
}
impl Drop for Reservation {
    fn drop(&mut self) {
        let mut state = self.ledger.state.lock().unwrap();
        state.holders -= 1;
        state.used -= self.allocation.amount;
        if state.used == 0 {
            state.exclusive = false;
        }
        self.ledger.changed.notify_one();
    }
}
fn cpus() -> usize {
    std::thread::available_parallelism().map_or(1, usize::from)
}
pub(crate) struct Slot(Arc<AtomicUsize>, usize);
impl Drop for Slot {
    fn drop(&mut self) {
        self.0.fetch_sub(self.1, Ordering::Release);
    }
}
impl Resources {
    // Both schedulers claim a slot before dispatching work, even when the
    // performance setting is changed while an older job is still running.
    pub(super) fn try_slot(&self, cap: usize, video: bool) -> Option<Slot> {
        let cap = cap.min(self.capacity_now());
        let weight = if video && cap > 1 { 2 } else { 1 };
        self.busy
            .fetch_update(Ordering::AcqRel, Ordering::Acquire, |n| {
                (n + weight <= cap).then_some(n + weight)
            })
            .ok()?;
        Some(Slot(self.busy.clone(), weight))
    }

    pub(crate) fn capacity_now(&self) -> usize {
        let mut state = self.ledger.state.lock().unwrap();
        state.refresh();
        state.capacity()
    }
    pub(crate) async fn slot(&self) -> Slot {
        loop {
            if let Some(s) = self.try_slot(self.cores, false) {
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
        let allocation = &permit.allocation;
        if let Some(pixels) = allocation.compact_pixels {
            return pixels * 3;
        }
        let room = (allocation.amount << 20).saturating_sub(bytes.saturating_mul(2));
        // This path reserves at least four RGB frames. Never give a decoder
        // more than the confirmed 8-bit, three-channel dimensions.
        allocation
            .rgb_bytes
            .map_or(room / 6, |rgb| rgb.min(room / 4))
    }
    pub(crate) async fn reserve(
        &self,
        pixels: Option<u64>,
        bytes: u64,
        video: bool,
    ) -> Result<Arc<Reservation>> {
        if video {
            let amount = 256 + (pixels.unwrap_or_default().saturating_mul(128) >> 20);
            self.claim(Cost::fixed(amount)).await
        } else {
            self.claim(image_cost(pixels, bytes, false)).await
        }
    }
    pub(crate) async fn reserve_picture(
        &self,
        hint: yo_media::ImageHint,
        bytes: u64,
        settings: &crate::imports::settings::ImageSettings,
        trace: Option<&super::Trace>,
    ) -> Result<Arc<Reservation>> {
        let simple = hint.baseline
            && settings.format == crate::imports::settings::ImageFormat::Webp
            && settings.max_width.is_none();
        let mut cost = image_cost(hint.pixels, bytes, simple);
        // libwebp buffers coefficient tokens. Highly textured images can
        // require much more scratch even at the same dimensions and quality.
        // Limit the smaller estimate to finely quantized, compact sources.
        if !hint.fine_quantization
            || hint.pixels.is_none_or(|n| bytes > n / 2)
            || settings.quality.is_some_and(|q| q > 85)
        {
            cost.rgb = None;
        }
        // The low-memory encoder releases RGB before encoding 4:2:0.
        // Measured peak on 102 MP baseline JPEGs is ~11.8 B/px. Include
        // headroom, input copies and the fixed cost of the worker/codec.
        let compact = hint
            .pixels
            .filter(|&n| {
                hint.baseline
                    && settings.format == crate::imports::settings::ImageFormat::Avif
                    && settings.max_width.is_none()
                    && (16_000_000..=yo_media::MAX_IMAGE_BYTES / 3).contains(&n)
            })
            .map(|n| {
                (
                    n,
                    128 + bytes.div_ceil(1 << 19) + (13 * n).div_ceil(1 << 20),
                )
            });
        loop {
            let mut temporary = false;
            let result = self
                .claim_with(|state| {
                    let budget = state.budget();
                    let available = state
                        .memory
                        .free
                        .map_or(budget, |m| (m * 9 / 10).min(budget));
                    let plan = compact.filter(|_| cost.minimum() > available);
                    let required = plan.map_or_else(
                        || {
                            cost.rgb
                                .filter(|rgb| {
                                    state.fast_budget()
                                        && !state.memory.tight()
                                        && rgb.amount <= budget
                                })
                                .map_or(cost.minimum().min(budget), |rgb| rgb.amount)
                        },
                        |(_, amount)| amount,
                    );
                    temporary = required <= budget && required > available;
                    if let Some(trace) = trace {
                        trace.memory_wait((state.holders == 0 && required > available).then_some(
                            super::stages::MemoryWait {
                                required,
                                available,
                            },
                        ));
                    }
                    let allocation = if let Some((pixels, amount)) = plan {
                        // Fixed costs normally clip at the budget. Never shrink a
                        // known encoder footprint, even when this is the only job.
                        if state.holders != 0 || amount > available {
                            return None;
                        }
                        let mut a = state.acquire(Cost::fixed(amount))?;
                        state.exclusive = true;
                        a.compact_pixels = Some(pixels);
                        a
                    } else {
                        state.acquire(cost)?
                    };
                    Some((allocation, ()))
                })
                .await;
            // Return to the tail after a pressure timeout. A smaller request
            // can now proceed. Grant cancellation, pause and expiry still apply.
            if matches!(result, Err(LOW_MEMORY)) && temporary {
                tokio::task::yield_now().await;
                continue;
            }
            return result.map(|(permit, ())| permit);
        }
    }
    async fn claim(&self, cost: Cost) -> Result<Arc<Reservation>> {
        self.claim_with(|state| state.acquire(cost).map(|a| (a, ())))
            .await
            .map(|(permit, ())| permit)
    }
    async fn claim_with<T>(
        &self,
        mut attempt: impl FnMut(&mut State) -> Option<(Allocation, T)>,
    ) -> Result<(Arc<Reservation>, T)> {
        let _turn = self.ledger.queue.lock().await;
        let mut idle_since = None;
        loop {
            {
                let mut state = self.ledger.state.lock().unwrap();
                // Re-evaluate both the encoder choice and its charge against
                // one fresh snapshot after each wait, under the same lock.
                state.refresh();
                if let Some((allocation, plan)) = attempt(&mut state) {
                    let permit = Arc::new(Reservation {
                        ledger: self.ledger.clone(),
                        allocation,
                    });
                    return Ok((permit, plan));
                }
                // Never time out behind another codec. With no holders, only
                // external pressure can improve, so bound head-of-line delay.
                if state.holders != 0 {
                    idle_since = None;
                } else if idle_since
                    .get_or_insert_with(tokio::time::Instant::now)
                    .elapsed()
                    >= Duration::from_secs(30)
                {
                    return Err(LOW_MEMORY);
                }
            }
            tokio::select! {
                _ = self.ledger.changed.notified() => (),
                _ = tokio::time::sleep(Duration::from_secs(1)) => (),
            }
        }
    }
}
#[derive(Clone, Copy)]
struct Cost {
    estimate: Option<u64>,
    ceiling: u64,
    rgb: Option<RgbPlan>,
}
#[derive(Clone, Copy)]
struct RgbPlan {
    amount: u64,
    decoded: u64,
}
impl Cost {
    fn minimum(self) -> u64 {
        self.estimate.map_or(384, |n| n.min(self.ceiling))
    }

    fn fixed(amount: u64) -> Self {
        Self {
            estimate: Some(amount),
            ceiling: amount,
            rgb: None,
        }
    }
}

fn image_cost(pixels: Option<u64>, bytes: u64, simple: bool) -> Cost {
    // Budget for input and a repair copy, transforms and codec scratch.
    // Baseline RGB8 JPEG to full-size WebP needs no 16-bit or resize buffers.
    let input = bytes.div_ceil(1 << 19);
    let estimate = pixels.map(|n| {
        96 + input
            + n.saturating_mul(if simple { 24 } else { 48 })
                .div_ceil(1 << 20)
    });
    // Full-size lossy WebP from baseline RGB8: the source RGB (3 B/px),
    // libwebp ARGB (4) and YUV420 (1.5) overlap during encoding. Verification
    // runs after those codec buffers are released. Include scratch, encoded
    // bytes, two compressed inputs and fixed overhead for small images.
    let rgb = pixels
        .filter(|&n| simple && n > 0 && n <= yo_media::MAX_IMAGE_BYTES / 3)
        .map(|n| RgbPlan {
            amount: 96 + input + (13 * n).div_ceil(1 << 20),
            decoded: 3 * n,
        });
    // An exclusive image need never wait for more than the decoder can
    // consume. Unknown headers can still run alone on smaller machines.
    Cost {
        estimate,
        rgb,
        ceiling: input + ((yo_media::MAX_IMAGE_BYTES * 6) >> 20),
    }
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
            available_mib: state.memory.free.filter(|_| !state.memory.incomplete),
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
                ..Default::default()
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
    fn available(r: &Resources, free: u64) {
        let mut state = r.ledger.state.lock().unwrap();
        let memory = Memory {
            free: Some(free),
            ..state.memory
        };
        state.update(memory, r.cores);
        r.ledger.changed.notify_one();
    }

    #[test]
    fn full_size_webp_respects_nas_and_container_limits() {
        let cost = image_cost(Some(100_000_000), 32 << 20, true);
        // 100 MP baseline JPEG on an otherwise available machine. A cgroup
        // limit, a CPU quota and another service's RSS can each be decisive.
        for (cores, gib, free, expected) in [
            (8, 2, 2048, 1),
            (8, 4, 4096, 2),
            (8, 8, 8192, 4),
            (8, 16, 16384, 8),
            (2, 16, 16384, 2),
            (8, 16, 6000, 3),
            (8, 16, 500, 0),
            (10, 24, 13300, 8),
        ] {
            let mut state = State {
                fast: true,
                slots: 8,
                ceiling: 8,
                ..Default::default()
            };
            state.update(
                Memory {
                    host: Some(65536),
                    container: Some(gib * 1024),
                    free: Some(free),
                    ..Default::default()
                },
                cores,
            );
            for _ in 0..expected {
                assert!(state.acquire(cost).is_some());
            }
            assert!(
                state.acquire(cost).is_none(),
                "{cores} CPUs, {gib} GiB, {free} MiB free"
            );
            assert!(state.used <= state.budget() && state.used <= free * 9 / 10);
        }
    }

    #[tokio::test(start_paused = true)]
    async fn large_avif_waits_exclusively_and_rechecks_after_pressure() {
        use crate::imports::settings::{ImageFormat, ImageSettings};
        use futures_util::FutureExt;
        let r = test_resources(4, 3884);
        r.configure(Performance::Custom, 8);
        let settings = ImageSettings {
            format: ImageFormat::Avif,
            ..Default::default()
        };
        let pixels = 8736 * 11648u64;
        let hint = yo_media::ImageHint {
            pixels: Some(pixels),
            baseline: true,
            ..Default::default()
        };
        let size = 64_287_294;
        available(&r, 1200);
        let mut job = std::pin::pin!(r.reserve_picture(hint, size, &settings, None));
        assert!(job.as_mut().now_or_never().is_none());
        tokio::time::advance(Duration::from_secs(35)).await;
        assert!(job.as_mut().now_or_never().is_none());
        let other = r.claim(Cost::fixed(100)).now_or_never().unwrap().unwrap();
        available(&r, 1781);
        assert!(job.as_mut().now_or_never().is_none());
        drop(other);
        let permit = job.await.unwrap();
        assert!(permit.compact_avif());
        assert_eq!(Resources::decode_budget(&permit, size), pixels * 3);
        assert!(permit.allocation.amount <= 1602);
        assert!(r.claim(Cost::fixed(1)).now_or_never().is_none());
        drop(permit);
        assert!(r.claim(Cost::fixed(1)).await.is_ok());
        let roomy = test_resources(8, 16384);
        let full = roomy
            .reserve_picture(hint, size, &settings, None)
            .await
            .unwrap();
        assert!(!full.compact_avif());
        let tiny = test_resources(2, 2048);
        assert!(matches!(
            tiny.reserve_picture(hint, size, &settings, None).await,
            Err(LOW_MEMORY)
        ));
    }

    #[tokio::test]
    async fn rgb_plan_only_for_supported_jobs_and_trusted_headroom() {
        use crate::imports::settings::{ImageFormat, ImageSettings};
        let r = test_resources(8, 16384);
        let mut settings = ImageSettings {
            format: ImageFormat::Webp,
            ..Default::default()
        };
        let mut hint = yo_media::ImageHint {
            pixels: Some(100_000_000),
            baseline: true,
            fine_quantization: true,
        };
        let size = 32 << 20;
        for mode in [
            Performance::Eco,
            Performance::Auto,
            Performance::Custom,
            Performance::Balanced,
        ] {
            r.configure(mode, 8);
            let p = r
                .reserve_picture(hint, size, &settings, None)
                .await
                .unwrap();
            assert!(p.decoded_frame().is_none());
            assert_eq!(
                Some(p.allocation.amount),
                image_cost(hint.pixels, size, true).estimate
            );
        }
        r.configure(Performance::Fast, 8);
        for (format, width, quality, baseline, eligible) in [
            (ImageFormat::Webp, None, None, true, true),
            (ImageFormat::Webp, None, Some(85), true, true),
            (ImageFormat::Webp, None, Some(100), true, false),
            (ImageFormat::Webp, Some(1920), None, true, false),
            (ImageFormat::Avif, None, None, true, false),
            (ImageFormat::Original, None, None, true, false),
            (ImageFormat::Webp, None, None, false, false),
        ] {
            settings = ImageSettings {
                format,
                max_width: width,
                quality,
            };
            hint.baseline = baseline;
            let p = r
                .reserve_picture(hint, size, &settings, None)
                .await
                .unwrap();
            assert_eq!(p.allocation.rgb_bytes.is_some(), eligible);
            if eligible {
                assert_eq!(Resources::decode_budget(&p, size), 300_000_000);
            }
        }
        settings = ImageSettings {
            format: ImageFormat::Webp,
            ..Default::default()
        };
        hint.baseline = true;
        for (fine, bytes) in [(false, size), (true, 50_000_001)] {
            hint.fine_quantization = fine;
            let p = r
                .reserve_picture(hint, bytes, &settings, None)
                .await
                .unwrap();
            assert!(p.allocation.rgb_bytes.is_none());
            assert_eq!(
                Some(p.allocation.amount),
                image_cost(hint.pixels, bytes, true).estimate
            );
        }
        let cost = image_cost(hint.pixels, size, true);
        r.ledger.state.lock().unwrap().memory.incomplete = true;
        let p = r.claim(cost).await.unwrap();
        assert!(p.decoded_frame().is_none());
        assert_eq!(Some(p.allocation.amount), cost.estimate);
        assert!(image_cost(None, size, true).rgb.is_none());
        assert!(
            image_cost(Some(yo_media::MAX_IMAGE_BYTES / 3 + 1), size, true)
                .rgb
                .is_none()
        );
    }

    #[tokio::test]
    async fn only_sampled_live_frames_release_headroom() {
        use futures_util::FutureExt;
        let r = test_resources(8, 16384);
        r.configure(Performance::Fast, 8);
        let cost = image_cost(Some(100_000_000), 32 << 20, true);
        let first = r.claim(cost).await.unwrap();
        available(&r, 2900);
        assert!(r.claim(cost).now_or_never().is_none());
        let frame = first.decoded_frame().unwrap();
        // The old free-memory reading predates the allocation.
        assert!(r.claim(cost).now_or_never().is_none());
        available(&r, 2900);
        let second = r.claim(cost).now_or_never().unwrap().unwrap();
        assert!(r.claim(cost).now_or_never().is_none());
        let reserved = first.allocation.amount + second.allocation.amount;
        assert_eq!(r.ledger.state.lock().unwrap().used, reserved);
        let short = second.decoded_frame().unwrap();
        drop(short);
        drop(second);
        // Finishing a newer frame must not erase the first one's credit.
        assert!(r.claim(cost).now_or_never().unwrap().is_ok());
        drop(frame);
        assert!(r.claim(cost).now_or_never().is_none());
        drop(first);
        let s = r.ledger.state.lock().unwrap();
        assert_eq!((s.used, s.live_rgb, s.sampled_rgb), (0, 0, 0));
    }

    #[tokio::test(start_paused = true)]
    async fn pressure_waits_then_decodes_at_full_budget() {
        use futures_util::FutureExt;
        let r = test_resources(8, 16384);
        r.configure(Performance::Fast, 1);
        available(&r, 512);
        let cost = image_cost(Some(100_000_000), 32 << 20, true);
        let mut wait = std::pin::pin!(r.claim(cost));
        assert!(wait.as_mut().now_or_never().is_none());
        assert_eq!(r.ledger.state.lock().unwrap().used, 0);
        tokio::time::advance(Duration::from_secs(10)).await;
        available(&r, 2048);
        let permit = wait.await.unwrap();
        assert_eq!(permit.allocation.amount, cost.rgb.unwrap().amount);
        assert!(Resources::decode_budget(&permit, 32 << 20) >= 300_000_000);
        assert_ne!(permit.failure(yo_media::Failure::ImageTooLarge), LOW_MEMORY);
        // A slow in-flight encoder cannot time out the next job.
        let mut next = std::pin::pin!(r.claim(cost));
        assert!(next.as_mut().now_or_never().is_none());
        tokio::time::advance(Duration::from_secs(90)).await;
        assert!(next.as_mut().now_or_never().is_none());
        drop(permit);
        assert!(next.await.is_ok());
    }

    #[tokio::test(start_paused = true)]
    async fn pressure_is_retryable_and_does_not_block_the_queue_forever() {
        use futures_util::FutureExt;
        let r = test_resources(8, 16384);
        available(&r, 0);
        assert!(r.claim(Cost::fixed(1)).now_or_never().is_none());
        available(&r, 512);
        assert!(matches!(r.claim(Cost::fixed(1024)).await, Err(LOW_MEMORY)));
        let permit = r.reserve(None, 32 << 20, false).await.unwrap();
        assert_eq!(permit.failure(yo_media::Failure::ImageTooLarge), LOW_MEMORY);
        assert_ne!(permit.failure(yo_media::Failure::Verify), LOW_MEMORY);
        drop(permit);
        assert!(r.claim(Cost::fixed(128)).await.is_ok());
        assert_eq!(r.ledger.state.lock().unwrap().holders, 0);
        let mut state = r.ledger.state.lock().unwrap();
        state.fast = true;
        state.memory.incomplete = true;
        assert_eq!(state.budget(), 8192);
    }

    #[tokio::test]
    async fn live_budget_and_detached_reservations() {
        use futures_util::FutureExt;
        let r = test_resources(8, 16384);
        let pixels = Some(100_000_000);
        let cost = image_cost(pixels, 32 << 20, true);
        assert!(cost.estimate < image_cost(pixels, 32 << 20, false).estimate);
        r.configure(Performance::Fast, 1);
        let mut permits = Vec::new();
        for _ in 0..8 {
            permits.push(r.claim(cost).now_or_never().unwrap().unwrap());
        }
        assert!(r.claim(cost).now_or_never().is_none());
        let blocking = permits[0].clone();
        let frame = blocking.decoded_frame().unwrap();
        available(&r, 12000);
        r.configure(Performance::Eco, 1);
        assert!(r.claim(Cost::fixed(256)).now_or_never().is_none());
        drop(permits);
        // A cancelled parent cannot reclaim a blocking codec's frame or slot.
        {
            let state = r.ledger.state.lock().unwrap();
            assert_eq!(state.holders, 1);
            assert_eq!(state.sampled_rgb, 300_000_000 >> 20);
        }
        assert!(r.claim(image_cost(None, 0, false)).now_or_never().is_none());
        drop(frame);
        drop(blocking);
        {
            let state = r.ledger.state.lock().unwrap();
            assert_eq!((state.used, state.live_rgb, state.sampled_rgb), (0, 0, 0));
        }
        let unknown = r.claim(image_cost(None, 0, false)).await.unwrap();
        r.configure(Performance::Fast, 1);
        assert!(r.claim(Cost::fixed(256)).now_or_never().is_none());
        drop(unknown);
        let first = r.claim(cost).await.unwrap();
        assert_eq!(Resources::decode_budget(&first, 32 << 20), 300_000_000);
        let mut state = r.ledger.state.lock().unwrap();
        state.update(
            Memory {
                host: Some(16384),
                container: Some(2048),
                free: Some(2048),
                ..Default::default()
            },
            8,
        );
        // The fast RGB allocation now fits inside 2 GiB, but another
        // full-size frame would exceed the remaining budget.
        assert!(state.acquire(cost).is_none());
        let smaller = Memory {
            container: Some(1536),
            free: Some(1536),
            ..state.memory
        };
        state.update(smaller, 8);
        assert!(state.used > state.budget());
        assert!(state.acquire(Cost::fixed(128)).is_none());
        drop(state);
        drop(first);
        assert!(r.claim(Cost::fixed(128)).now_or_never().unwrap().is_ok());
    }
    #[test]
    fn both_queues_share_slots_across_capacity_changes() {
        let r = test_resources(8, 8192);
        r.configure(Performance::Fast, 2);
        let library = r.try_slot(2, false).unwrap();
        let direct = r.try_slot(2, false).unwrap();
        assert!(r.try_slot(2, false).is_none());
        drop(library);
        assert!(r.try_slot(1, false).is_none());
        drop(direct);
        assert!(r.try_slot(1, false).is_some());
        let video = r.try_slot(2, true).unwrap();
        assert!(r.try_slot(2, false).is_none());
        assert_eq!(r.busy.load(Ordering::Acquire), 2);
        drop(video);
        let direct = r.try_slot(2, false).unwrap();
        assert!(r.try_slot(2, true).is_none());
        drop(direct);
        assert!(r.try_slot(1, true).is_some());
    }
    #[tokio::test]
    async fn limits() {
        let r = test_resources(4, 3900);
        assert_eq!(r.capacity(Performance::Auto, 2), 3);
        assert_eq!(r.capacity(Performance::Custom, 8), 4);
        assert_eq!(test_resources(16, 800).cores, 1);
        let large = r.reserve(Some(40_000_000), 0, false).await.unwrap();
        assert!(
            r.ledger
                .state
                .lock()
                .unwrap()
                .acquire(Cost::fixed(512))
                .is_none()
        );
        assert!(Resources::decode_budget(&large, 0) > 192 << 20);
        let small = test_resources(1, 512)
            .reserve(None, 0, false)
            .await
            .unwrap();
        assert!(Resources::decode_budget(&small, 0) < 64 << 20);
        assert_eq!(Resources::decode_budget(&small, 128 << 20), 0);
        drop(large);
        assert!(r.ledger.state.lock().unwrap().used == 0);
    }
}
