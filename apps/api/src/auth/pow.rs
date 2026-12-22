//! Stateless issuance. Only successfully solved challenges occupy replay storage.
use crate::http::error::{Error, POW_CLOCK_SKEW, POW_EXPIRED, Result, bad};
use crate::state::{App, id, now};
use axum::{Json, extract::State, http::StatusCode};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use hmac::{Hmac, Mac};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{collections::BTreeSet, time::Instant};
use tokio::sync::Mutex;
use yo_crypto as crypto;

const LIFETIME: u64 = 300;
const CLOCK_TOLERANCE: u64 = 30;
pub(super) const BASE: u32 = 327_680;
const CAPACITY: usize = 65_536;

pub(crate) struct LoginPow {
    key: crypto::Key,
    started: Instant,
    #[cfg(test)]
    elapsed_offset: u64,
    used: Mutex<BTreeSet<(u64, String)>>,
}

impl Default for LoginPow {
    fn default() -> Self {
        Self {
            key: crypto::random(),
            started: Instant::now(),
            #[cfg(test)]
            elapsed_offset: 0,
            used: Mutex::default(),
        }
    }
}

#[derive(Serialize, Deserialize, utoipa::ToSchema)]
pub(super) struct LoginChallenge {
    salt: String,
    target: String,
    limit: u32,
    expires: i64,
    /// Opaque server clock reading. Return unchanged with the proof.
    tick: u64,
    signature: String,
}

#[derive(Serialize, Deserialize, utoipa::ToSchema)]
pub(super) struct LoginProof {
    challenge: LoginChallenge,
    number: u32,
}

fn target(salt: &str, number: u32) -> String {
    format!("{:x}", Sha256::digest(format!("{salt}{number}")))
}

impl LoginPow {
    fn mac(&self, c: &LoginChallenge) -> Hmac<Sha256> {
        let mut mac = Hmac::<Sha256>::new_from_slice(self.key.as_slice()).unwrap();
        mac.update(b"yochacha/login/v1");
        mac.update(c.salt.as_bytes());
        mac.update(c.target.as_bytes());
        mac.update(&c.limit.to_be_bytes());
        mac.update(&c.expires.to_be_bytes());
        mac.update(&c.tick.to_be_bytes());
        mac
    }

    fn issue(&self, limit: u32) -> LoginChallenge {
        let random = crypto::random();
        let sample = u32::from_le_bytes(random[..4].try_into().unwrap());
        let number = ((u64::from(sample) * u64::from(limit)) >> 32) as u32;
        self.issue_number(limit, number)
    }

    fn issue_number(&self, limit: u32, number: u32) -> LoginChallenge {
        let salt = id();
        let mut c = LoginChallenge {
            target: target(&salt, number),
            salt,
            limit,
            expires: now() + LIFETIME as i64,
            tick: self.started.elapsed().as_secs(),
            signature: String::new(),
        };
        c.signature = URL_SAFE_NO_PAD.encode(self.mac(&c).finalize().into_bytes());
        c
    }

    pub(super) async fn consume(&self, proof: LoginProof) -> Result<u32> {
        let LoginProof {
            challenge: c,
            number,
        } = proof;
        let invalid = || bad("登录验证失败，请重试");
        if c.salt.len() != 36
            || c.target.len() != 64
            || c.signature.len() != 43
            || ![BASE, BASE * 2, BASE * 4].contains(&c.limit)
            || number >= c.limit
        {
            return Err(invalid());
        }
        let tag = URL_SAFE_NO_PAD
            .decode(c.signature.as_bytes())
            .map_err(|_| invalid())?;
        self.mac(&c).verify_slice(&tag).map_err(|_| invalid())?;
        if target(&c.salt, number) != c.target {
            return Err(invalid());
        }
        // Check expiration and consume atomically, before any account lookup.
        let mut used = self.used.lock().await;
        let tick = self.started.elapsed().as_secs();
        #[cfg(test)]
        let tick = tick + self.elapsed_offset;
        Self::prune(&mut used, tick);
        c.check_time(tick, now())?;
        let entry = (c.tick, c.salt);
        if used.contains(&entry) {
            return Err(invalid());
        }
        if used.len() >= CAPACITY {
            return Err(Error(StatusCode::TOO_MANY_REQUESTS, "请稍后登录"));
        }
        used.insert(entry);
        Ok(c.limit)
    }

    // Use the same monotonic clock for expiry and replay eviction. A wall
    // clock correction must never resurrect a previously accepted proof.
    fn prune(used: &mut BTreeSet<(u64, String)>, tick: u64) {
        while used
            .first()
            .is_some_and(|(issued, _)| tick >= issued + LIFETIME)
        {
            used.pop_first();
        }
    }

    pub(crate) async fn reap(&self) {
        let mut used = self.used.lock().await;
        Self::prune(&mut used, self.started.elapsed().as_secs());
    }

    pub(super) fn upgrade(&self, required: u32) -> axum::response::Response {
        use axum::response::IntoResponse;
        (
            StatusCode::CONFLICT,
            Json(serde_json::json!({
                "code":"pow_upgrade",
                "message":crate::http::language::message("登录验证强度已调整，请重试。"),
                "requestId":id(),
                "challenge":self.issue(required)
            })),
        )
            .into_response()
    }

    #[cfg(test)]
    pub(crate) fn test_proof(&self) -> serde_json::Value {
        serde_json::json!({"challenge": self.issue_number(BASE, 7), "number": 7})
    }
}

impl LoginChallenge {
    // Called only after authenticating both timestamps.
    fn check_time(&self, tick: u64, wall: i64) -> Result<()> {
        let age = tick.saturating_sub(self.tick);
        if age >= LIFETIME {
            return Err(POW_EXPIRED);
        }
        let remaining = (LIFETIME - age) as i64;
        if self.expires.abs_diff(wall + remaining) > CLOCK_TOLERANCE {
            return Err(POW_CLOCK_SKEW);
        }
        if self.expires <= wall {
            return Err(POW_EXPIRED);
        }
        Ok(())
    }
}

#[utoipa::path(
    get, path = "/sessions/challenge", operation_id = "getLoginChallenge",
    responses((status = 200, body = LoginChallenge))
)]
pub(super) async fn challenge(
    State(app): State<App>,
    headers: axum::http::HeaderMap,
) -> Json<LoginChallenge> {
    Json(
        app.login_pow
            .issue(app.login_limits.difficulty(&headers, app.secure)),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sha256_vector() {
        assert_eq!(
            target("yochacha", 42),
            "6a9bdb8d7bf8f7931b1ff37650973fca94102db049f24a45f8b989c1c96b29c5"
        );
    }

    #[tokio::test]
    async fn one_use_even_with_concurrent_submissions() {
        let pow = std::sync::Arc::new(LoginPow::default());
        let proof = pow.test_proof();
        let lock = pow.used.lock().await;
        let mut tasks = tokio::task::JoinSet::new();
        for _ in 0..32 {
            let pow = pow.clone();
            let copy = serde_json::from_value(proof.clone()).unwrap();
            tasks.spawn(async move { pow.consume(copy).await });
        }
        tokio::task::yield_now().await;
        drop(lock);
        let mut accepted = 0;
        while let Some(result) = tasks.join_next().await {
            match result.unwrap() {
                Ok(_) => accepted += 1,
                Err(e) => assert_eq!(e.0, StatusCode::BAD_REQUEST),
            }
        }
        assert_eq!(accepted, 1);
        pow.reap().await;
        assert_eq!(pow.used.lock().await.len(), 1);
        assert!(
            pow.consume(serde_json::from_value(proof).unwrap())
                .await
                .is_err()
        );
    }

    #[tokio::test]
    async fn correctly_signed_proof_is_rejected_after_its_lifetime() {
        let mut pow = LoginPow::default();
        let proof = serde_json::from_value(pow.test_proof()).unwrap();
        // A fresh Windows runner may have less uptime than LIFETIME.
        pow.elapsed_offset = LIFETIME;
        assert_eq!(pow.consume(proof).await, Err(POW_EXPIRED));
        assert!(pow.used.lock().await.is_empty());
    }

    #[test]
    fn expiry_and_eviction_follow_elapsed_time_even_after_clock_changes() {
        let pow = LoginPow::default();
        let c = pow.issue_number(BASE, 42);
        let issued = c.expires - LIFETIME as i64;
        assert_eq!(c.check_time(c.tick + 1, issued + 1), Ok(()));
        for jump in [-3600, 3600] {
            assert_eq!(c.check_time(c.tick + 1, issued + jump), Err(POW_CLOCK_SKEW));
        }
        let deadline = c.tick + LIFETIME;
        assert_eq!(c.check_time(deadline, issued), Err(POW_EXPIRED));
        let mut used = BTreeSet::from([(c.tick, c.salt), (deadline, id())]);
        LoginPow::prune(&mut used, deadline - 1);
        assert_eq!(used.len(), 2);
        LoginPow::prune(&mut used, deadline);
        assert_eq!(used.len(), 1);
        assert_eq!(used.first().unwrap().0, deadline);
    }

    #[tokio::test]
    async fn clock_errors_have_distinct_actionable_responses() {
        use axum::response::IntoResponse;
        for (error, code) in [
            (POW_CLOCK_SKEW, "pow_clock_skew"),
            (POW_EXPIRED, "pow_expired"),
        ] {
            let response = error.into_response();
            let body = axum::body::to_bytes(response.into_body(), 4096)
                .await
                .unwrap();
            let json: serde_json::Value = serde_json::from_slice(&body).unwrap();
            assert_eq!(json["code"], code);
            assert!(
                json["message"]
                    .as_str()
                    .unwrap()
                    .contains("synchronization")
            );
        }
    }

    #[tokio::test]
    async fn rejects_bad_answers_and_tampering_before_consumption() {
        let pow = LoginPow::default();
        let proof = || LoginProof {
            challenge: pow.issue_number(BASE, 42),
            number: 42,
        };
        let mut tampered = proof();
        tampered.challenge.tick = u64::MAX;
        assert_eq!(
            pow.consume(tampered).await.unwrap_err().0,
            StatusCode::BAD_REQUEST
        );
        let mut forged = proof();
        forged.challenge.expires = 0;
        assert_eq!(
            pow.consume(forged).await.unwrap_err().0,
            StatusCode::BAD_REQUEST
        );
        let mut wrong = proof();
        wrong.number += 1;
        assert!(pow.consume(wrong).await.is_err());
        let mut changed = proof();
        changed.challenge.limit *= 2;
        assert!(pow.consume(changed).await.is_err());
        let mut signed = proof();
        signed.challenge.signature = URL_SAFE_NO_PAD.encode([0u8; 32]);
        assert!(pow.consume(signed).await.is_err());
        assert!(pow.used.lock().await.is_empty());
    }
}
