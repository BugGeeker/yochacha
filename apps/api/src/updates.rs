//! Process-wide release check. Only the background task talks to GitHub.
use crate::state::now;
use axum::{
    body::{Body, to_bytes},
    http::{Request, StatusCode, header},
};
use hyper_rustls::HttpsConnectorBuilder;
use hyper_util::{client::legacy::Client, rt::TokioExecutor};
use semver::Version;
use serde::{Deserialize, Serialize};
use std::{
    io,
    path::{Path, PathBuf},
    time::Duration,
};
use tokio::{fs, sync::watch, time};

const PERIOD: u64 = 48 * 60 * 60;
const API: &str = "https://api.github.com/repos/kci-lnk/yochacha/releases/latest";
const LATEST: &str = "https://github.com/kci-lnk/yochacha/releases/latest";
const TAG_PREFIX: &str = "https://github.com/kci-lnk/yochacha/releases/tag/";

#[derive(Clone)]
pub(crate) struct Updates(watch::Receiver<Option<String>>);

impl Updates {
    pub(crate) fn available(&self) -> Option<String> {
        self.0.borrow().clone()
    }
}

#[derive(Default, Deserialize, Serialize)]
struct Cache {
    checked_at: i64,
    tag: Option<String>,
}

fn stable(tag: &str) -> Option<Version> {
    // Do not propagate arbitrarily long build metadata to every status response.
    if tag.len() > 128 {
        return None;
    }
    let version = Version::parse(tag.strip_prefix('v').unwrap_or(tag)).ok()?;
    version.pre.is_empty().then_some(version)
}

impl Cache {
    async fn load(path: &Path) -> Option<Self> {
        let meta = fs::symlink_metadata(path).await.ok()?;
        if !meta.is_file() || meta.len() > 4096 {
            return None;
        }
        let cache: Self = serde_json::from_slice(&fs::read(path).await.ok()?).ok()?;
        // A failed check with no previous success legitimately has a null tag.
        // A malformed tag should never suppress a new check for two days.
        if let Some(tag) = &cache.tag {
            stable(tag)?;
        }
        Some(cache)
    }

    fn schedule(&self, timestamp: i64) -> time::Interval {
        let first = time::Instant::now() + self.delay(timestamp);
        let mut ticks = time::interval_at(first, Duration::from_secs(PERIOD));
        ticks.set_missed_tick_behavior(time::MissedTickBehavior::Delay);
        ticks
    }

    fn delay(&self, timestamp: i64) -> Duration {
        // Ignore timestamps in the future after a clock correction.
        let elapsed = timestamp.abs_diff(self.checked_at);
        if self.checked_at <= 0 || self.checked_at > timestamp {
            return Duration::ZERO;
        }
        Duration::from_secs(PERIOD.saturating_sub(elapsed))
    }

    fn newer_than(&self, current: &str) -> Option<String> {
        let tag = self.tag.as_ref()?;
        let local = Version::parse(current).ok()?;
        stable(tag)?
            .cmp_precedence(&local)
            .is_gt()
            .then(|| tag.clone())
    }

    fn record(&mut self, timestamp: i64, tag: Option<String>) {
        self.checked_at = timestamp;
        if let Some(tag) = tag.filter(|t| stable(t).is_some()) {
            self.tag = Some(tag);
        } else {
            tracing::warn!("检查 GitHub 正式版失败，保留上次检查结果");
        }
    }

    async fn save(&self, path: PathBuf) -> io::Result<()> {
        let bytes = serde_json::to_vec(self)?;
        tokio::task::spawn_blocking(move || {
            use std::io::Write;
            let mut temp = tempfile::NamedTempFile::new_in(path.parent().unwrap())?;
            temp.write_all(&bytes)?;
            temp.persist(path).map_err(|e| e.error)?;
            Ok(())
        })
        .await?
    }
}

#[derive(Deserialize)]
struct Release {
    tag_name: String,
    draft: bool,
    prerelease: bool,
}

fn release_tag(body: &[u8]) -> Option<String> {
    let release: Release = serde_json::from_slice(body).ok()?;
    (!release.draft && !release.prerelease).then_some(release.tag_name)
}

async fn fetch() -> Option<String> {
    let connector = HttpsConnectorBuilder::new()
        .with_webpki_roots()
        .https_only()
        .enable_http1()
        .build();
    let client = Client::builder(TokioExecutor::new()).build(connector);
    let request = |builder: axum::http::request::Builder| {
        builder
            .header(header::USER_AGENT, "yochacha")
            .body(Body::empty())
            .ok()
    };
    let response = client.request(request(Request::get(API))?).await.ok()?;
    match response.status() {
        StatusCode::OK => {
            let body = to_bytes(Body::new(response.into_body()), 1024 * 1024)
                .await
                .ok()?;
            release_tag(&body)
        }
        StatusCode::TOO_MANY_REQUESTS | StatusCode::FORBIDDEN => {
            // Shared IPs may exhaust the anonymous API quota. Inspect the public
            // release redirect without following it or accepting arbitrary URLs.
            let redirect = client.request(request(Request::head(LATEST))?).await.ok()?;
            if !redirect.status().is_redirection() {
                return None;
            }
            let location = redirect.headers().get(header::LOCATION)?.to_str().ok()?;
            Some(location.strip_prefix(TAG_PREFIX)?.to_owned())
        }
        _ => None,
    }
}

pub(crate) async fn start(path: PathBuf) -> Updates {
    let mut cache = Cache::load(&path).await.unwrap_or_default();
    let current = env!("CARGO_PKG_VERSION");
    let (sender, receiver) = watch::channel(cache.newer_than(current));
    tokio::spawn(async move {
        let mut ticks = cache.schedule(now());
        loop {
            ticks.tick().await;
            let timestamp = now();
            let result = time::timeout(Duration::from_secs(12), fetch()).await;
            cache.record(timestamp, result.ok().flatten());
            sender.send_replace(cache.newer_than(current));
            if let Err(error) = cache.save(path.clone()).await {
                tracing::warn!(kind = ?error.kind(), "无法保存版本检查结果");
            }
        }
    });
    Updates(receiver)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test(start_paused = true)]
    async fn checks_every_48_hours_without_page_visits() {
        let mut ticks = Cache::default().schedule(100);
        let start = time::Instant::now();
        assert_eq!(ticks.tick().await, start);
        assert_eq!(ticks.tick().await - start, Duration::from_secs(48 * 3600));
        assert_eq!(ticks.tick().await - start, Duration::from_secs(96 * 3600));
    }

    #[test]
    fn only_published_releases() {
        let mut value = serde_json::json!({"tag_name":"v0.1.10","draft":false,"prerelease":false});
        assert_eq!(
            release_tag(value.to_string().as_bytes()).as_deref(),
            Some("v0.1.10")
        );
        for field in ["draft", "prerelease"] {
            value[field] = true.into();
            assert!(release_tag(value.to_string().as_bytes()).is_none());
            value[field] = false.into();
        }
        assert!(release_tag(b"{}").is_none());
    }

    #[test]
    fn compare_versions_and_preserve_last_success_on_failure() {
        let mut cache = Cache::default();
        cache.record(1, None);
        assert_eq!(cache.newer_than("0.1.7"), None);
        cache.record(2, Some("v0.1.10".into()));
        for failed in [None, Some("bad".into()), Some("v1.0.0-rc.1".into())] {
            cache.record(3, failed);
            assert_eq!(cache.newer_than("0.1.9").as_deref(), Some("v0.1.10"));
        }
        assert_eq!(cache.newer_than("0.1.10"), None);
        assert_eq!(cache.newer_than("0.2.0"), None);
        cache.record(4, Some("0.1.9+build.2".into()));
        assert_eq!(cache.newer_than("0.1.9"), None);
    }

    #[tokio::test]
    async fn invalid_cache_does_not_postpone_a_fresh_check() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("release-check.json");
        for tag in [
            "v1.0.0-beta.2",
            "not-a-version",
            &format!("v2.0.0+{}", "a".repeat(200)),
        ] {
            let cache = Cache {
                checked_at: now(),
                tag: Some(tag.into()),
            };
            cache.save(path.clone()).await.unwrap();
            assert!(Cache::load(&path).await.is_none());
        }
        fs::write(&path, b"{").await.unwrap();
        assert!(Cache::load(&path).await.is_none());
        fs::write(&path, vec![0; 4097]).await.unwrap();
        assert!(Cache::load(&path).await.is_none());
    }

    #[tokio::test]
    async fn restart_keeps_schedule_and_rechecks_running_version() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("release-check.json");
        let mut cache = Cache::default();
        assert!(cache.delay(10).is_zero());
        cache.record(10, Some("v1.0.0".into()));
        cache.save(path.clone()).await.unwrap();
        cache.record(20, None);
        cache.save(path.clone()).await.unwrap();
        let restored = Cache::load(&path).await.unwrap();
        assert_eq!(restored.delay(21), Duration::from_secs(PERIOD - 1));
        assert!(restored.delay(20 + PERIOD as i64).is_zero());
        assert!(restored.delay(19).is_zero());
        assert!(restored.newer_than("0.9.9").is_some());
        assert!(restored.newer_than("1.0.0").is_none());
    }
}
