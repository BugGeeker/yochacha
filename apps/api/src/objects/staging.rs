use crate::http::error::Result;
use crate::state::{App, Tx};
use yo_crypto::Key;

// 只回收本实例登记、尚未发布的不可变版本。启动时尚无并发写入。
pub async fn recover_staging(app: &App) -> Result<()> {
    let ids = sqlx::query_scalar::<_, String>(
        "SELECT id FROM staging WHERE id NOT IN (SELECT id FROM variants)",
    )
    .fetch_all(&app.db)
    .await?;
    for v in ids {
        // A collision must preserve both files and the cleanup journal. Do not
        // make the rest of the library unavailable after a failed deletion.
        match app.store.delete(&v).await {
            Err(yo_storage::Error::Io(e)) if e.kind() == std::io::ErrorKind::AlreadyExists => {
                tracing::warn!(id=%v, "待清理媒体的新旧路径冲突，保留文件和清理记录");
            }
            Err(e) => return Err(e.into()),
            Ok(()) => forget(app, &v).await?,
        }
    }
    Ok(())
}

pub(crate) async fn discard(app: &App, v: &str) -> Result<()> {
    let _hold = app.backup.unlink.read().await;
    app.store.delete(v).await?;
    forget(app, v).await
}

async fn forget(app: &App, v: &str) -> Result<()> {
    sqlx::query("DELETE FROM staging WHERE id=?")
        .bind(v)
        .execute(&app.db)
        .await?;
    Ok(())
}

pub async fn stage(app: &App, v: &str, key: Option<Key>) -> Result<yo_storage::Writer> {
    app.media_activity.record(1);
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
