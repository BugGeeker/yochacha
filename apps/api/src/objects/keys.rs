use crate::auth::User;
use crate::http::error::{Result, denied};
use yo_crypto as crypto;
use yo_crypto::Key;

pub fn asset_key(user: &User, a: &str, wrapped: Option<Vec<u8>>) -> Result<Option<Key>> {
    if !user.encrypted {
        return Ok(None);
    }
    Ok(Some(crypto::unwrap_key(
        user.master()?,
        &format!("asset/{a}"),
        &wrapped.ok_or_else(denied)?,
    )?))
}

pub fn file_key(
    asset: &str,
    v: &str,
    key: Option<&Key>,
    wrapped: Option<Vec<u8>>,
) -> Result<Option<Key>> {
    match key {
        None => Ok(None),
        Some(k) => Ok(Some(crypto::unwrap_key(
            k,
            &format!("file/{asset}/{v}"),
            &wrapped.ok_or_else(denied)?,
        )?)),
    }
}

pub fn new_file(asset: &str, v: &str, key: Option<&Key>) -> Result<(Option<Key>, Option<Vec<u8>>)> {
    match key {
        None => Ok((None, None)),
        Some(k) => {
            let f = crypto::random();
            let w = crypto::seal(k, &format!("file/{asset}/{v}"), &*f)?;
            Ok((Some(f), Some(w)))
        }
    }
}
