use crate::backup::restore::Manifest;
use crate::backup::{Control, archive, invalid};
use crate::collections::credits::CreditInput;
use crate::db::migrations::{SCHEMA, migrate, migrate_to};
use crate::http::error::{Result, bad};
use futures_util::TryStreamExt;
use sqlx::sqlite::{SqliteConnectOptions, SqlitePoolOptions};
use sqlx::{Row, SqlitePool};
use yo_crypto as crypto;
use zeroize::Zeroizing;

pub(super) async fn validate(
    c: &Control,
    m: &Manifest,
    admin: String,
    pass: Zeroizing<String>,
    task: &str,
) -> Result<()> {
    let db = SqlitePoolOptions::new()
        .max_connections(1)
        .connect_with(
            SqliteConnectOptions::new()
                .filename(c.data().join("library.sqlite"))
                .pragma("trusted_schema", "OFF")
                .foreign_keys(true),
        )
        .await?;
    let result = check_database(&db, c, m, admin, pass, task).await;
    db.close().await;
    result
}

async fn check_database(
    db: &SqlitePool,
    c: &Control,
    m: &Manifest,
    admin: String,
    pass: Zeroizing<String>,
    task: &str,
) -> Result<()> {
    check_schema(db, m.schema).await?;
    let stats:(i64,i64,i64)=sqlx::query_as("SELECT (SELECT count(*) FROM users),(SELECT count(*) FROM assets WHERE original_size IS NOT NULL),(SELECT count(*) FROM collections)").fetch_one(db).await?;
    if stats != (m.users, m.assets, m.collections) {
        return Err(invalid());
    }
    let row=sqlx::query("SELECT users.*,settings.encrypted FROM users CROSS JOIN settings WHERE username=? AND admin=1 AND first_login=0").bind(admin).fetch_optional(db).await?.ok_or_else(||bad("请核对备份中的管理员账号"))?;
    tokio::task::spawn_blocking(move || -> Result<()> {
        if !crypto::verify(&pass, row.try_get("hash")?) {
            return Err(bad("备份中的管理员密码不正确"));
        }
        if row.try_get::<bool, _>("encrypted")? {
            let uid = row.try_get::<&str, _>("id")?;
            let key = crypto::derive(&pass, row.try_get("salt")?)?;
            let master =
                crypto::unwrap_key(&key, &format!("password/{uid}"), row.try_get("wrapped")?)?;
            crypto::unwrap_key(
                &master,
                &format!("private/{uid}"),
                row.try_get("private_key")?,
            )?;
        }
        Ok(())
    })
    .await??;
    let entries = archive::inventory(db).await?;
    if entries.len() as u64 != m.files {
        return Err(invalid());
    }
    let media = yo_storage::Store::existing(&c.media()).await?;
    for (i, (name, n)) in entries.iter().enumerate() {
        media
            .check_size(&name.to_string(), false, *n)
            .await
            .map_err(|_| invalid())?;
        if i % 128 == 0 {
            c.progress(task, "checking", i as u64, m.files).await?
        }
    }
    if m.schema < SCHEMA {
        let mut tx = db.begin().await?;
        migrate(&mut tx).await.map_err(|_| invalid())?;
        tx.commit().await?;
        check_schema(db, SCHEMA).await?;
    }
    check_ownership(&mut *db.acquire().await?).await?;
    // A restored library may run on a different NAS with unrelated grants.
    let mut tx = db.begin().await?;
    sqlx::raw_sql("UPDATE users SET fnos_import=0,fnos_epoch=fnos_epoch+1; DELETE FROM login_sessions; DELETE FROM zip_downloads; DELETE FROM organize_receipts; DELETE FROM staging; UPDATE imports SET expires=0 WHERE state='committed'; UPDATE jobs SET state='waiting' WHERE state IN ('pending','running');").execute(&mut *tx).await?;
    let owners = sqlx::query_scalar::<_, String>(
        "SELECT DISTINCT owner FROM fnos_tasks WHERE state NOT IN ('done','cancelled')",
    )
    .fetch_all(&mut *tx)
    .await?;
    for owner in owners {
        // Keep the staging journal for recover_staging on first launch.
        crate::imports::fnos::cleanup(&mut tx, &owner, None).await?;
    }
    tx.commit().await?;
    Ok(())
}

// Foreign keys ensure both records exist. Import and gallery queries also rely
// on their owners matching. Only explicit shares may cross account boundaries.
async fn check_ownership(db: &mut sqlx::SqliteConnection) -> Result<()> {
    // Check the same representation the import will read before activating a restored library.
    // Files in a folder usually share the whole list.
    let mut pending = sqlx::query_scalar::<_, String>(
        "SELECT DISTINCT pending_creators FROM assets WHERE pending_creators IS NOT NULL",
    )
    .fetch(&mut *db);
    while let Some(json) = pending.try_next().await? {
        let credits: Vec<CreditInput> = serde_json::from_str(&json).map_err(|_| invalid())?;
        let mut seen = std::collections::HashSet::new();
        if credits.is_empty()
            || credits.iter().any(|credit| {
                !seen.insert(credit.key())
                    || matches!(credit, CreditInput::Name(n) if crate::gallery::title(n).is_err())
            })
        {
            return Err(invalid());
        }
    }
    drop(pending);
    let inconsistent: bool = sqlx::query_scalar(
        "SELECT EXISTS(
            SELECT 1 FROM users u WHERE NOT EXISTS(SELECT 1 FROM favorite_folders d WHERE d.id=u.id AND d.owner=u.id AND d.name IS NULL)
        ) OR EXISTS(
            SELECT 1 FROM favorites f WHERE NOT EXISTS(SELECT 1 FROM visible_favorites v WHERE v.seq=f.seq)
        ) OR EXISTS(
            SELECT 1 FROM assets a WHERE a.kind='pdf' AND a.visible=1 AND (
                coalesce(a.pdf_pages,0) NOT BETWEEN 1 AND 50000 OR NOT EXISTS(
                  SELECT 1 FROM variants v WHERE v.asset=a.id AND v.purpose='main' AND v.verified=1 AND v.mime='application/pdf'))
        ) OR EXISTS(
            SELECT 1 FROM (
                SELECT category,owner FROM assets UNION ALL
                SELECT pending_album_category,owner FROM assets UNION ALL
                SELECT category,owner FROM collections
            ) x WHERE x.category NOT IN ('comic','photo','book','periodical')
               AND NOT EXISTS(SELECT 1 FROM library_categories c WHERE c.id=x.category AND c.owner=x.owner)
        ) OR EXISTS(
            SELECT 1 FROM assets a JOIN imports i ON i.id=a.batch WHERE i.owner<>a.owner
        ) OR EXISTS(
            SELECT 1 FROM jobs j JOIN assets a ON a.id=j.asset WHERE j.history_owner<>a.owner
        ) OR EXISTS(
            SELECT 1 FROM imports i JOIN fnos_tasks t ON i.fnos_task=t.id WHERE i.owner<>t.owner
        ) OR EXISTS(
            SELECT 1 FROM fnos_tasks t LEFT JOIN fnos_summary s ON s.task=t.id
            WHERE (t.retired<>0 OR s.task IS NOT NULL) AND (
                t.state NOT IN ('done','cancelled') OR s.submitted>t.total
                OR EXISTS(SELECT 1 FROM imports WHERE fnos_task=t.id AND state='open')
                OR EXISTS(SELECT 1 FROM fnos_items WHERE task=t.id AND submitted=0)
            )
        ) OR EXISTS(
            SELECT 1 FROM jobs j CROSS JOIN assets a ON a.id=j.asset
            JOIN imports i ON i.id=a.batch JOIN fnos_tasks t ON t.id=i.fnos_task
            WHERE j.state!='done' AND (t.retired<>0 OR EXISTS(SELECT 1 FROM fnos_summary WHERE task=t.id))
        ) OR EXISTS(
            SELECT 1 FROM fnos_items f JOIN assets a ON a.id=f.asset
            JOIN imports i ON i.id=a.batch WHERE i.fnos_task IS NOT f.task
        ) OR EXISTS(
            SELECT 1 FROM collection_items i JOIN assets a ON a.id=i.asset
            JOIN collections c ON c.id=i.collection WHERE c.owner<>a.owner
               OR i.media_class<>CASE WHEN a.visible=1 THEN a.kind='video' ELSE -1 END
        ) OR EXISTS(
            SELECT 1 FROM collections c JOIN assets a ON a.id=c.cover WHERE c.owner<>a.owner
        ) OR EXISTS(
            SELECT 1 FROM collections c JOIN collection_creators cc ON cc.collection=c.id
            JOIN creators p ON p.id=cc.creator WHERE c.owner<>p.owner
        ) OR EXISTS(
            SELECT 1 FROM collection_creators GROUP BY collection HAVING max(position)<>count(*)-1
        ) OR EXISTS(
            SELECT 1 FROM collections c JOIN studios s ON s.id=c.studio WHERE c.owner<>s.owner
        ) OR EXISTS(
            SELECT 1 FROM assets a JOIN studios s ON s.id=a.pending_studio_id WHERE a.owner<>s.owner
        ) OR EXISTS(
            SELECT 1 FROM assets a WHERE a.pending_creators IS NOT NULL AND (
                a.visible<>0 OR a.pending_creator<>'' OR substr(a.grouping,1,4)<>'new:' OR
                EXISTS (SELECT 1 FROM json_tree(a.pending_creators) j
                    WHERE j.key='id' AND NOT EXISTS(
                        SELECT 1 FROM creators p WHERE p.id=j.value AND p.owner=a.owner)))
        ) OR EXISTS(
            SELECT 1 FROM directory_images i LEFT JOIN creators p ON p.id=i.creator LEFT JOIN studios s ON s.id=i.studio
            WHERE (p.id IS NULL) = (s.id IS NULL)
              OR length(i.image) NOT BETWEEN 1 AND CASE i.slot WHEN 'avatar' THEN 49216 ELSE 262208 END
              OR (i.slot='background' AND coalesce(length(i.preview),0) NOT BETWEEN 1 AND 49216)
        )",
    )
    .fetch_one(db)
    .await?;
    if inconsistent {
        return Err(invalid());
    }
    Ok(())
}

#[tokio::test]
async fn restore_allows_shares_but_rejects_cross_account_ownership() {
    let pool = SqlitePoolOptions::new()
        .max_connections(1)
        .connect("sqlite::memory:")
        .await
        .unwrap();
    let mut tx = pool.begin().await.unwrap();
    migrate(&mut tx).await.unwrap();
    sqlx::raw_sql(
        "INSERT INTO users(id,username,hash,admin,first_login) VALUES('a','a','',1,0),('b','b','',0,0);
         INSERT INTO imports(id,owner,request,created) VALUES('batch','a','r',0);
         INSERT INTO assets(id,owner,batch,name,title,kind,grouping,position,created)
            VALUES('pic','a','batch','x','x','image','',0,0);
         INSERT INTO studios(id,owner,name) VALUES('label','a','x'),('other','b','y');
         INSERT INTO creators(id,owner,name) VALUES('author','b','x'),('local','a','y');
         UPDATE assets SET grouping='new:test',pending_creators='[{\"id\":\"local\"},\"Other\"]';
         INSERT INTO collections(id,owner,title,created) VALUES('album','b','x',0);
         INSERT INTO shares(id,collection,recipient) VALUES('grant','album','a');",
    )
    .execute(&mut *tx)
    .await
    .unwrap();
    tx.commit().await.unwrap();
    check_ownership(&mut pool.acquire().await.unwrap())
        .await
        .unwrap();
    for statement in [
        "DELETE FROM favorite_folders WHERE id='a'",
        "INSERT INTO favorites(folder,collection) VALUES('a','album')",
        "INSERT INTO favorites(folder,collection,grant_id) VALUES('b','album','grant')",
        "INSERT INTO favorites(folder,asset,grant_id) VALUES('a','pic','grant')",
        "INSERT INTO collection_creators VALUES('album',1,'author')",
        "UPDATE collections SET studio='label'",
        "UPDATE assets SET pending_studio_id='other'",
        r#"UPDATE assets SET pending_creators='[{"id":"author"}]'"#,
        "UPDATE assets SET pending_creators='[null]'",
        "UPDATE assets SET pending_creators='not json'",
        r#"UPDATE assets SET pending_creators='["a","A"]'"#,
        r#"UPDATE assets SET pending_creators='[" "]'"#,
        "UPDATE assets SET pending_creator='legacy'",
        "INSERT INTO fnos_tasks(id,owner,request,created,expires,state,total,retired) VALUES('t','a','r',0,0,'done',1,1);
         UPDATE imports SET fnos_task='t' WHERE id='batch'",
        "INSERT INTO fnos_tasks(id,owner,request,created,expires,state,total) VALUES('t','a','r',0,0,'cancelled',1);
         UPDATE imports SET fnos_task='t',state='committed' WHERE id='batch';
         INSERT INTO jobs(asset,state,updated) VALUES('pic','failed',0);
         INSERT INTO fnos_summary(task,submitted,offsets) VALUES('t',1,'{}')",
        "UPDATE imports SET owner='b'",
        "INSERT INTO collection_items(collection,asset,position) VALUES('album','pic',0)",
        "UPDATE collections SET cover='pic'",
        "UPDATE creators SET owner='a'; INSERT INTO collection_creators VALUES('album',0,'author')",
    ] {
        let mut tx = pool.begin().await.unwrap();
        sqlx::raw_sql(statement).execute(&mut *tx).await.unwrap();
        let err = check_ownership(&mut tx).await.unwrap_err();
        assert_eq!(err.0, invalid().0, "{statement}");
        tx.rollback().await.unwrap();
    }
}

async fn check_schema(db: &SqlitePool, version: i64) -> Result<()> {
    // v13 and v14 have identical tables but require different storage readers.
    if sqlx::query_scalar::<_, i64>("PRAGMA user_version")
        .fetch_one(db)
        .await?
        != version
    {
        return Err(invalid());
    }
    // 归档中只接受本应用生成的表与索引，不执行外来迁移、触发器或视图。
    let reference = SqlitePoolOptions::new()
        .max_connections(1)
        .connect("sqlite::memory:")
        .await?;
    let mut tx = reference.begin().await?;
    migrate_to(&mut tx, version).await.map_err(|_| invalid())?;
    tx.commit().await?;
    let schema = "SELECT type,name,sql FROM sqlite_schema WHERE sql IS NOT NULL ORDER BY type,name";
    let expected = sqlx::query_as::<_, (String, String, String)>(schema)
        .fetch_all(&reference)
        .await?;
    if sqlx::query_as::<_, (String, String, String)>(schema)
        .fetch_all(db)
        .await?
        != expected
    {
        return Err(bad("备份数据库结构不匹配"));
    }
    if sqlx::query_scalar::<_, String>("PRAGMA integrity_check")
        .fetch_one(db)
        .await?
        != "ok"
        || sqlx::query("PRAGMA foreign_key_check")
            .fetch_optional(db)
            .await?
            .is_some()
    {
        return Err(invalid());
    }
    Ok(())
}

#[tokio::test]
async fn archive_must_match_declared_schema() {
    let pool = SqlitePoolOptions::new()
        .max_connections(1)
        .connect("sqlite::memory:")
        .await
        .unwrap();
    let mut tx = pool.begin().await.unwrap();
    migrate_to(&mut tx, 4).await.unwrap();
    tx.commit().await.unwrap();
    check_schema(&pool, 4).await.unwrap();
    assert!(check_schema(&pool, 5).await.is_err());
    sqlx::query("CREATE VIEW unexpected AS SELECT * FROM users")
        .execute(&pool)
        .await
        .unwrap();
    assert!(check_schema(&pool, 4).await.is_err());
}

#[tokio::test]
async fn historical_schemas_upgrade_to_a_fresh_library_layout() {
    for version in 1..SCHEMA {
        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();
        let mut tx = pool.begin().await.unwrap();
        migrate_to(&mut tx, version).await.unwrap();
        sqlx::raw_sql(
            "
            INSERT INTO users(id,username,hash,admin,first_login) VALUES('u','owner','hash',1,0);
            INSERT INTO imports(id,owner,request,created) VALUES('b','u','request',0);
            INSERT INTO assets(id,owner,batch,name,title,kind,grouping,position,created)
            VALUES('a','u','b','a.png','a','image','legacy album',0,0);
        ",
        )
        .execute(&mut *tx)
        .await
        .unwrap();
        tx.commit().await.unwrap();
        check_schema(&pool, version).await.unwrap();
        for _ in 0..2 {
            let mut tx = pool.begin().await.unwrap();
            migrate(&mut tx).await.unwrap();
            tx.commit().await.unwrap();
            check_schema(&pool, SCHEMA).await.unwrap();
            let tone = sqlx::query_scalar::<_, String>("SELECT skin_tone FROM users WHERE id='u'")
                .fetch_one(&pool)
                .await
                .unwrap();
            assert_eq!(tone, "off", "v{version}");
            let group = sqlx::query_scalar::<_, String>(
                "SELECT a.grouping FROM assets a JOIN imports i ON i.id=a.batch
                 JOIN users u ON i.owner=u.id WHERE u.username='owner' AND i.state='open'",
            )
            .fetch_one(&pool)
            .await
            .unwrap();
            assert_eq!(group, "legacy album", "v{version}");
            assert!(
                sqlx::query("PRAGMA foreign_key_check")
                    .fetch_all(&pool)
                    .await
                    .unwrap()
                    .is_empty()
            );
        }
        assert!(check_schema(&pool, version).await.is_err());
    }
}
