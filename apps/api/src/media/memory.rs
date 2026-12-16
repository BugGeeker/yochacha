// Reuse the five-second session maintenance tick. A burst arms one trim,
// never a permanent timer. Give readers and the decoder time to go idle.
#[cfg(any(test, all(target_os = "linux", target_env = "gnu")))]
#[derive(Default)]
struct Idle {
    requests: usize,
    quiet: u8,
    cooldown: u8,
}

#[cfg(any(test, all(target_os = "linux", target_env = "gnu")))]
impl Idle {
    fn tick(&mut self, requests: usize, busy: bool) -> bool {
        self.cooldown = self.cooldown.saturating_sub(1);
        self.requests = self.requests.saturating_add(requests);
        if requests != 0 || busy {
            self.quiet = 0;
            return false;
        }
        self.quiet = self.quiet.saturating_add(1);
        if self.requests < 32 || self.quiet < 4 || self.cooldown != 0 {
            return false;
        }
        self.requests = 0;
        self.cooldown = 12;
        true
    }
}

#[derive(Default)]
pub(crate) struct Activity {
    io: std::sync::atomic::AtomicBool,
    #[cfg(all(target_os = "linux", target_env = "gnu"))]
    count: std::sync::atomic::AtomicUsize,
    #[cfg(all(target_os = "linux", target_env = "gnu"))]
    idle: std::sync::Mutex<Idle>,
}

impl Activity {
    pub(crate) fn take_io(&self) -> bool {
        self.io.swap(false, std::sync::atomic::Ordering::Relaxed)
    }
    pub(crate) fn record(&self, _items: usize) {
        self.io.store(true, std::sync::atomic::Ordering::Relaxed);
        #[cfg(all(target_os = "linux", target_env = "gnu"))]
        self.count
            .fetch_add(_items, std::sync::atomic::Ordering::Relaxed);
    }

    #[cfg(all(target_os = "linux", target_env = "gnu"))]
    pub(crate) async fn maintain(&self, app: &crate::state::App) {
        let n = self.count.swap(0, std::sync::atomic::Ordering::Relaxed);
        let busy = !app.grants.read().await.is_empty()
            || !app.readers.lock().unwrap().is_empty()
            || app.reading_skips.try_lock().is_err();
        if self.idle.lock().unwrap().tick(n, busy) {
            let _ = tokio::task::spawn_blocking(|| {
                // SAFETY: glibc releases only unused heap pages. Do this off
                // the async workers and without the media or database locks.
                unsafe { libc::malloc_trim(0) };
            })
            .await;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::Idle;

    #[test]
    fn trims_once_after_a_burst_and_waits_for_readers() {
        let mut idle = Idle::default();
        assert!(!idle.tick(31, false));
        for _ in 0..20 {
            assert!(!idle.tick(0, false));
        }
        assert!(!idle.tick(1, false));
        for _ in 0..3 {
            assert!(!idle.tick(0, false));
        }
        assert!(!idle.tick(0, true));
        for _ in 0..3 {
            assert!(!idle.tick(0, false));
        }
        assert!(idle.tick(0, false));
        assert!(!idle.tick(100, false));
        for _ in 0..10 {
            assert!(!idle.tick(0, false));
        }
        assert!(idle.tick(0, false));
        for _ in 0..30 {
            assert!(!idle.tick(0, false));
        }
    }
}
