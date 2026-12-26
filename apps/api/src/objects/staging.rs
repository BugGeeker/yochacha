use crate::http::error::Result;
use crate::state::App;
use std::time::{Duration, Instant};
use uuid::Uuid;
use yo_crypto::Key;

const BATCH: usize = 64;

// Linux syncfs flushes the entire filesystem. Amortize that cost only during
// exclusive startup. Other platforms retain directory handles until fsync.
const RECOVERY_BATCH: usize = if cfg!(target_os = "linux") {
    32 * BATCH
} else {
    BATCH
};

#[derive(Default)]
struct Recovery {
    query: Duration,
    delete: Duration,
    sync: Duration,
    journal: Duration,
    conflicts: usize,
}

// No publisher or writer can run until recovery succeeds. Keep every journal
// row until all unlinks in the group have crossed the durability barrier.
pub async fn recover_staging(app: &App) -> Result<()> {
    let mut cursor = String::new();
    let mut stats = Recovery::default();
    let mut processed = 0;
    let mut batches = 0;
    let mut progress = Instant::now();
    let mut group = Vec::new();
    loop {
        let start = Instant::now();
        let ids = sqlx::query_scalar::<_, String>(
            "SELECT id FROM staging WHERE id>? AND id NOT IN (SELECT id FROM variants)
             ORDER BY id LIMIT ?",
        )
        .bind(&cursor)
        .bind(BATCH as i64)
        .fetch_all(&app.db)
        .await?;
        stats.query += start.elapsed();
        let end = ids.len() < BATCH;
        if let Some(last) = ids.last() {
            cursor.clone_from(last);
        }
        group.extend(ids);
        if !group.is_empty() && (end || group.len() == RECOVERY_BATCH) {
            clean_batch(app, &group, &mut stats).await?;
            processed += group.len();
            batches += 1;
            group.clear();
        }
        if end || progress.elapsed() >= Duration::from_secs(5) {
            tracing::info!(
                processed,
                batches,
                conflicts = stats.conflicts,
                query_ms = stats.query.as_millis() as u64,
                delete_ms = stats.delete.as_millis() as u64,
                sync_ms = stats.sync.as_millis() as u64,
                journal_ms = stats.journal.as_millis() as u64,
                complete = end,
                "staging recovery"
            );
            progress = Instant::now();
        }
        if end {
            return Ok(());
        }
    }
}

pub(crate) async fn discard_many(app: &App, ids: &[String]) {
    for chunk in ids.chunks(BATCH) {
        let _hold = app.backup.unlink.read().await;
        if let Err(err) = clean_batch(app, chunk, &mut Recovery::default()).await {
            tracing::warn!(?err, "未发布的文件将在启动时清理");
        }
    }
}

async fn clean_batch(app: &App, chunk: &[String], stats: &mut Recovery) -> Result<()> {
    let mut batch = Vec::with_capacity(chunk.len());
    for id in chunk {
        let parsed = Uuid::parse_str(id).map_err(|_| yo_storage::Error::Invalid)?;
        // SQL excludes published IDs by exact text, but the store normalizes
        // UUID spellings. A compact/uppercase alias could unlink a live file.
        if parsed.hyphenated().encode_lower(&mut Uuid::encode_buffer()) != id.as_str() {
            stats.conflicts += 1;
            tracing::warn!(%parsed, "暂存对象 ID 格式冲突，保留文件和清理记录");
            continue;
        }
        batch.push((id.as_str(), parsed));
    }
    if batch.is_empty() {
        return Ok(());
    }
    let start = Instant::now();
    let (conflicts, sync) = app
        .store
        .delete_batch_timed(batch.iter().map(|(_, id)| *id).collect())
        .await
        .inspect_err(|error| tracing::error!(?error, "暂存删除或同步失败，保留回收记录"))?;
    stats.sync += sync;
    stats.delete += start.elapsed().saturating_sub(sync);
    stats.conflicts += conflicts.len();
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
    let start = Instant::now();
    forget_batch(app, &gone).await?;
    stats.journal += start.elapsed();
    Ok(())
}

// Error paths may see an ambiguous COMMIT. Only the owner of a new,
// unpublished staging ID may call this after its writer has stopped.
pub(crate) async fn discard_staged(app: &App, v: &str) {
    if Uuid::parse_str(v).is_ok_and(|id| id.to_string() == v)
        && sqlx::query_scalar::<_, bool>(
            "SELECT EXISTS(SELECT 1 FROM staging WHERE id=?1)
             AND NOT EXISTS(SELECT 1 FROM variants WHERE id=?1)",
        )
        .bind(v)
        .fetch_one(&app.db)
        .await
        .unwrap_or(false)
    {
        let _ = discard(app, v).await;
    }
}

pub(crate) async fn discard(app: &App, v: &str) -> Result<()> {
    let _hold = app.backup.unlink.read().await;
    app.store.delete(v).await?;
    forget(app, v).await
}

async fn forget(app: &App, v: &str) -> Result<()> {
    let mut tx = app.transaction().await?;
    sqlx::query("DELETE FROM staging WHERE id=?")
        .bind(v)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(())
}

async fn forget_batch(app: &App, ids: &[&str]) -> Result<()> {
    if ids.is_empty() {
        return Ok(());
    }
    let mut tx = app.transaction().await?;
    let mut query = sqlx::QueryBuilder::new("DELETE FROM staging WHERE id IN (");
    {
        let mut separated = query.separated(",");
        for id in ids {
            separated.push_bind(*id);
        }
    }
    query.push(")");
    query.build().execute(&mut *tx).await?;
    tx.commit().await?;
    Ok(())
}

pub async fn stage(app: &App, v: &str, key: Option<Key>) -> Result<yo_storage::Writer> {
    app.media_activity.record(1);
    let writer = app.store.write(v, key).await?;
    #[cfg(unix)]
    let writer = if crate::imports::fnos::enabled() {
        writer.reserve_space(crate::imports::fnos::MEDIA_RESERVE)
    } else {
        writer
    };
    let mut tx = app.transaction().await?;
    sqlx::query("INSERT INTO staging VALUES(?)")
        .bind(v)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(writer)
}

pub async fn published(tx: &mut sqlx::SqliteConnection, v: &str) -> Result<()> {
    sqlx::query("DELETE FROM staging WHERE id=? RETURNING id")
        .bind(v)
        .fetch_one(&mut *tx)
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
    async fn recovery_never_deletes_a_published_version_with_a_stale_journal_row() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        let media = root.join("objects");
        let control = Control::init(root.to_owned(), media.clone(), Default::default())
            .await
            .unwrap();
        let app = open_library(control.clone(), false).await.unwrap();
        let id = Uuid::from_u128(0xabcdef).to_string();
        let mut writer = stage(&app, &id, None).await.unwrap();
        writer.push(b"main").await.unwrap();
        writer.finish().await.unwrap();
        sqlx::raw_sql(
            "
            INSERT INTO users(id,username,hash,admin,first_login) VALUES('u','u','',1,0);
            INSERT INTO imports(id,owner,request,created) VALUES('b','u','r',0);
            INSERT INTO assets(id,owner,batch,name,title,kind,grouping,position,created)
              VALUES('a','u','b','a','a','image','',0,0);
        ",
        )
        .execute(&app.db)
        .await
        .unwrap();
        sqlx::query("INSERT INTO variants(id,asset,purpose,mime,size,verified) VALUES(?,'a','main','image/png',4,1)")
            .bind(&id).execute(&app.db).await.unwrap();
        let aliases = [id.replace('-', ""), id.to_uppercase()];
        for alias in &aliases {
            sqlx::query("INSERT INTO staging VALUES(?)")
                .bind(alias)
                .execute(&app.db)
                .await
                .unwrap();
        }
        for key in [&id, &aliases[0], &aliases[1]] {
            discard_staged(&app, key).await;
            assert_eq!(fs::read(object(&media, &id)).await.unwrap(), b"main");
        }
        app.db.close().await;
        drop(app);
        for _ in 0..2 {
            let app = open_library(control.clone(), false).await.unwrap();
            assert_eq!(fs::read(object(&media, &id)).await.unwrap(), b"main");
            let pending = sqlx::query_scalar::<_, String>("SELECT id FROM staging")
                .fetch_all(&app.db)
                .await
                .unwrap();
            assert_eq!(pending.len(), 3);
            assert!(pending.contains(&id) && aliases.iter().all(|a| pending.contains(a)));
            app.db.close().await;
        }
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
