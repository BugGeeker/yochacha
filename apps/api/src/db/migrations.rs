use crate::state::Tx;
#[cfg(test)]
use sqlx::{Row, SqlitePool};

pub(crate) const SCHEMA: i64 = 6;
pub(crate) async fn migrate(
    tx: &mut Tx<'_>,
) -> std::result::Result<(), Box<dyn std::error::Error + Send + Sync>> {
    migrate_to(tx, SCHEMA).await
}

pub(crate) async fn migrate_to(
    tx: &mut Tx<'_>,
    target: i64,
) -> std::result::Result<(), Box<dyn std::error::Error + Send + Sync>> {
    let version = sqlx::query_scalar::<_, i64>("PRAGMA user_version")
        .fetch_one(&mut **tx)
        .await?;
    let migrations = [
        include_str!("../../migrations/001_initial.sql"),
        include_str!("../../migrations/002_creators.sql"),
        include_str!("../../migrations/003_collection_order.sql"),
        include_str!("../../migrations/004_backup_settings.sql"),
        include_str!("../../migrations/005_smart_covers.sql"),
        include_str!("../../migrations/006_locales.sql"),
    ];
    if !(0..=SCHEMA).contains(&target) || !(0..=target).contains(&version) {
        return Err("数据库版本较新".into());
    }
    for sql in &migrations[version as usize..target as usize] {
        sqlx::raw_sql(sql).execute(&mut **tx).await?;
    }
    Ok(())
}

#[tokio::test]
async fn upgrade_v1_keeps_existing_membership() {
    let pool = sqlx::SqlitePool::connect("sqlite::memory:").await.unwrap();
    let mut tx = pool.begin().await.unwrap();
    sqlx::raw_sql(include_str!("../../migrations/001_initial.sql"))
        .execute(&mut *tx)
        .await
        .unwrap();
    sqlx::raw_sql("
      INSERT INTO users(id,username,hash,admin,first_login) VALUES('u','u','',1,0);
      INSERT INTO imports(id,owner,request,created) VALUES('b','u','r',0);
      INSERT INTO assets(id,owner,batch,name,title,kind,grouping,position,created,author) VALUES('a','u','b','a','a','image','',0,0,'署名');
      INSERT INTO collections(id,owner,title,cover,created) VALUES('c','u','首期','a',0);
      INSERT INTO collection_items VALUES('c','a',0);
    ").execute(&mut *tx).await.unwrap();
    migrate(&mut tx).await.unwrap();
    migrate(&mut tx).await.unwrap();
    let r=sqlx::query("SELECT a.author,c.title,c.issue,c.creator FROM collections c JOIN collection_items i ON c.id=i.collection JOIN assets a ON a.id=i.asset AND a.id=c.cover").fetch_one(&mut *tx).await.unwrap();
    assert_eq!(r.get::<&str, _>("author"), "署名");
    assert_eq!(r.get::<&str, _>("title"), "首期");
    assert_eq!(r.get::<i64, _>("issue"), 0);
    assert!(r.get::<Option<String>, _>("creator").is_none());
    sqlx::query("PRAGMA user_version=99")
        .execute(&mut *tx)
        .await
        .unwrap();
    assert!(migrate(&mut tx).await.is_err());
}

#[tokio::test]
async fn upgrade_v2_preserves_source_order_and_rolls_back() {
    let pool = SqlitePool::connect("sqlite::memory:").await.unwrap();
    let mut tx = pool.begin().await.unwrap();
    for sql in [
        include_str!("../../migrations/001_initial.sql"),
        include_str!("../../migrations/002_creators.sql"),
    ] {
        sqlx::raw_sql(sql).execute(&mut *tx).await.unwrap();
    }
    sqlx::raw_sql("
 INSERT INTO settings(id,encrypted,hours) VALUES(1,1,48);
 INSERT INTO users(id,username,hash,admin,first_login) VALUES('u','owner','',1,0);
 INSERT INTO imports(id,owner,request,created) VALUES('b','u','r',0);
 INSERT INTO assets(id,owner,batch,name,title,kind,grouping,position,created) VALUES('v','u','b','v','v','video','',0,0);
 INSERT INTO collections(id,owner,title,cover,created) VALUES('c','u','初春','v',0);
 INSERT INTO collection_items VALUES('c','v',17);
 ").execute(&mut *tx).await.unwrap();
    tx.commit().await.unwrap();
    let mut tx = pool.begin().await.unwrap();
    migrate(&mut tx).await.unwrap();
    tx.rollback().await.unwrap();
    assert_eq!(
        sqlx::query_scalar::<_, i64>("PRAGMA user_version")
            .fetch_one(&pool)
            .await
            .unwrap(),
        2
    );
    let mut tx = pool.begin().await.unwrap();
    migrate(&mut tx).await.unwrap();
    let row = sqlx::query("SELECT * FROM settings,collections,collection_items")
        .fetch_one(&mut *tx)
        .await
        .unwrap();
    assert_eq!(row.get::<i64, _>("original_position"), 17);
    assert_eq!(row.get::<i64, _>("hours"), 48);
    assert_eq!(row.get::<i64, _>("backup_retention_days"), 7);
    assert_eq!(row.get::<&str, _>("order_mode"), "global");
    assert_eq!(row.get::<&str, _>("video_position"), "first");
}
