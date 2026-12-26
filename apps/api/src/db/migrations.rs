#[cfg(test)]
use sqlx::{Row, SqlitePool};

pub(crate) const SCHEMA: i64 = 30;
pub(crate) async fn migrate(
    tx: &mut sqlx::SqliteConnection,
) -> std::result::Result<(), Box<dyn std::error::Error + Send + Sync>> {
    migrate_to(tx, SCHEMA).await
}

pub(crate) async fn migrate_to(
    tx: &mut sqlx::SqliteConnection,
    target: i64,
) -> std::result::Result<(), Box<dyn std::error::Error + Send + Sync>> {
    let version = sqlx::query_scalar::<_, i64>("PRAGMA user_version")
        .fetch_one(&mut *tx)
        .await?;
    let migrations = [
        include_str!("../../migrations/001_initial.sql"),
        include_str!("../../migrations/002_creators.sql"),
        include_str!("../../migrations/003_collection_order.sql"),
        include_str!("../../migrations/004_backup_settings.sql"),
        include_str!("../../migrations/005_smart_covers.sql"),
        include_str!("../../migrations/006_locales.sql"),
        include_str!("../../migrations/007_single_file.sql"),
        include_str!("../../migrations/008_task_indexes.sql"),
        include_str!("../../migrations/009_processing.sql"),
        include_str!("../../migrations/010_downloads.sql"),
        include_str!("../../migrations/011_skin_tone.sql"),
        include_str!("../../migrations/012_gallery_indexes.sql"),
        include_str!("../../migrations/013_collection_pages.sql"),
        include_str!("../../migrations/014_object_layout.sql"),
        include_str!("../../migrations/015_studios.sql"),
        include_str!("../../migrations/016_directory_images.sql"),
        include_str!("../../migrations/017_collection_creators.sql"),
        include_str!("../../migrations/018_fnos_imports.sql"),
        include_str!("../../migrations/019_sessions.sql"),
        include_str!("../../migrations/020_pdf_library.sql"),
        include_str!("../../migrations/021_privacy_action.sql"),
        include_str!("../../migrations/022_collection_organize.sql"),
        include_str!("../../migrations/023_clean_import_titles.sql"),
        include_str!("../../migrations/024_import_titles.sql"),
        include_str!("../../migrations/025_asset_paths.sql"),
        include_str!("../../migrations/026_job_outcome.sql"),
        include_str!("../../migrations/027_auto_hide_gallery.sql"),
        include_str!("../../migrations/028_fnos_ready.sql"),
        include_str!("../../migrations/029_favorites.sql"),
        include_str!("../../migrations/030_history.sql"),
    ];
    if !(0..=SCHEMA).contains(&target) || !(0..=target).contains(&version) {
        return Err("数据库版本较新".into());
    }
    for &sql in &migrations[version as usize..target as usize] {
        sqlx::raw_sql(sql).execute(&mut *tx).await?;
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
    let r=sqlx::query("SELECT a.author,c.title,c.issue,(SELECT creator FROM collection_creators WHERE collection=c.id) creator FROM collections c JOIN collection_items i ON c.id=i.collection JOIN assets a ON a.id=i.asset AND a.id=c.cover").fetch_one(&mut *tx).await.unwrap();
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
    assert_eq!(row.get::<&str, _>("performance"), "auto");
    assert_eq!(row.get::<i64, _>("workers"), 2);
    assert_eq!(row.get::<i64, _>("backup_retention_days"), 7);
    assert_eq!(row.get::<&str, _>("order_mode"), "global");
    assert_eq!(row.get::<&str, _>("video_position"), "first");
    assert_eq!(row.get::<&str, _>("privacy_action"), "hide");
    assert!(row.get::<bool, _>("clean_import_titles"));
    assert!(row.get::<bool, _>("auto_hide_gallery"));
}

#[tokio::test]
async fn single_file_precedence_and_pending_sources() {
    let pool = SqlitePool::connect("sqlite::memory:").await.unwrap();
    let mut tx = pool.begin().await.unwrap();
    migrate_to(&mut tx, 6).await.unwrap();
    sqlx::raw_sql(
        "
 INSERT INTO users(id,username,hash,admin,first_login) VALUES('u','owner','',1,0);
 INSERT INTO imports(id,owner,request,created) VALUES('b','u','r',0);
 INSERT INTO assets(id,owner,batch,name,title,kind,grouping,position,created,visible)
 SELECT value,'u','b',value,value,case when key<2 then 'image' else 'video' end,'',key,0,key!=5
 FROM json_each('[\"i1\",\"i2\",\"v1\",\"v2\",\"v3\",\"open\",\"paused\"]');
 INSERT INTO jobs(asset,state,updated) SELECT id,'done',0 FROM assets WHERE visible=1;
 INSERT INTO variants(id,asset,purpose,mime,size,verified) VALUES
 ('a','i1','original','image/jpeg',100,0),('b','i1','display','image/webp',30,1),
 ('c','i2','display','image/webp',25,1),('d','i2','reading','image/webp',30,1),
 ('e','v1','original','video/mp4',80,0),('f','v1','h264','video/mp4',30,1),
 ('g','v2','h264','video/mp4',90,1),('h','v2','av1','video/mp4',70,1),
 ('i','v3','h264','video/mp4',30,0),('j','v3','av1','video/mp4',20,1),
 ('k','open','original','video/mp4',90,0),('l','paused','original','video/mp4',100,0);
 UPDATE jobs SET state='waiting' WHERE asset='paused';
 INSERT INTO cleanup_tasks VALUES('a','i1','b',0);
 ",
    )
    .execute(&mut *tx)
    .await
    .unwrap();
    migrate(&mut tx).await.unwrap();
    let selected = sqlx::query_scalar::<_, String>(
        "SELECT id FROM variants WHERE purpose='main' ORDER BY asset",
    )
    .fetch_all(&mut *tx)
    .await
    .unwrap();
    assert_eq!(selected, ["a", "c", "e", "g", "j"]);
    let source = sqlx::query_scalar::<_, String>(
        "SELECT id FROM variants WHERE purpose='source' ORDER BY id",
    )
    .fetch_all(&mut *tx)
    .await
    .unwrap();
    assert_eq!(source, ["k", "l"]);
    assert_eq!(
        sqlx::query_as::<_, (String, i64)>(
            "SELECT state,visible FROM jobs JOIN assets a ON a.id=jobs.asset WHERE asset='paused'"
        )
        .fetch_one(&mut *tx)
        .await
        .unwrap(),
        ("waiting".into(), 0)
    );
    assert_eq!(
        sqlx::query_scalar::<_, i64>("SELECT count(*) FROM variants")
            .fetch_one(&mut *tx)
            .await
            .unwrap(),
        12
    );
}

#[tokio::test]
async fn native_startup_migrates_v8_once_and_rolls_back_on_failure() {
    use crate::{backup::Control, bootstrap::open_library};
    use sqlx::sqlite::SqliteConnectOptions;
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path().to_path_buf();
    let control = Control::init(root.clone(), root.join("objects"), Default::default())
        .await
        .unwrap();
    let pool = SqlitePool::connect_with(
        SqliteConnectOptions::new()
            .filename(root.join("library.sqlite"))
            .create_if_missing(true),
    )
    .await
    .unwrap();
    let mut tx = pool.begin().await.unwrap();
    migrate_to(&mut tx, 8).await.unwrap();
    sqlx::raw_sql(
        "
        INSERT INTO settings(id,encrypted) VALUES(1,0);
        INSERT INTO users(id,username,hash,admin,first_login) VALUES('u','owner','',1,0);
        INSERT INTO collections(id,owner,title,created) VALUES('c','u','before upgrade',42);
        CREATE INDEX tags_by_name ON tags(name);
    ",
    )
    .execute(&mut *tx)
    .await
    .unwrap();
    tx.commit().await.unwrap();

    // A conflicting index simulates a failure after v9 through v11 have run.
    assert!(open_library(control.clone(), false).await.is_err());
    assert_eq!(
        sqlx::query_scalar::<_, i64>("PRAGMA user_version")
            .fetch_one(&pool)
            .await
            .unwrap(),
        8
    );
    assert_eq!(
        sqlx::query_scalar::<_, i64>(
            "SELECT count(*) FROM sqlite_schema WHERE name IN ('zip_downloads','collection_manual')"
        )
        .fetch_one(&pool)
        .await
        .unwrap(),
        0
    );
    sqlx::query("DROP INDEX tags_by_name")
        .execute(&pool)
        .await
        .unwrap();
    pool.close().await;
    for _ in 0..2 {
        let app = open_library(control.clone(), false).await.unwrap();
        assert_eq!(
            sqlx::query_scalar::<_, i64>("PRAGMA user_version")
                .fetch_one(&app.db)
                .await
                .unwrap(),
            SCHEMA
        );
        assert_eq!(
            sqlx::query_scalar::<_, String>(
                "SELECT title FROM collections INDEXED BY owner_collections WHERE owner='u'"
            )
            .fetch_one(&app.db)
            .await
            .unwrap(),
            "before upgrade"
        );
        app.db.close().await;
    }
}

#[tokio::test]
async fn collection_pages_upgrade_classifies_members_and_seeks_fallback_cover() {
    let db = SqlitePool::connect("sqlite::memory:").await.unwrap();
    let mut tx = db.begin().await.unwrap();
    migrate_to(&mut tx, 12).await.unwrap();
    sqlx::raw_sql("
        INSERT INTO users(id,username,hash,admin,first_login) VALUES('u','owner','',1,0);
        INSERT INTO imports(id,owner,request,created) VALUES('b','u','r',0);
        INSERT INTO collections(id,owner,title,created) VALUES('c','u','album',1);
        INSERT INTO assets(id,owner,batch,name,title,kind,grouping,position,created,visible)
        SELECT value,'u','b',value,value,CASE WHEN key=2 THEN 'video' ELSE 'image' END,'',key,1,key>0
        FROM json_each('[\"pending\",\"picture\",\"clip\"]');
        INSERT INTO collection_items(collection,asset,position,original_position)
          SELECT 'c',id,position,position FROM assets;
        INSERT INTO variants(id,asset,purpose,mime,size,verified)
          VALUES('v','clip','thumb','image/webp',100,1);
    ").execute(&mut *tx).await.unwrap();
    migrate(&mut tx).await.unwrap();
    let classes = "SELECT media_class FROM collection_items ORDER BY original_position";
    assert_eq!(
        sqlx::query_scalar::<_, i64>(classes)
            .fetch_all(&mut *tx)
            .await
            .unwrap(),
        [-1, 0, 1]
    );
    let cover = "SELECT effective FROM collection_cards WHERE id='c'";
    assert_eq!(
        sqlx::query_scalar::<_, String>(cover)
            .fetch_one(&mut *tx)
            .await
            .unwrap(),
        "clip"
    );
    sqlx::raw_sql(
        "UPDATE assets SET visible=1 WHERE id='pending';
                   UPDATE assets SET visible=0 WHERE id='clip';",
    )
    .execute(&mut *tx)
    .await
    .unwrap();
    assert_eq!(
        sqlx::query_scalar::<_, i64>(classes)
            .fetch_all(&mut *tx)
            .await
            .unwrap(),
        [0, 0, -1]
    );
    assert_eq!(
        sqlx::query_scalar::<_, String>(cover)
            .fetch_one(&mut *tx)
            .await
            .unwrap(),
        "pending"
    );
    let plan =
        sqlx::query("EXPLAIN QUERY PLAN SELECT effective FROM collection_cards WHERE id='c'")
            .fetch_all(&mut *tx)
            .await
            .unwrap();
    assert!(
        plan.iter()
            .all(|r| !r.get::<&str, _>("detail").contains("TEMP B-TREE"))
    );
}

#[tokio::test]
async fn upgrade_v14_keeps_unassigned_collections_and_pending_imports() {
    let pool = SqlitePool::connect("sqlite::memory:").await.unwrap();
    let mut tx = pool.begin().await.unwrap();
    migrate_to(&mut tx, 14).await.unwrap();
    sqlx::raw_sql(
        "INSERT INTO users(id,username,hash,admin,first_login) VALUES('u','owner','',1,0);
         INSERT INTO creators(id,owner,name) VALUES('p','u','林岚');
         INSERT INTO collections(id,owner,title,creator,issue,created) VALUES('c','u','海岸','p',12,0);
         INSERT INTO imports(id,owner,request,created) VALUES('b','u','r',0);
         INSERT INTO assets(id,owner,batch,name,title,kind,grouping,position,created,pending_creator)
         VALUES('a','u','b','1.png','1.png','image','new:花园',0,0,'林岚');",
    )
    .execute(&mut *tx)
    .await
    .unwrap();
    migrate(&mut tx).await.unwrap();
    let preserved: bool = sqlx::query_scalar(
        "SELECT NOT EXISTS(SELECT 1 FROM studios)
         AND EXISTS(SELECT 1 FROM collections c JOIN collection_creators cc ON c.id=cc.collection WHERE id='c' AND cc.creator='p' AND cc.position=0 AND issue=12 AND studio IS NULL)
         AND EXISTS(SELECT 1 FROM assets WHERE id='a' AND grouping='new:花园' AND pending_creator='林岚'
             AND pending_studio IS NULL AND pending_studio_id IS NULL AND pending_issue=0)",
    )
    .fetch_one(&mut *tx)
    .await
    .unwrap();
    assert!(preserved);
}

#[tokio::test]
async fn upgrade_v15_keeps_existing_credits_without_creating_pictures() {
    let pool = SqlitePool::connect("sqlite::memory:").await.unwrap();
    let mut tx = pool.begin().await.unwrap();
    migrate_to(&mut tx, 15).await.unwrap();
    sqlx::raw_sql("INSERT INTO users(id,username,hash,admin,first_login) VALUES('u','owner','',1,0);
        INSERT INTO studios VALUES('s','u','Label');
        INSERT INTO creators VALUES('p','u','Author');
        INSERT INTO collections(id,owner,title,studio,creator,issue,created) VALUES('c','u','Album','s','p',12,0);")
        .execute(&mut *tx).await.unwrap();
    migrate(&mut tx).await.unwrap();
    let valid:bool=sqlx::query_scalar("SELECT NOT EXISTS(SELECT 1 FROM directory_images)
        AND EXISTS(SELECT 1 FROM collections c JOIN collection_creators cc ON cc.collection=c.id AND cc.position=0 JOIN creators p ON cc.creator=p.id JOIN studios s ON c.studio=s.id
        WHERE c.id='c' AND c.issue=12 AND p.revision=0 AND s.revision=0)")
        .fetch_one(&mut *tx).await.unwrap();
    assert!(valid);
}

#[tokio::test]
async fn upgrade_v16_links_original_profile_once_and_leaves_uncredited_albums_empty() {
    let pool = SqlitePool::connect("sqlite::memory:").await.unwrap();
    let mut tx = pool.begin().await.unwrap();
    migrate_to(&mut tx, 16).await.unwrap();
    sqlx::raw_sql(
        "INSERT INTO users(id,username,hash,admin,first_login) VALUES('u','owner','',1,0);
         INSERT INTO creators(id,owner,name,revision) VALUES('p','u','Author',3);
         INSERT INTO directory_images(id,creator,slot,x,y,zoom,image) VALUES('a','p','avatar',40,55,125,x'01');
         INSERT INTO collections(id,owner,title,creator,created) VALUES
           ('c','u','First','p',0),('d','u','Second','p',0),('e','u','Third',NULL,0);",
    )
    .execute(&mut *tx)
    .await
    .unwrap();
    migrate(&mut tx).await.unwrap();
    migrate(&mut tx).await.unwrap();
    let ids = sqlx::query_scalar::<_, String>(
        "SELECT cc.collection FROM collection_creators cc
         JOIN creators p ON p.id=cc.creator JOIN directory_images a ON a.creator=p.id
         WHERE cc.position=0 AND p.id='p' AND p.revision=3 AND a.id='a' AND a.zoom=125
         ORDER BY cc.collection",
    )
    .fetch_all(&mut *tx)
    .await
    .unwrap();
    assert_eq!(ids, ["c", "d"]);
    assert_eq!(
        sqlx::query_scalar::<_, i64>("SELECT count(*) FROM collection_creators")
            .fetch_one(&mut *tx)
            .await
            .unwrap(),
        2
    );
}

#[tokio::test]
async fn upgrade_v23_preserves_filename_fallback() {
    let pool = SqlitePool::connect("sqlite::memory:").await.unwrap();
    let mut tx = pool.begin().await.unwrap();
    migrate_to(&mut tx, 23).await.unwrap();
    sqlx::raw_sql(
        "INSERT INTO users(id,username,hash,admin,first_login) VALUES('u','owner','',1,0);
         INSERT INTO imports(id,owner,request,created) VALUES('b','u','r',0);
         INSERT INTO assets(id,owner,batch,name,title,kind,grouping,position,created)
         VALUES('a','u','b','01.jpg','海岸','image','',0,0);",
    )
    .execute(&mut *tx)
    .await
    .unwrap();
    migrate(&mut tx).await.unwrap();
    let row = sqlx::query_as::<_, (String, String, String)>(
        "SELECT coalesce(i.title,a.name),coalesce(a.path,a.name),a.title
         FROM imports i JOIN assets a ON a.batch=i.id WHERE a.id='a'",
    )
    .fetch_one(&mut *tx)
    .await
    .unwrap();
    assert_eq!(row, ("01.jpg".into(), "01.jpg".into(), "海岸".into()));
}

#[tokio::test]
async fn upgrade_v28_creates_one_private_likes_folder_per_account() {
    let pool = SqlitePool::connect("sqlite::memory:").await.unwrap();
    let mut tx = pool.begin().await.unwrap();
    migrate_to(&mut tx, 28).await.unwrap();
    sqlx::raw_sql(
        "INSERT INTO users(id,username,hash,admin,first_login) VALUES('a','a','',1,0),('b','b','',0,0);
         INSERT INTO collections(id,owner,title,created) VALUES('c','a','album',0);
         INSERT INTO tags VALUES('a','c','collection','my tag');
         INSERT INTO shares VALUES('g','c','b');"
    ).execute(&mut *tx).await.unwrap();
    migrate(&mut tx).await.unwrap();
    migrate(&mut tx).await.unwrap();
    sqlx::raw_sql("INSERT INTO users(id,username,hash,admin,first_login) VALUES('d','d','',0,0);")
        .execute(&mut *tx)
        .await
        .unwrap();
    let owners = sqlx::query_scalar::<_, String>(
        "SELECT owner FROM favorite_folders WHERE id=owner AND name IS NULL ORDER BY owner",
    )
    .fetch_all(&mut *tx)
    .await
    .unwrap();
    assert_eq!(owners, ["a", "b", "d"]);
    sqlx::raw_sql(
        "INSERT INTO favorites(folder,collection,grant_id) VALUES('b','c','g');
         DELETE FROM users WHERE id='d';
         DELETE FROM shares WHERE id='g';",
    )
    .execute(&mut *tx)
    .await
    .unwrap();
    let preserved: bool = sqlx::query_scalar(
        "SELECT NOT EXISTS(SELECT 1 FROM favorites)
         AND NOT EXISTS(SELECT 1 FROM favorite_folders WHERE owner='d')
         AND EXISTS(SELECT 1 FROM collections c JOIN tags t ON t.target=c.id
                    WHERE c.title='album' AND t.name='my tag')",
    )
    .fetch_one(&mut *tx)
    .await
    .unwrap();
    assert!(preserved);
}
