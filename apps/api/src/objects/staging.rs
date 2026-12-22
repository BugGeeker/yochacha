use crate::http::error::Result;
use crate::state::{App, Tx};
use uuid::Uuid;
use yo_crypto::Key;

const BATCH: usize = 64;

// 只回收本实例登记、尚未发布的不可变版本。启动时尚无并发写入。
pub async fn recover_staging(app: &App) -> Result<()> {
    // A conflicting row stays in the journal. Advance past it even if the
    // whole page is retained. No other writer is active during recovery.
    let mut cursor = String::new();
    loop {
        let ids = sqlx::query_scalar::<_, String>(
            "SELECT id FROM staging WHERE id>? AND id NOT IN (SELECT id FROM variants)
             ORDER BY id LIMIT ?",
        )
        .bind(&cursor)
        .bind(BATCH as i64)
        .fetch_all(&app.db)
        .await?;
        let Some(last) = ids.last() else { break };
        cursor.clone_from(last);
        clean_batch(app, &ids).await?;
    }
    Ok(())
}

pub(crate) async fn discard_many(app: &App, ids: &[String]) {
    for chunk in ids.chunks(BATCH) {
        let _hold = app.backup.unlink.read().await;
        if let Err(err) = clean_batch(app, chunk).await {
            tracing::warn!(?err, "未发布的文件将在启动时清理");
        }
    }
}

async fn clean_batch(app: &App, chunk: &[String]) -> Result<()> {
    let mut batch = Vec::with_capacity(chunk.len());
    for id in chunk {
        let parsed = Uuid::parse_str(id).map_err(|_| yo_storage::Error::Invalid)?;
        batch.push((id.as_str(), parsed));
    }
    let conflicts = app
        .store
        .delete_batch(batch.iter().map(|(_, id)| *id).collect())
        .await?;
    // A collision must preserve both files and the cleanup journal. Do not
    // make the rest of the library unavailable after a failed deletion.
    let mut gone = Vec::with_capacity(batch.len());
    for (id, parsed) in &batch {
        if conflicts.contains(parsed) {
            tracing::warn!(id=%id, "待清理媒体的新旧路径冲突，保留文件和清理记录");
        } else {
            gone.push(*id);
        }
    }
    forget_batch(app, &gone).await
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

async fn forget_batch(app: &App, ids: &[&str]) -> Result<()> {
    if ids.is_empty() {
        return Ok(());
    }
    let mut query = sqlx::QueryBuilder::new("DELETE FROM staging WHERE id IN (");
    {
        let mut separated = query.separated(",");
        for id in ids {
            separated.push_bind(*id);
        }
    }
    query.push(")");
    query.build().execute(&app.db).await?;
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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{backup::Control, bootstrap::open_library};
    use std::path::{Path, PathBuf};
    use tokio::fs;

    fn object(media: &Path, id: &str) -> PathBuf {
        let name = id.replace('-', "");
        media.join(&name[..3]).join(name)
    }

    #[tokio::test]
    async fn startup_clears_staging_in_batches_and_keeps_conflicts() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        let control = Control::init(root.to_owned(), root.join("objects"), Default::default())
            .await
            .unwrap();
        let app = open_library(control.clone(), false).await.unwrap();
        let media = root.join("objects");
        let mut ids = Vec::new();
        for _ in 0..70 {
            let id = crate::state::id();
            let mut writer = stage(&app, &id, None).await.unwrap();
            writer.push(b"data").await.unwrap();
            writer.finish().await.unwrap();
            ids.push(id);
        }
        let clash = Uuid::from_u128(1).to_string();
        let mut writer = stage(&app, &clash, None).await.unwrap();
        writer.push(b"data").await.unwrap();
        writer.finish().await.unwrap();
        let clash_name = clash.replace('-', "");
        fs::write(media.join(&clash_name), b"legacy").await.unwrap();
        let dangling = crate::state::id();
        sqlx::query("INSERT INTO staging VALUES(?)")
            .bind(&dangling)
            .execute(&app.db)
            .await
            .unwrap();
        // Interrupt after unlink, before retiring the journal. Recovery must
        // be idempotent for both missing files and retained collisions.
        sqlx::raw_sql("CREATE TRIGGER interrupted BEFORE DELETE ON staging BEGIN SELECT RAISE(ABORT,'interrupted'); END;")
            .execute(&app.db).await.unwrap();
        assert!(recover_staging(&app).await.is_err());
        assert_eq!(
            sqlx::query_scalar::<_, i64>("SELECT count(*) FROM staging")
                .fetch_one(&app.db)
                .await
                .unwrap(),
            72
        );
        sqlx::query("DROP TRIGGER interrupted")
            .execute(&app.db)
            .await
            .unwrap();
        app.db.close().await;
        drop(app);

        let app = open_library(control, false).await.unwrap();
        for id in &ids {
            assert!(!object(&media, id).exists(), "{id} should be deleted");
        }
        assert!(!object(&media, &dangling).exists());
        assert!(object(&media, &clash).exists());
        assert_eq!(fs::read(media.join(&clash_name)).await.unwrap(), b"legacy");
        let left: Vec<String> = sqlx::query_scalar("SELECT id FROM staging")
            .fetch_all(&app.db)
            .await
            .unwrap();
        assert_eq!(left, vec![clash]);
    }
}
