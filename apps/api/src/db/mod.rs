pub(crate) mod migrations;

#[tokio::test]
async fn sqlite_includes_wal_page_size_fix() {
    // SQLx also accepts older libsqlite3-sys releases. Check the actual engine
    // so lockfile updates or system linking cannot regress RUSTSEC-2026-0459.
    let db = sqlx::SqlitePool::connect("sqlite::memory:").await.unwrap();
    let version: String = sqlx::query_scalar("SELECT sqlite_version()")
        .fetch_one(&db)
        .await
        .unwrap();
    let mut parts = version.split('.').map(|s| s.parse::<u32>().unwrap());
    let release = (parts.next().unwrap(), parts.next().unwrap());
    assert!(release >= (3, 54), "SQLite {version} predates the WAL fix");
}
