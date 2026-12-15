//! Login-only admission. No mutex is held across database or password work.
use super::pow::BASE;
use crate::{http::language, state::id};
use axum::{
    Json,
    http::{Method, StatusCode, header},
    response::{IntoResponse, Response},
};
use serde_json::json;
use std::{
    collections::{HashMap, VecDeque},
    sync::{Arc, Mutex},
    time::Duration,
};
use tokio::time::Instant;

const QUIET: Duration = Duration::from_secs(300);
const WINDOW: Duration = Duration::from_secs(60);
const PRESSURE: usize = 20;
const MAX_ACCOUNTS: usize = 4096;

// Only resize sparse tables during maintenance. Keep room for the next burst.
pub(super) fn shrink_after_peak<T>(table: &mut HashMap<String, T>) {
    let target = (table.len() * 2).max(64);
    if table.capacity() > 2 * target {
        table.shrink_to(target);
    }
}

// Token bucket represented by the time at which the bucket will be full.
struct Bucket {
    full: Instant,
    interval: Duration,
    burst: u32,
}

impl Bucket {
    fn new(per_second: u32, burst: u32) -> Self {
        Self {
            full: Instant::now(),
            interval: Duration::from_secs(1) / per_second,
            burst,
        }
    }

    fn take(&mut self, now: Instant) -> bool {
        let next = self.full.max(now) + self.interval;
        if next > now + self.interval * self.burst {
            return false;
        }
        self.full = next;
        true
    }
}

#[derive(Default)]
struct Account {
    failures: u8,
    last: Option<Instant>,
    active: bool,
}

impl Account {
    fn delay(&self) -> Duration {
        let seconds = match self.failures {
            0..=2 => 0,
            3..=7 => 2 << (self.failures - 3),
            _ => 60,
        };
        Duration::from_secs(seconds)
    }

    fn idle(&self, now: Instant) -> bool {
        !self.active
            && self
                .last
                .is_none_or(|last| now.duration_since(last) >= QUIET)
    }
}

struct Limits {
    challenges: Bucket,
    submissions: Bucket,
    accounts: HashMap<String, Account>,
    recent: VecDeque<Instant>,
}

impl Limits {
    fn prune_accounts(&mut self, now: Instant) {
        self.accounts.retain(|_, account| !account.idle(now));
    }

    fn global_limit(&mut self, now: Instant) -> u32 {
        while self
            .recent
            .front()
            .is_some_and(|t| now.duration_since(*t) >= WINDOW)
        {
            self.recent.pop_front();
        }
        if self.recent.len() >= PRESSURE {
            BASE * 2
        } else {
            BASE
        }
    }
}

#[derive(Clone)]
pub(crate) struct LoginLimits(Arc<Mutex<Limits>>);

impl Default for LoginLimits {
    fn default() -> Self {
        Self(Arc::new(Mutex::new(Limits {
            challenges: Bucket::new(10, 30),
            submissions: Bucket::new(5, 20),
            accounts: HashMap::new(),
            recent: VecDeque::with_capacity(PRESSURE),
        })))
    }
}

pub(super) enum Block {
    Wait(Duration),
    Upgrade(u32),
    Full,
}

pub(super) fn wait_response(wait: Duration, service: bool) -> Response {
    let seconds = wait.as_secs() + u64::from(wait.subsec_nanos() != 0);
    let (code, key) = if service {
        ("login_busy", "登录请求较多，请稍后重试。")
    } else {
        ("login_wait", "登录尝试过于频繁，请稍后重试。")
    };
    (
        StatusCode::TOO_MANY_REQUESTS,
        [(header::RETRY_AFTER, seconds.max(1).to_string())],
        Json(json!({"code":code,"message":language::message(key),"requestId":id()})),
    )
        .into_response()
}

impl LoginLimits {
    // The two endpoints have independent budgets, before parsing or issuing proofs.
    pub(crate) fn throttle(&self, method: &Method, path: &str) -> Option<Response> {
        let allowed = match (method, path) {
            (&Method::GET | &Method::HEAD, "/api/sessions/challenge") => {
                self.0.lock().unwrap().challenges.take(Instant::now())
            }
            (&Method::POST, "/api/sessions") => {
                self.0.lock().unwrap().submissions.take(Instant::now())
            }
            _ => return None,
        };
        (!allowed).then(|| wait_response(Duration::from_secs(1), true))
    }

    pub(super) fn difficulty(&self) -> u32 {
        self.0.lock().unwrap().global_limit(Instant::now())
    }

    pub(super) fn begin(&self, name: &str, solved: u32) -> Result<Permit, Block> {
        let key = name.to_ascii_lowercase();
        let mut state = self.0.lock().unwrap();
        let now = Instant::now();
        let mut required = state.global_limit(now);
        if let Some(account) = state.accounts.get_mut(&key) {
            if account.active {
                return Err(Block::Wait(Duration::from_secs(1)));
            }
            if account.idle(now) {
                *account = Account::default();
            }
            if let Some(last) = account.last {
                let remaining = account.delay().saturating_sub(now.duration_since(last));
                if !remaining.is_zero() {
                    return Err(Block::Wait(remaining));
                }
            }
            required = required.max(match account.failures {
                0..=2 => BASE,
                3..=5 => BASE * 2,
                _ => BASE * 4,
            });
        } else if state.accounts.len() >= MAX_ACCOUNTS {
            // Reclaim expired slots before admission, never evict an active
            // verification or erase another account's failure history.
            state.prune_accounts(now);
            if state.accounts.len() >= MAX_ACCOUNTS {
                return Err(Block::Full);
            }
        }
        if solved < required {
            return Err(Block::Upgrade(required));
        }
        state.accounts.entry(key.clone()).or_default().active = true;
        Ok(Permit {
            limits: self.clone(),
            key,
        })
    }

    pub(super) fn reap(&self) {
        let mut state = self.0.lock().unwrap();
        let now = Instant::now();
        state.prune_accounts(now);
        shrink_after_peak(&mut state.accounts);
        state.global_limit(now);
    }
}

// Owned so an already running password check retains the reservation even
// if the HTTP request is cancelled. Dropping queued work still releases it.
pub(super) struct Permit {
    limits: LoginLimits,
    key: String,
}

impl Permit {
    pub(super) fn failed(self) -> Duration {
        let mut state = self.limits.0.lock().unwrap();
        let now = Instant::now();
        if state.recent.len() == PRESSURE {
            state.recent.pop_front();
        }
        state.recent.push_back(now);
        let account = state.accounts.get_mut(&self.key).unwrap();
        account.last = Some(now);
        account.failures = account.failures.saturating_add(1);
        account.delay()
    }

    pub(super) fn success(self) {
        let mut state = self.limits.0.lock().unwrap();
        let account = state.accounts.get_mut(&self.key).unwrap();
        account.failures = 0;
        account.last = None;
    }
}

impl Drop for Permit {
    fn drop(&mut self) {
        let mut state = self.limits.0.lock().unwrap();
        let account = state.accounts.get_mut(&self.key).unwrap();
        account.active = false;
        if account.last.is_none() {
            state.accounts.remove(&self.key);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::time::advance;

    #[tokio::test(start_paused = true)]
    async fn full_table_preserves_existing_accounts_and_reclaims_expired_slots() {
        let limits = LoginLimits::default();
        let active = limits.begin("active", BASE).ok().unwrap();
        for i in 0..MAX_ACCOUNTS - 2 {
            limits
                .begin(&i.to_string(), BASE * 4)
                .ok()
                .unwrap()
                .failed();
        }
        advance(QUIET - Duration::from_secs(1)).await;
        for _ in 0..3 {
            limits.begin("recent", BASE).ok().unwrap().failed();
        }
        assert!(matches!(limits.begin("new", BASE), Err(Block::Full)));
        assert_eq!(limits.0.lock().unwrap().accounts.len(), 4096);
        assert!(matches!(limits.begin("RECENT", BASE), Err(Block::Wait(_))));
        assert!(limits.begin("0", BASE).is_ok());

        // Admission can reclaim expired accounts before the next periodic sweep.
        advance(Duration::from_secs(1)).await;
        let new = limits.begin("new", BASE).ok().unwrap();
        assert_eq!(limits.0.lock().unwrap().accounts.len(), 3);
        assert!(matches!(limits.begin("active", BASE), Err(Block::Wait(_))));
        advance(Duration::from_secs(1)).await;
        assert!(matches!(limits.begin("recent", BASE), Err(Block::Upgrade(n)) if n == BASE * 2));
        drop((active, new));
    }

    #[tokio::test(start_paused = true)]
    async fn maintenance_shrinks_after_a_peak_and_keeps_headroom() {
        let limits = LoginLimits::default();
        for i in 0..MAX_ACCOUNTS {
            limits
                .begin(&i.to_string(), BASE * 4)
                .ok()
                .unwrap()
                .failed();
        }
        let capacity = || limits.0.lock().unwrap().accounts.capacity();
        let peak = capacity();
        limits.reap();
        assert_eq!(capacity(), peak);

        advance(QUIET).await;
        limits.reap();
        let reduced = capacity();
        assert!(reduced >= 64 && reduced < peak);
        assert!(limits.0.lock().unwrap().accounts.is_empty());
        for i in 0..64 {
            limits
                .begin(&i.to_string(), BASE * 4)
                .ok()
                .unwrap()
                .failed();
        }
        limits.reap();
        assert_eq!(capacity(), reduced);
    }

    #[tokio::test(start_paused = true)]
    async fn service_budgets_are_independent_and_refill_without_a_fixed_window() {
        let limits = LoginLimits::default();
        for (method, path, burst) in [
            (Method::POST, "/api/sessions", 20),
            (Method::GET, "/api/sessions/challenge", 30),
        ] {
            for _ in 0..burst {
                assert!(limits.throttle(&method, path).is_none());
            }
            let response = limits.throttle(&method, path).unwrap();
            assert_eq!(response.status(), StatusCode::TOO_MANY_REQUESTS);
            assert_eq!(response.headers()[header::RETRY_AFTER], "1");
        }
        assert!(limits.throttle(&Method::GET, "/api/status").is_none());
        advance(Duration::from_millis(100)).await;
        assert!(
            limits
                .throttle(&Method::GET, "/api/sessions/challenge")
                .is_none()
        );
        assert!(
            limits
                .throttle(&Method::GET, "/api/sessions/challenge")
                .is_some()
        );
        assert!(limits.throttle(&Method::POST, "/api/sessions").is_some());
        advance(Duration::from_millis(100)).await;
        assert!(limits.throttle(&Method::POST, "/api/sessions").is_none());
        assert!(limits.throttle(&Method::POST, "/api/sessions").is_some());
    }

    #[tokio::test(start_paused = true)]
    async fn cooldown_and_proof_floor_escalate_without_extending_on_rejections() {
        let limits = LoginLimits::default();
        let mut required = BASE;
        for (i, seconds) in [0, 0, 2, 4, 8, 16, 32, 60, 60].into_iter().enumerate() {
            let permit = limits.begin("Example", required).ok().unwrap();
            assert!(matches!(
                limits.begin("example", required),
                Err(Block::Wait(_))
            ));
            assert_eq!(permit.failed(), Duration::from_secs(seconds));
            assert!(limits.begin("other", BASE).is_ok());
            if seconds > 0 {
                advance(Duration::from_secs(seconds) - Duration::from_millis(1)).await;
                assert!(
                    matches!(limits.begin("EXAMPLE", BASE * 4), Err(Block::Wait(d)) if d == Duration::from_millis(1))
                );
                advance(Duration::from_millis(1)).await;
                required = if i < 5 { BASE * 2 } else { BASE * 4 };
                assert!(
                    matches!(limits.begin("Example", BASE), Err(Block::Upgrade(n)) if n == required)
                );
            }
        }
        limits.begin("example", required).ok().unwrap().success();
        assert!(limits.begin("example", BASE).is_ok());
    }

    #[tokio::test(start_paused = true)]
    async fn cancellation_is_not_a_failure_and_quiet_accounts_recover() {
        let limits = LoginLimits::default();
        for _ in 0..5 {
            drop(limits.begin("example", BASE).ok().unwrap());
        }
        assert!(limits.0.lock().unwrap().accounts.is_empty());
        for _ in 0..3 {
            limits.begin("example", BASE).ok().unwrap().failed();
        }
        advance(QUIET).await;
        limits.reap();
        assert!(limits.0.lock().unwrap().accounts.is_empty());
        assert!(limits.begin("example", BASE).is_ok());
    }

    #[tokio::test(start_paused = true)]
    async fn service_pressure_updates_both_issuance_and_admission() {
        let limits = LoginLimits::default();
        for i in 0..PRESSURE {
            assert_eq!(limits.difficulty(), BASE);
            limits.begin(&i.to_string(), BASE).ok().unwrap().failed();
        }
        assert_eq!(limits.difficulty(), BASE * 2);
        assert!(matches!(limits.begin("next", BASE), Err(Block::Upgrade(n)) if n == BASE * 2));
        assert!(limits.begin("next", BASE * 2).is_ok());
        advance(WINDOW).await;
        assert_eq!(limits.difficulty(), BASE);
        assert!(limits.begin("next", BASE).is_ok());
    }
}
