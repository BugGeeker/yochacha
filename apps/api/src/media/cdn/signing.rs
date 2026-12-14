use super::{Config, Provider, id};
use super::{Result, denied};
use base64::{Engine, engine::general_purpose::STANDARD};
use hmac::{Hmac, Mac};
use md5::{Digest, Md5};
use ring::{
    rand::SystemRandom,
    signature::{RSA_PKCS1_SHA256, RsaKeyPair},
};
use sha2::Sha256;
use std::{env, sync::OnceLock};

pub(super) fn cloudfront() -> Option<&'static (String, RsaKeyPair)> {
    static PAIR: OnceLock<Option<(String, RsaKeyPair)>> = OnceLock::new();
    PAIR.get_or_init(|| {
        let id = env::var("YOCHACHA_CLOUDFRONT_ID").ok()?;
        if id.is_empty() || id.len() > 64 || !id.bytes().all(|b| b.is_ascii_alphanumeric()) {
            return None;
        }
        let der = zeroize::Zeroizing::new(
            std::fs::read(env::var_os("YOCHACHA_CLOUDFRONT_KEY_FILE")?).ok()?,
        );
        let key = RsaKeyPair::from_pkcs8(&der).ok()?;
        (key.public().modulus_len() == 256).then_some((id, key))
    })
    .as_ref()
}
fn encode(bytes: &[u8]) -> String {
    STANDARD
        .encode(bytes)
        .replace('+', "-")
        .replace('/', "~")
        .replace('=', "_")
}
fn policy(resource: &str, expires: i64) -> Result<String> {
    let (id, key) = cloudfront().ok_or_else(denied)?;
    let policy = serde_json::json!({
        "Statement":[{"Resource":resource,"Condition":{"DateLessThan":{"AWS:EpochTime":expires}}}]
    });
    let bytes = serde_json::to_vec(&policy).map_err(|_| denied())?;
    let mut signature = [0; 256];
    key.sign(
        &RSA_PKCS1_SHA256,
        &SystemRandom::new(),
        &bytes,
        &mut signature,
    )
    .map_err(|_| denied())?;
    Ok(format!(
        "Policy={}&Signature={}&Key-Pair-Id={id}&Hash-Algorithm=SHA256",
        encode(&bytes),
        encode(&signature)
    ))
}

// Type A 控制台要求字母数字密钥。32 个随机十六进制字符。
pub(super) fn secret() -> String {
    yo_crypto::random()[..16]
        .iter()
        .map(|v| format!("{v:02x}"))
        .collect()
}
fn type_a(path: &str, time: i64, nonce: &str, key: &str) -> String {
    let fields = format!("{time}-{nonce}-0");
    let digest = Md5::digest(format!("{path}-{fields}-{key}"));
    format!("{fields}-{digest:x}")
}
impl Config {
    pub(super) fn urls(&self, paths: Vec<String>, time: i64) -> Result<Vec<String>> {
        if self.public.provider == Provider::Cloudfront {
            let (prefix, _) = paths
                .first()
                .and_then(|p| p.rsplit_once('/'))
                .ok_or_else(denied)?;
            let query = policy(
                &format!("{}{prefix}/*.bin", self.public.edge),
                time + self.public.ttl,
            )?;
            return Ok(paths
                .iter()
                .map(|p| format!("{}{p}?{query}", self.public.edge))
                .collect());
        }
        paths.iter().map(|path| self.sign(path, time)).collect()
    }
    pub(super) fn sign(&self, path: &str, time: i64) -> Result<String> {
        let nonce = id().replace('-', "");
        let query = match self.public.provider {
            Provider::Cloudfront => policy(
                &format!("{}{path}", self.public.edge),
                time + self.public.ttl,
            )?,
            Provider::Aliyun | Provider::Tencent => {
                let param = if self.public.provider == Provider::Aliyun {
                    "auth_key"
                } else {
                    "sign"
                };
                format!("{param}={}", type_a(path, time, &nonce, &self.signer))
            }
            Provider::Hmac | Provider::Cloudflare => {
                let expires = time + self.public.ttl;
                let mut mac = Hmac::<Sha256>::new_from_slice(self.signer.as_bytes()).unwrap();
                mac.update(format!("{path}\n{expires}\n{nonce}").as_bytes());
                format!("e={expires}&n={nonce}&s={:x}", mac.finalize().into_bytes())
            }
        };
        Ok(format!("{}{path}?{query}", self.public.edge))
    }
}
#[test]
fn tencent_official_example() {
    assert_eq!(
        type_a(
            "/test.jpg",
            1582791032,
            "im1acp76sx9sdqe601v",
            "dimtm5evg50ijsx2hvuwyfoiu65"
        ),
        "1582791032-im1acp76sx9sdqe601v-0-3fbb88382c9356b6faaf9d68c7b2ae3a"
    );
}
