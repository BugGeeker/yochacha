use crate::{auth::User, http::error::Result, state::App};
use sha2::{Digest, Sha256};
use yo_crypto::Key;

pub(crate) async fn queue_repair(app: &App, id: &str) -> Result<()> {
    // A concurrent rebuild may already have replaced this id.
    let mut tx = app.transaction().await?;
    sqlx::query(
        "INSERT OR IGNORE INTO preview_repairs(asset)
        SELECT asset FROM variants WHERE id=? AND purpose='thumb'",
    )
    .bind(id)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(())
}

// Check the whole small cache entry, even when the client requested a range.
// An authenticated footer alone cannot detect damage inside a data block.
pub(crate) async fn read_preview(
    app: &App,
    u: &User,
    id: &str,
    key: Option<Key>,
    size: u64,
    expected: Option<&[u8]>,
) -> Result<Vec<u8>> {
    let result = async {
        if !(1..=4 << 20).contains(&size) {
            return Err(yo_storage::Error::Invalid.into());
        }
        let mut reader = app.store.read(id, key, size).await?;
        let mut data = Vec::with_capacity(size as usize);
        while data.len() < size as usize {
            u.check()?;
            data.extend(reader.part(data.len() as u64, size - 1).await?);
        }
        if expected.is_some_and(|hash| hash != &Sha256::digest(&data)[..]) {
            return Err(yo_storage::Error::Invalid.into());
        }
        Ok(data)
    }
    .await;
    u.check()?;
    if result.is_err() {
        queue_repair(app, id).await?;
    }
    result
}
