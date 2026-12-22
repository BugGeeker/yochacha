use super::User;
use crate::{http::error::Result, state::App};
use axum::{Json, extract::State};
use sqlx::SqlitePool;
use yo_storage::{BLOCK, Store};

#[derive(serde::Serialize, utoipa::ToSchema, sqlx::FromRow)]
pub(super) struct LibraryUsage {
    images: i64,
    videos: i64,
    pdf: i64,
    database: i64,
}

/// 当前库各类文件的字节数。媒体按所属作品分类，含预览和加密开销。
#[utoipa::path(
    get,
    path = "/admin/storage",
    operation_id = "getLibraryUsage",
    responses((status = 200, body = LibraryUsage))
)]
pub(super) async fn usage(State(app): State<App>, user: User) -> Result<Json<LibraryUsage>> {
    user.admin()?;
    let result = measure(&app.db).await?;
    user.check()?;
    Ok(Json(result))
}

async fn measure(db: &SqlitePool) -> Result<LibraryUsage> {
    // Count each managed object once, independent of collections and shares.
    // One read snapshot includes the logical database pages even in WAL mode.
    // Every encrypted object has a footer and at least one authenticated block.
    let first_block = Store::encoded_len(1, true)? - 1;
    Ok(sqlx::query_as(
        "SELECT coalesce(sum(bytes) FILTER (WHERE kind='image'),0) images,
                coalesce(sum(bytes) FILTER (WHERE kind='video'),0) videos,
                coalesce(sum(bytes) FILTER (WHERE kind='pdf'),0) pdf,
                (SELECT page_count FROM pragma_page_count) *
                (SELECT page_size FROM pragma_page_size) AS \"database\"
         FROM (
            SELECT a.kind, v.size + CASE WHEN v.wrapped IS NULL THEN 0
                     ELSE ? + ((v.size - 1) / ?) * ? END AS bytes
            FROM variants v JOIN assets a ON a.id=v.asset
         )",
    )
    .bind(first_block as i64)
    .bind(BLOCK as i64)
    .bind(yo_crypto::OVERHEAD as i64)
    .fetch_one(db)
    .await?)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn database_and_all_variants_are_counted_by_owner_asset_kind() {
        let db = SqlitePool::connect("sqlite::memory:").await.unwrap();
        sqlx::raw_sql(
            "CREATE TABLE assets(id INTEGER PRIMARY KEY,kind TEXT);
             CREATE TABLE variants(asset INTEGER,size INTEGER,wrapped BLOB);
             INSERT INTO assets VALUES (1,'image'),(2,'video'),(3,'pdf');",
        )
        .execute(&db)
        .await
        .unwrap();
        let empty = measure(&db).await.unwrap();
        assert_eq!((empty.images, empty.videos, empty.pdf), (0, 0, 0));
        assert!(empty.database > 0);
        sqlx::query("INSERT INTO variants VALUES (1,10,NULL),(1,32,NULL),(2,?,x'01'),(2,?,x'02'),(3,1,x'03')")
            .bind(BLOCK as i64)
            .bind(BLOCK as i64 + 1)
            .execute(&db).await.unwrap();
        let used = measure(&db).await.unwrap();
        assert_eq!(used.images, 42);
        let sealed = |size| Store::encoded_len(size, true).unwrap() as i64;
        assert_eq!(used.videos, sealed(BLOCK as u64) + sealed(BLOCK as u64 + 1));
        assert_eq!(used.pdf, sealed(1));
        assert_eq!(used.database, empty.database);
    }
}
