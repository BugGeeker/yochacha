// Only the active library may enqueue repairs. A restored candidate is opened
// for validation before the active generation changes.
use crate::state::App;
use std::time::{Duration, Instant};

async fn page(db: &sqlx::SqlitePool, after: &str) -> sqlx::Result<Option<(String, u64)>> {
    // Bound the range *before* filtering. LIMIT on missing thumbnails alone
    // could scan millions of complete assets in one write statement.
    // Read the covering (asset,purpose) index. A complete page should
    // never have to wait for, or take, SQLite's single writer lock.
    let (last, missing) = sqlx::query_as::<_, (Option<String>, Option<bool>)>(
        "SELECT max(asset), max(missing) FROM (
           SELECT asset, max(purpose='main') AND NOT max(purpose='thumb') AS missing
           FROM variants WHERE asset>? GROUP BY asset ORDER BY asset LIMIT 1024
         )",
    )
    .bind(after)
    .fetch_one(db)
    .await?;
    let Some(last) = last else { return Ok(None) };
    if missing != Some(true) {
        return Ok(Some((last, 0)));
    }
    // Recheck both variants atomically with enqueue. Publishing a thumbnail
    // removes the repair in its own transaction. Preserve prior failures.
    let added = sqlx::query(
        "INSERT OR IGNORE INTO preview_repairs(asset)
         SELECT m.asset FROM variants m
         WHERE m.asset>? AND m.asset<=? AND m.purpose='main'
         AND NOT EXISTS (SELECT 1 FROM variants t WHERE t.asset=m.asset AND t.purpose='thumb')",
    )
    .bind(after)
    .bind(&last)
    .execute(db)
    .await?
    .rows_affected();
    Ok(Some((last, added)))
}

pub(super) async fn scan(app: App) {
    let start = Instant::now();
    let mut cursor = String::new();
    let mut queued = 0;
    let mut pages = 0;
    let mut delay = Duration::ZERO;
    while !app.db.is_closed() {
        tokio::time::sleep(delay).await;
        delay = Duration::from_millis(500);
        #[cfg(windows)]
        let Some(_batch) = super::desktop::batch() else {
            return;
        };
        let Ok(_access) = app.backup.access.try_read() else {
            continue;
        };
        if app.db.is_closed() {
            return;
        }
        if app.backup.paused() || app.backup.operation.try_lock().is_err() {
            continue;
        }
        let batch = Instant::now();
        match page(&app.db, &cursor).await {
            Ok(Some((last, count))) => {
                cursor = last;
                queued += count;
                pages += 1;
                delay = batch.elapsed().max(Duration::from_millis(5));
            }
            Ok(None) => {
                tracing::info!(
                    pages,
                    queued,
                    scan_ms = start.elapsed().as_millis() as u64,
                    "缺失缩略图后台扫描完成"
                );
                return;
            }
            Err(error) => {
                tracing::warn!(?error, pages, queued, "缩略图扫描失败，将重试当前页");
                delay = Duration::from_secs(30);
            }
        }
    }
}

#[tokio::test]
async fn scan_skips_complete_pages_and_preserves_failed_repairs() {
    let db = sqlx::sqlite::SqlitePoolOptions::new()
        .max_connections(1)
        .connect("sqlite::memory:")
        .await
        .unwrap();
    sqlx::raw_sql(
        "CREATE TABLE variants(asset TEXT,purpose TEXT,UNIQUE(asset,purpose));
         CREATE TABLE preview_repairs(asset TEXT PRIMARY KEY, failed INTEGER DEFAULT 0);
         WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<1024)
         INSERT INTO variants SELECT printf('%04d',i),'main' FROM n;
         INSERT INTO variants SELECT asset,'thumb' FROM variants;
         INSERT INTO variants VALUES('a','main'),('b','main'),('c','source');
         INSERT INTO preview_repairs VALUES('a',1);",
    )
    .execute(&db)
    .await
    .unwrap();
    // Even an INSERT selecting zero rows would fail in query-only mode.
    sqlx::query("PRAGMA query_only=ON")
        .execute(&db)
        .await
        .unwrap();
    let (cursor, added) = page(&db, "").await.unwrap().unwrap();
    sqlx::query("PRAGMA query_only=OFF")
        .execute(&db)
        .await
        .unwrap();
    assert_eq!(added, 0);
    let (last, added) = page(&db, &cursor).await.unwrap().unwrap();
    assert_eq!(added, 1);
    assert!(page(&db, &last).await.unwrap().is_none());
    assert_eq!(page(&db, &cursor).await.unwrap().unwrap().1, 0);
    let repairs: Vec<(String, i64)> =
        sqlx::query_as("SELECT * FROM preview_repairs ORDER BY asset")
            .fetch_all(&db)
            .await
            .unwrap();
    assert_eq!(repairs, vec![("a".into(), 1), ("b".into(), 0)]);
}
