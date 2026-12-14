use crate::http::error::Result;
use crate::state::{App, Tx};
use yo_crypto::Key;

// 只回收本实例登记、尚未发布的不可变版本。启动时尚无并发写入。
pub async fn recover_staging(app: &App) -> Result<()> {
    let ids=sqlx::query_scalar::<_,String>("SELECT id FROM staging WHERE id NOT IN (SELECT id FROM variants) AND id NOT IN (SELECT original FROM cleanup_tasks)").fetch_all(&app.db).await?;
    for v in ids {
        discard(app, &v).await?
    }
    Ok(())
}

pub(crate) async fn discard(app: &App, v: &str) -> Result<()> {
    let _hold = app.backup.unlink.read().await;
    app.store.delete(v).await?;
    sqlx::query("DELETE FROM staging WHERE id=?")
        .bind(v)
        .execute(&app.db)
        .await?;
    Ok(())
}

pub async fn stage(app: &App, v: &str, key: Option<Key>) -> Result<yo_storage::Writer> {
    let writer = app.store.write(v, key).await?;
    sqlx::query("INSERT INTO staging VALUES(?)")
        .bind(v)
        .execute(&app.db)
        .await?;
    Ok(writer)
}

pub async fn published(tx: &mut Tx<'_>, v: &str) -> Result<()> {
    sqlx::query("DELETE FROM staging WHERE id=? RETURNING id")
        .bind(v)
        .fetch_one(&mut **tx)
        .await?;
    Ok(())
}
