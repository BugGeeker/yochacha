//! A random browser marker only selects a login budget. Never use it as a session.
use super::{Account, shrink_after_peak};
use crate::auth::{digest, extract::cookie_value};
use axum::http::HeaderMap;
use std::{collections::HashMap, time::Duration};
use tokio::time::Instant;
use yo_crypto as crypto;

const MAX_DEVICES: usize = 4096;
const PER_USER: usize = 8;

pub(super) fn marker(headers: &HeaderMap, secure: bool) -> Option<String> {
    let prefix = if secure {
        "__Host-yo_device="
    } else {
        "yo_device="
    };
    cookie_value(headers, prefix)
        .filter(|value| value.len() == 43)
        .map(digest)
}

pub(super) struct Device {
    pub uid: String,
    pub name: String,
    expires: Instant,
    pub account: Account,
}

#[derive(Default)]
pub(super) struct Devices(HashMap<String, Device>);

impl Devices {
    pub fn find(&mut self, key: &str, now: Instant) -> Option<&mut Device> {
        self.0.get_mut(key).filter(|d| d.expires > now)
    }

    pub fn forget(&mut self, uid: &str) {
        self.0.retain(|_, d| d.uid != uid);
    }

    pub fn reap(&mut self, now: Instant) {
        self.0.retain(|_, d| {
            d.account.prune(now);
            d.expires > now
        });
        shrink_after_peak(&mut self.0);
    }

    pub fn issue(
        &mut self,
        uid: &str,
        name: &str,
        secure: bool,
        old: Option<&str>,
    ) -> Option<String> {
        if let Some(old) = old {
            self.0.remove(old);
        }
        let now = Instant::now();
        if self.0.len() >= MAX_DEVICES {
            self.reap(now);
        }
        let owned = self.0.iter().filter(|(_, d)| d.uid == uid);
        if owned.clone().count() >= PER_USER {
            // Cap churn per owner without displacing a different user's device.
            let oldest = owned
                .filter(|(_, d)| !d.account.active)
                .min_by_key(|(_, d)| d.expires)?
                .0
                .clone();
            self.0.remove(&oldest);
        }
        if self.0.len() >= MAX_DEVICES {
            return None;
        }
        let (prefix, scope, age) = if secure {
            ("__Host-", "Path=/; Secure", 30 * 86400)
        } else {
            ("", "Path=/api/sessions", 24 * 3600)
        };
        let token = crypto::encode(&crypto::random());
        self.0.insert(
            digest(&token),
            Device {
                uid: uid.to_owned(),
                name: name.to_ascii_lowercase(),
                expires: now + Duration::from_secs(age),
                account: Account::default(),
            },
        );
        Some(format!(
            "{prefix}yo_device={token}; {scope}; HttpOnly; SameSite=Strict; Max-Age={age}"
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::http::header;
    use tokio::time::advance;

    #[tokio::test(start_paused = true)]
    async fn rotation_capacity_and_expiry_are_bounded() {
        let mut devices = Devices::default();
        let cookie = devices.issue("owner", "Name", false, None).unwrap();
        assert!(cookie.contains("Path=/api/sessions; HttpOnly; SameSite=Strict; Max-Age=86400"));
        let mut headers = HeaderMap::new();
        headers.insert(
            header::COOKIE,
            cookie.split(';').next().unwrap().parse().unwrap(),
        );
        let first = marker(&headers, false).unwrap();
        assert!(marker(&headers, true).is_none());
        devices.issue("owner", "Name", false, Some(&first)).unwrap();
        assert!(!devices.0.contains_key(&first));
        let oldest = devices.0.keys().next().unwrap().clone();
        advance(Duration::from_secs(1)).await;
        for _ in 0..PER_USER {
            devices.issue("owner", "Name", false, None).unwrap();
        }
        assert!(!devices.0.contains_key(&oldest));
        assert_eq!(devices.0.len(), PER_USER);
        for i in PER_USER..MAX_DEVICES {
            devices.issue(&i.to_string(), "Name", false, None).unwrap();
        }
        let peak = devices.0.capacity();
        assert!(devices.issue("new", "Name", true, None).is_none());
        assert_eq!(devices.0.len(), MAX_DEVICES);
        advance(Duration::from_secs(86400)).await;
        let secure = devices.issue("new", "Name", true, None).unwrap();
        assert!(secure.starts_with("__Host-yo_device="));
        assert!(secure.contains("Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=2592000"));
        assert_eq!(devices.0.len(), 1);
        assert!(devices.0.capacity() < peak);
        advance(Duration::from_secs(30 * 86400)).await;
        devices.reap(Instant::now());
        assert!(devices.0.is_empty());
    }
}
