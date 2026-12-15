//! Login-only admission. No mutex is held across database or password work.
mod devices;

use super::pow::BASE;
use crate::{http::language, state::id};
use axum::{
    Json,
    http::{HeaderMap, Method, StatusCode, header},
    response::{IntoResponse, Response},
};
use devices::{Devices, marker};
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
    extra: Option<Instant>,
    attempts: Vec<Instant>,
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

    fn reserve(
        &mut self,
        now: Instant,
        solved: u32,
        floor: u32,
        familiar: bool,
    ) -> Result<bool, Block> {
        if self.active {
            return Err(Block::Wait(Duration::from_secs(1)));
        }
        self.prune(now);
        // Reserve the rolling window and the verification slot under one lock.
        // An exhausted window must not trigger a costly upgrade or spend a spare.
        if self.attempts.len() >= 10 {
            return Err(Block::Wait(WINDOW - now.duration_since(self.attempts[0])));
        }
        let remaining = self.last.map_or(Duration::ZERO, |last| {
            self.delay().saturating_sub(now.duration_since(last))
        });
        // Only long public cooldowns offer a spare check. All browsers share it.
        // Don't spend this opportunity on the initial, lower-cost proof.
        let extra = !remaining.is_zero();
        if extra
            && (familiar
                || self.failures < 6
                || remaining <= Duration::from_secs(1)
                || self.extra.is_some())
        {
            return Err(Block::Wait(remaining));
        }
        let required = floor.max(match self.failures {
            0..=2 => BASE,
            3..=5 => BASE * 2,
            _ => BASE * 4,
        });
        if solved < required {
            return Err(Block::Upgrade(required));
        }
        self.attempts.push(now);
        self.active = true;
        Ok(extra)
    }

    fn prune(&mut self, now: Instant) {
        if self.active {
            return;
        }
        self.attempts.retain(|t| now.duration_since(*t) < WINDOW);
        if self.extra.is_some_and(|t| now.duration_since(t) >= WINDOW) {
            self.extra = None;
        }
        if self.last.is_some_and(|t| now.duration_since(t) >= QUIET) {
            self.last = None;
            self.failures = 0;
        }
    }

    fn idle(&self) -> bool {
        !self.active && self.last.is_none() && self.extra.is_none() && self.attempts.is_empty()
    }
}

struct Limits {
    challenges: Bucket,
    submissions: Bucket,
    reserved_challenges: Bucket,
    reserved_submissions: Bucket,
    devices: Devices,
    accounts: HashMap<String, Account>,
    recent: VecDeque<Instant>,
}

impl Limits {
    fn prune_accounts(&mut self, now: Instant) {
        self.accounts.retain(|_, account| {
            account.prune(now);
            !account.idle()
        });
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
            challenges: Bucket::new(9, 25),
            submissions: Bucket::new(4, 16),
            reserved_challenges: Bucket::new(1, 5),
            reserved_submissions: Bucket::new(1, 4),
            devices: Devices::default(),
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
    // Use the ordinary pool first. Reserve part of each existing burst and
    // refill rate for browsers with a live marker, even before JSON parsing.
    pub(crate) fn throttle(
        &self,
        method: &Method,
        path: &str,
        headers: &HeaderMap,
        secure: bool,
    ) -> Option<Response> {
        let challenge = match (method, path) {
            (&Method::GET | &Method::HEAD, "/api/sessions/challenge") => true,
            (&Method::POST, "/api/sessions") => false,
            _ => return None,
        };
        let mut state = self.0.lock().unwrap();
        let now = Instant::now();
        let public = if challenge {
            &mut state.challenges
        } else {
            &mut state.submissions
        };
        if public.take(now) {
            return None;
        }
        let known =
            marker(headers, secure).is_some_and(|key| state.devices.find(&key, now).is_some());
        let reserve = if challenge {
            &mut state.reserved_challenges
        } else {
            &mut state.reserved_submissions
        };
        (!(known && reserve.take(now))).then(|| wait_response(Duration::from_secs(1), true))
    }

    pub(super) fn difficulty(&self, headers: &HeaderMap, secure: bool) -> u32 {
        let mut state = self.0.lock().unwrap();
        let now = Instant::now();
        if marker(headers, secure).is_some_and(|key| state.devices.find(&key, now).is_some()) {
            BASE
        } else {
            state.global_limit(now)
        }
    }

    pub(super) fn remember(
        &self,
        uid: &str,
        name: &str,
        secure: bool,
        old: Option<&str>,
    ) -> Option<String> {
        self.0.lock().unwrap().devices.issue(uid, name, secure, old)
    }

    pub(super) fn forget(&self, uid: &str) {
        self.0.lock().unwrap().devices.forget(uid);
    }

    #[cfg(test)]
    pub(super) fn begin(&self, name: &str, solved: u32) -> Result<Permit, Block> {
        self.admit(name, solved, &HeaderMap::new(), false)
    }

    pub(super) fn admit(
        &self,
        name: &str,
        solved: u32,
        headers: &HeaderMap,
        secure: bool,
    ) -> Result<Permit, Block> {
        let key = name.to_ascii_lowercase();
        let mut state = self.0.lock().unwrap();
        let now = Instant::now();
        if let Some(token) = marker(headers, secure)
            && let Some(device) = state.devices.find(&token, now)
            && device.name == key
        {
            device.account.reserve(now, solved, BASE, true)?;
            return Ok(Permit {
                limits: self.clone(),
                key: token,
                lane: Lane::Device,
            });
        }
        let floor = state.global_limit(now);
        if state.accounts.len() >= MAX_ACCOUNTS && !state.accounts.contains_key(&key) {
            state.prune_accounts(now);
            if state.accounts.len() >= MAX_ACCOUNTS {
                return Err(Block::Full);
            }
        }
        if solved < floor && !state.accounts.contains_key(&key) {
            return Err(Block::Upgrade(floor));
        }
        let account = state.accounts.entry(key.clone()).or_default();
        let extra = account.reserve(now, solved, floor, false)?;
        Ok(Permit {
            limits: self.clone(),
            key,
            lane: if extra { Lane::Extra } else { Lane::Public },
        })
    }

    pub(super) fn reap(&self) {
        let mut state = self.0.lock().unwrap();
        let now = Instant::now();
        state.prune_accounts(now);
        shrink_after_peak(&mut state.accounts);
        state.devices.reap(now);
        state.global_limit(now);
    }
}

#[derive(PartialEq, Eq)]
enum Lane {
    Public,
    Extra,
    Device,
}

// Owned so an already running password check retains the reservation even
// if the HTTP request is cancelled. Dropping queued work still releases it.
pub(super) struct Permit {
    limits: LoginLimits,
    key: String,
    lane: Lane,
}

impl Permit {
    pub(super) fn device(&self) -> Option<&str> {
        (self.lane == Lane::Device).then_some(self.key.as_str())
    }

    pub(super) fn matches_user(&self, uid: &str) -> bool {
        self.device().is_none_or(|key| {
            self.limits
                .0
                .lock()
                .unwrap()
                .devices
                .find(key, Instant::now())
                .is_some_and(|device| device.uid == uid)
        })
    }

    fn account<'a>(&self, state: &'a mut Limits) -> Option<&'a mut Account> {
        if self.lane == Lane::Device {
            // Revocation and expiry can race a running password check.
            state
                .devices
                .find(&self.key, Instant::now())
                .map(|d| &mut d.account)
        } else {
            state.accounts.get_mut(&self.key)
        }
    }

    pub(super) fn failed(self) -> Duration {
        let mut state = self.limits.0.lock().unwrap();
        let now = Instant::now();
        if state.recent.len() == PRESSURE {
            state.recent.pop_front();
        }
        state.recent.push_back(now);
        let Some(account) = self.account(&mut state) else {
            return Duration::ZERO;
        };
        if self.lane == Lane::Extra {
            account.extra = Some(now);
            // A failed spare check must not restart the public cooldown.
            return account.last.map_or(Duration::ZERO, |t| {
                account.delay().saturating_sub(now.duration_since(t))
            });
        }
        account.last = Some(now);
        account.failures = account.failures.saturating_add(1);
        account.delay()
    }

    pub(super) fn success(self) {
        let mut state = self.limits.0.lock().unwrap();
        if let Some(account) = self.account(&mut state) {
            if self.lane == Lane::Extra {
                account.extra = Some(Instant::now());
            }
            account.failures = 0;
            account.last = None;
            account.attempts.clear();
        }
    }
}

impl Drop for Permit {
    fn drop(&mut self) {
        let mut state = self.limits.0.lock().unwrap();
        let Some(account) = self.account(&mut state) else {
            return;
        };
        account.active = false;
        if self.lane != Lane::Device && account.idle() {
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
        // "0" lost its five-minute failure history, but its recent attempt remains.
        let remaining = {
            let state = limits.0.lock().unwrap();
            let zero = &state.accounts["0"];
            (state.accounts.len(), zero.failures, zero.attempts.len())
        };
        assert_eq!(remaining, (4, 0, 1));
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
        let public = HeaderMap::new();
        let known = browser(&limits, false);
        let get = "/api/sessions/challenge";
        let post = "/api/sessions";
        let allowed =
            |method, path, headers| limits.throttle(&method, path, headers, false).is_none();
        for (method, path, burst, reserve) in
            [(Method::POST, post, 16, 4), (Method::GET, get, 25, 5)]
        {
            for _ in 0..burst {
                assert!(allowed(method.clone(), path, &public));
            }
            let response = limits.throttle(&method, path, &public, false).unwrap();
            assert_eq!(response.status(), StatusCode::TOO_MANY_REQUESTS);
            assert_eq!(response.headers()[header::RETRY_AFTER], "1");
            for _ in 0..reserve {
                assert!(allowed(method.clone(), path, &known));
            }
            assert!(!allowed(method, path, &known));
        }
        assert!(allowed(Method::GET, "/api/status", &public));
        advance(Duration::from_millis(125)).await;
        assert!(allowed(Method::GET, get, &public));
        assert!(!allowed(Method::GET, get, &public));
        assert!(!allowed(Method::POST, post, &public));
        advance(Duration::from_millis(125)).await;
        assert!(allowed(Method::POST, post, &public));
        assert!(!allowed(Method::POST, post, &public));
    }

    fn browser(limits: &LoginLimits, secure: bool) -> HeaderMap {
        let cookie = limits.remember("uid", "Example", secure, None).unwrap();
        let mut headers = HeaderMap::new();
        headers.insert(
            header::COOKIE,
            cookie.split(';').next().unwrap().parse().unwrap(),
        );
        headers
    }

    #[tokio::test(start_paused = true)]
    async fn familiar_browsers_have_private_cooldowns_and_slots() {
        let limits = LoginLimits::default();
        let first = browser(&limits, true);
        let second = browser(&limits, true);
        let admit = |headers| limits.admit("EXAMPLE", BASE, headers, true);
        let public = limits.begin("example", BASE).ok().unwrap();
        let one = admit(&first).ok().unwrap();
        assert!(one.matches_user("uid"));
        assert!(!one.matches_user("other"));
        assert!(matches!(admit(&first), Err(Block::Wait(_))));
        assert!(admit(&second).is_ok());
        one.failed();
        for _ in 0..2 {
            admit(&first).ok().unwrap().failed();
        }
        assert!(matches!(admit(&first), Err(Block::Wait(_))));
        drop(public);
        for _ in 0..3 {
            limits.begin("example", BASE).ok().unwrap().failed();
        }
        admit(&second).ok().unwrap().success();
        assert!(matches!(limits.begin("example", BASE), Err(Block::Wait(_))));
        advance(Duration::from_secs(2)).await;
        assert!(matches!(admit(&first), Err(Block::Upgrade(n)) if n == BASE * 2));
        let active = admit(&second).ok().unwrap();
        limits.forget("uid");
        assert!(!active.matches_user("uid"));
        active.failed();
        assert!(matches!(admit(&second), Err(Block::Upgrade(_))));
    }

    #[tokio::test(start_paused = true)]
    async fn pressure_exemption_requires_the_bound_account_and_a_live_marker() {
        let limits = LoginLimits::default();
        let http = browser(&limits, false);
        let https = browser(&limits, true);
        advance(Duration::from_secs(86400)).await;
        for i in 0..PRESSURE {
            limits.begin(&i.to_string(), BASE).ok().unwrap().failed();
        }
        assert_eq!(limits.difficulty(&https, true), BASE);
        assert_eq!(limits.difficulty(&https, false), BASE * 2);
        assert_eq!(limits.difficulty(&http, false), BASE * 2);
        assert!(matches!(
            limits.admit("other", BASE, &https, true),
            Err(Block::Upgrade(_))
        ));
        assert!(matches!(
            limits.admit("example", BASE, &http, false),
            Err(Block::Upgrade(_))
        ));
        for _ in 0..10 {
            assert!(limits.admit("example", BASE, &https, true).is_ok());
        }
        assert!(
            matches!(limits.admit("example", BASE, &https, true), Err(Block::Wait(d)) if d == WINDOW)
        );
        advance(WINDOW).await;
        assert!(limits.admit("example", BASE, &https, true).is_ok());
    }

    #[tokio::test(start_paused = true)]
    async fn long_cooldown_has_one_shared_strong_check_per_minute() {
        let limits = LoginLimits::default();
        for delay in [0, 0, 2, 4, 8, 16, 32] {
            limits.begin("example", BASE * 4).ok().unwrap().failed();
            advance(Duration::from_secs(delay)).await;
        }
        assert_eq!(
            limits.begin("example", BASE * 4).ok().unwrap().failed(),
            WINDOW
        );
        assert!(matches!(limits.begin("Example", BASE), Err(Block::Upgrade(n)) if n == BASE * 4));
        assert!(matches!(
            limits.begin("example", BASE * 2),
            Err(Block::Upgrade(_))
        ));
        advance(Duration::from_secs(5)).await;
        let spare = limits.begin("EXAMPLE", BASE * 4).ok().unwrap();
        assert!(matches!(
            limits.begin("example", BASE * 4),
            Err(Block::Wait(_))
        ));
        assert_eq!(spare.failed(), Duration::from_secs(55));
        assert!(
            matches!(limits.begin("example", BASE * 4), Err(Block::Wait(d)) if d.as_secs() == 55)
        );
        advance(Duration::from_secs(55)).await;
        limits.begin("example", BASE * 4).ok().unwrap().failed();
        assert!(matches!(
            limits.begin("example", BASE * 4),
            Err(Block::Wait(_))
        ));
        advance(Duration::from_secs(5)).await;
        limits.begin("example", BASE * 4).ok().unwrap().success();
        assert!(limits.begin("example", BASE).is_ok());
    }

    #[tokio::test(start_paused = true)]
    async fn full_window_does_not_issue_an_upgrade_or_spend_the_spare_check() {
        let limits = LoginLimits::default();
        for _ in 0..4 {
            drop(limits.begin("example", BASE).ok().unwrap());
        }
        advance(Duration::from_secs(35)).await;
        for delay in [0, 0, 2, 4, 8, 0] {
            limits.begin("example", BASE * 4).ok().unwrap().failed();
            advance(Duration::from_secs(delay)).await;
        }
        for solved in [BASE, BASE * 4] {
            assert!(
                matches!(limits.begin("Example", solved), Err(Block::Wait(d)) if d.as_secs() == 11)
            );
        }
        advance(Duration::from_secs(11)).await;
        assert!(matches!(limits.begin("example", BASE), Err(Block::Upgrade(n)) if n == BASE * 4));
        drop(limits.begin("example", BASE * 4).ok().unwrap());
        limits.begin("example", BASE * 4).ok().unwrap().success();
        // A successful spare clears failures but cannot replenish the spare itself.
        for delay in [0, 0, 2, 4, 8, 0] {
            limits.begin("example", BASE * 4).ok().unwrap().failed();
            advance(Duration::from_secs(delay)).await;
        }
        assert!(matches!(
            limits.begin("example", BASE * 4),
            Err(Block::Wait(_))
        ));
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
        // Cancelled work occupies the short request window, not a failure.
        assert_eq!(limits.0.lock().unwrap().accounts["example"].failures, 0);
        advance(WINDOW).await;
        limits.reap();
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
            assert_eq!(limits.difficulty(&HeaderMap::new(), false), BASE);
            limits.begin(&i.to_string(), BASE).ok().unwrap().failed();
        }
        assert_eq!(limits.difficulty(&HeaderMap::new(), false), BASE * 2);
        assert!(matches!(limits.begin("next", BASE), Err(Block::Upgrade(n)) if n == BASE * 2));
        assert!(limits.begin("next", BASE * 2).is_ok());
        advance(WINDOW).await;
        assert_eq!(limits.difficulty(&HeaderMap::new(), false), BASE);
        assert!(limits.begin("next", BASE).is_ok());
    }
}
