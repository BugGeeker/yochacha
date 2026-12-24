use super::{Allocation, Arc, Cost, Ordering, Reservation, Resources, Result, State};
use yo_media::Av1Plan::{self, L1, L2, L3, L3WithCheck, L4WithCheck};

// MiB estimate for the FFmpeg children of one task. Decode frames scale with input
// dimensions, whereas SVT's reference pictures and lookahead scale with the
// output. Include fixed overhead and round up for small frames.
fn estimate(level: Av1Plan, input: u64, output: u64) -> u64 {
    let (decode, encode) = match level {
        L1 => (32, 128),
        L2 => (32, 192),
        L3 | L3WithCheck => (40, 304),
        L4WithCheck => (40, 416),
    };
    // A simultaneous two-thread decoder needs a second frame pool.
    let verification = if level.checks_in_parallel() {
        96 + output.saturating_mul(104).div_ceil(1 << 20)
    } else {
        0
    };
    256 + verification
        + input
            .saturating_mul(decode)
            .saturating_add(output.saturating_mul(encode))
            .div_ceil(1 << 20)
}

impl State {
    fn acquire_av1(
        &mut self,
        input: u64,
        output: u64,
        busy: usize,
    ) -> Option<(Allocation, Av1Plan)> {
        // One video normally owns two scheduler slots. Leave the other
        // workers' slots alone, including those still reading their inputs.
        let other = busy.saturating_sub(2).max(self.holders);
        let slots = self.capacity().saturating_sub(other);
        let trusted = self.memory.host.is_some()
            && self.memory.free.is_some()
            && !self.memory.incomplete
            && !self.memory.tight();
        let candidates: &[Av1Plan] = if slots >= 8 && self.fast && trusted {
            // Extra SVT lookahead at level 4 competes with the verification
            // decoder on smaller CPUs, particularly during sustained 4K work.
            if self.cpus >= 12 {
                &[L4WithCheck, L3WithCheck, L3, L2, L1]
            } else {
                &[L3WithCheck, L3, L2, L1]
            }
        } else if slots >= 6 && trusted && (self.holders == 0 || self.cpus >= 12) {
            &[L3, L2, L1]
        } else if slots >= 2 && !self.memory.tight() {
            &[L2, L1]
        } else {
            &[L1]
        };
        for &level in candidates {
            let amount = estimate(level, input, output);
            // A fixed-cost permit can otherwise be clipped to the budget.
            // SVT cannot enforce a byte cap; choose a smaller plan instead.
            if amount <= self.budget()
                && let Some(allocation) = self.acquire(Cost::fixed(amount))
            {
                return Some((allocation, level));
            }
        }
        None
    }
}

impl Resources {
    pub(crate) async fn reserve_av1(
        &self,
        input: u64,
        output: u64,
    ) -> Result<(Arc<Reservation>, Av1Plan)> {
        self.claim_with(|state| state.acquire_av1(input, output, self.busy.load(Ordering::Acquire)))
            .await
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::jobs::{Performance, monitor::Memory, resources::LOW_MEMORY};
    use futures_util::FutureExt;

    const UHD: u64 = 3840 * 2160;

    fn nas(cpus: usize, gib: u64) -> Resources {
        let memory = Memory {
            host: Some(64 * 1024),
            container: Some(gib * 1024),
            free: Some(gib * 1024),
            ..Default::default()
        };
        let r = Resources::new(cpus, memory);
        r.configure(Performance::Fast, 8);
        r
    }

    #[tokio::test]
    async fn video_budget_follows_cpu_mode_and_other_workers() {
        for (cpus, gib, mode, expected) in [
            (16, 24, Performance::Fast, L4WithCheck),
            (10, 24, Performance::Fast, L3WithCheck),
            (10, 24, Performance::Auto, L3),
            (10, 24, Performance::Balanced, L2),
            (10, 24, Performance::Eco, L1),
            (6, 16, Performance::Fast, L3),
            (4, 16, Performance::Fast, L2),
            (8, 4, Performance::Fast, L2),
            (8, 2, Performance::Fast, L1),
        ] {
            let r = nas(cpus, gib);
            r.configure(mode, 8);
            let (permit, level) = r.reserve_av1(UHD, UHD).await.unwrap();
            assert_eq!(level, expected);
            assert_eq!(permit.allocation.amount, estimate(level, UHD, UHD));
            assert!(permit.allocation.amount <= gib * 1024 * 4 / 5);
        }
        let r = nas(10, 24);
        let _slot = r.try_slot(8, true).unwrap();
        let (first, level) = r.reserve_av1(UHD, UHD).await.unwrap();
        assert_eq!(level, L3WithCheck);
        let _other = r.try_slot(8, true).unwrap();
        let (second, level) = r.reserve_av1(UHD, UHD).await.unwrap();
        assert_eq!(level, L2);
        assert_eq!(
            r.report().reserved_mib,
            first.allocation.amount + second.allocation.amount
        );
        drop((first, second));
        assert_eq!(r.report().reserved_mib, 0);
    }

    #[tokio::test(start_paused = true)]
    async fn waiting_rechecks_quota_and_never_clips_svt_buffers() {
        let r = nas(10, 24);
        let set = |free, cpus, incomplete| {
            let mut state = r.ledger.state.lock().unwrap();
            let memory = Memory {
                free: Some(free),
                incomplete,
                ..state.memory
            };
            state.update(memory, cpus);
            r.ledger.changed.notify_one();
        };
        set(512, 10, false);
        let mut waiting = std::pin::pin!(r.reserve_av1(UHD, UHD));
        assert!(waiting.as_mut().now_or_never().is_none());
        set(12000, 2, false);
        let (permit, level) = waiting.await.unwrap();
        assert_eq!(level, L2);
        drop(permit);
        let r = nas(10, 1);
        assert!(matches!(r.reserve_av1(UHD, UHD).await, Err(e) if e == LOW_MEMORY));
        assert_eq!(r.report().reserved_mib, 0);
    }

    #[test]
    fn headroom_and_resizing_affect_the_choice() {
        for (free, incomplete, target, expected) in [
            (12000, true, UHD, L2),
            (3800, false, UHD, L3),
            (2700, false, UHD, L2),
            (2700, false, UHD / 4, L3WithCheck),
        ] {
            let r = nas(10, 16);
            let mut state = r.ledger.state.lock().unwrap();
            state.memory.free = Some(free);
            state.memory.incomplete = incomplete;
            let (allocation, level) = state.acquire_av1(UHD, target, 2).unwrap();
            assert_eq!(level, expected);
            assert!(allocation.amount <= free * 9 / 10);
        }
        assert!(estimate(L4WithCheck, UHD, UHD / 4) > estimate(L4WithCheck, UHD / 4, UHD / 4));
    }
}
