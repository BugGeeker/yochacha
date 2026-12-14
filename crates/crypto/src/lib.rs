//! 密钥封装和分块认证。上下文由调用方按用户、资产、版本和用途绑定。
use argon2::{Argon2, PasswordHash, PasswordHasher, PasswordVerifier, password_hash::SaltString};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD as B64};
use chacha20poly1305::{
    KeyInit, XChaCha20Poly1305, XNonce,
    aead::{Aead, OsRng, Payload, rand_core::RngCore},
};
use crypto_box::{PublicKey, SecretKey};
use zeroize::Zeroizing;
pub type Key = Zeroizing<[u8; 32]>;
#[derive(Debug, thiserror::Error)]
#[error("密钥或数据验证失败")]
pub struct Invalid;
pub type Result<T> = std::result::Result<T, Invalid>;
pub fn random() -> Key {
    let mut secret = Key::default();
    OsRng.fill_bytes(&mut *secret);
    secret
}
pub fn encode(key: &Key) -> String {
    B64.encode(key.as_slice())
}
pub fn decode(s: &str) -> Result<Key> {
    key(&Zeroizing::new(B64.decode(s.trim()).map_err(|_| Invalid)?))
}
pub fn key(bytes: &[u8]) -> Result<Key> {
    Ok(Zeroizing::new(bytes.try_into().map_err(|_| Invalid)?))
}
pub fn password_hash(password: &str) -> Result<String> {
    Argon2::default()
        .hash_password(password.as_bytes(), &SaltString::generate(&mut OsRng))
        .map(|h| h.to_string())
        .map_err(|_| Invalid)
}
pub fn verify(password: &str, hash: &str) -> bool {
    PasswordHash::new(hash).is_ok_and(|h| {
        Argon2::default()
            .verify_password(password.as_bytes(), &h)
            .is_ok()
    })
}
pub fn derive(password: &str, salt: &[u8]) -> Result<Key> {
    let mut result = Key::default();
    Argon2::default()
        .hash_password_into(password.as_bytes(), salt, &mut *result)
        .map_err(|_| Invalid)?;
    Ok(result)
}
pub const OVERHEAD: usize = 40;
pub fn seal(k: &Key, context: &str, plain: &[u8]) -> Result<Vec<u8>> {
    let mut nonce = [0; 24];
    OsRng.fill_bytes(&mut nonce);
    let cipher = XChaCha20Poly1305::new((&**k).into());
    let encrypted = cipher
        .encrypt(
            XNonce::from_slice(&nonce),
            Payload {
                msg: plain,
                aad: context.as_bytes(),
            },
        )
        .map_err(|_| Invalid)?;
    Ok([nonce.as_slice(), &encrypted].concat())
}
pub fn open(k: &Key, context: &str, sealed: &[u8]) -> Result<Zeroizing<Vec<u8>>> {
    if sealed.len() < OVERHEAD {
        return Err(Invalid);
    }
    let cipher = XChaCha20Poly1305::new((&**k).into());
    let v = cipher
        .decrypt(
            XNonce::from_slice(&sealed[..24]),
            Payload {
                msg: &sealed[24..],
                aad: context.as_bytes(),
            },
        )
        .map_err(|_| Invalid)?;
    Ok(Zeroizing::new(v))
}
pub fn unwrap_key(k: &Key, context: &str, sealed: &[u8]) -> Result<Key> {
    key(&open(k, context, sealed)?)
}
pub fn public(secret: &Key) -> [u8; 32] {
    SecretKey::from(**secret).public_key().to_bytes()
}
pub fn share(public: &[u8], context: &str, k: &Key) -> Result<Vec<u8>> {
    let mut msg = Zeroizing::new(context.as_bytes().to_vec());
    msg.extend_from_slice(&**k);
    PublicKey::from_slice(public)
        .map_err(|_| Invalid)?
        .seal(&mut OsRng, &msg)
        .map_err(|_| Invalid)
}
pub fn receive(secret: &Key, context: &str, sealed: &[u8]) -> Result<Key> {
    if sealed.len() < 80 {
        return Err(Invalid);
    }
    let msg = Zeroizing::new(
        SecretKey::from(**secret)
            .unseal(sealed)
            .map_err(|_| Invalid)?,
    );
    key(msg.strip_prefix(context.as_bytes()).ok_or(Invalid)?)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn isolate_keys() {
        let a = random();
        let b = random();
        let c = seal(&a, "asset:1", &*b).unwrap();
        assert!(open(&a, "asset:2", &c).is_err());
        assert!(open(&b, "asset:1", &c).is_err());
        let d = share(&public(&a), "grant:a", &b).unwrap();
        assert_eq!(receive(&a, "grant:a", &d).unwrap(), b);
        assert!(receive(&a, "grant:b", &d).is_err());
        assert!(receive(&b, "grant:a", &d).is_err());
    }
}
