use super::Worker;
use crate::{auth, backup, bootstrap::open_library};
use axum::{body::Body, http::Request};
use std::sync::{
    Arc,
    atomic::{AtomicUsize, Ordering},
};
use tower::ServiceExt;

#[tokio::test]
async fn idle_poll_is_bounded_and_only_processes_ready_owners() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path().to_owned();
    let backup = backup::Control::init(root.clone(), root.join("objects"), Default::default())
        .await
        .unwrap();
    let app = open_library(backup, false).await.unwrap();
    sqlx::raw_sql(
        "
        INSERT INTO settings(id,encrypted) VALUES(1,0);
        INSERT INTO users(id,username,hash,admin,first_login)
            VALUES('u','owner','',1,0),('v','other','',0,0);
        INSERT INTO imports(id,owner,request,created) VALUES('b','u','r',1);
        WITH RECURSIVE seq(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM seq WHERE i<4096)
        INSERT INTO assets(id,owner,batch,name,title,kind,grouping,position,created,visible)
            SELECT 'a'||i,'u','b','file','sample','image','',i,1,1 FROM seq;
        INSERT INTO collections(id,owner,title,created)
            SELECT 'c'||position,'u','album',1 FROM assets;
        INSERT INTO collections(id,owner,title,created) VALUES('other','v','private',1);
    ",
    )
    .execute(&app.db)
    .await
    .unwrap();
    sqlx::query("UPDATE users SET hash=? WHERE id='u'")
        .bind(yo_crypto::password_hash("test").unwrap())
        .execute(&app.db)
        .await
        .unwrap();
    let proof = app.login_pow.test_proof();
    let response = auth::routes()
        .split_for_parts()
        .0
        .with_state(app.clone())
        .oneshot(
            Request::post("/sessions")
                .header("content-type", "application/json")
                .body(Body::from(
                    serde_json::json!({"username":"owner","password":"test","proof":proof})
                        .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert!(response.status().is_success());

    // Count SQLite VM instructions on all pool connections, independent of machine speed.
    let ops = Arc::new(AtomicUsize::new(0));
    let mut conns = vec![];
    for _ in 0..app.db.options().get_max_connections() {
        let mut conn = app.db.acquire().await.unwrap();
        let count = ops.clone();
        conn.lock_handle()
            .await
            .unwrap()
            .set_progress_handler(1, move || {
                count.fetch_add(1, Ordering::Relaxed);
                true
            });
        conns.push(conn);
    }
    drop(conns);
    let mut worker = Worker::default();
    assert!(!worker.step(&app).await.unwrap());
    let empty = ops.swap(0, Ordering::Relaxed);
    assert!((1..2000).contains(&empty), "empty queues took {empty} ops");
    // A sparse queue still runs the per-owner queries, even if no job is eligible.
    sqlx::query("INSERT INTO cover_queue(collection) VALUES('other')")
        .execute(&app.db)
        .await
        .unwrap();
    ops.store(0, Ordering::Relaxed);
    assert!(!worker.step(&app).await.unwrap());
    let single = ops.swap(0, Ordering::Relaxed);
    assert!(
        (1..2000).contains(&single),
        "sparse queue took {single} ops"
    );
    {
        let mut sessions = app.sessions.write().await;
        let user = sessions.values().next().unwrap().clone();
        for n in 0..10 {
            sessions.insert(format!("session-{n}"), user.clone());
        }
        let mut other = user.clone();
        other.id = "v".into();
        other.step = auth::Step::ChangePassword;
        sessions.insert("pending".into(), other);
    }
    assert!(!worker.step(&app).await.unwrap());
    let many = ops.load(Ordering::Relaxed);
    assert!(
        many <= single * 2,
        "duplicate sessions took {many} vs {single} ops"
    );

    sqlx::raw_sql(
        "INSERT INTO cover_queue(collection,failed)
        VALUES('c1',1),('c2',0),('c3',0)",
    )
    .execute(&app.db)
    .await
    .unwrap();
    assert!(worker.step(&app).await.unwrap());
    let remaining =
        sqlx::query_scalar::<_, String>("SELECT collection FROM cover_queue ORDER BY rowid")
            .fetch_all(&app.db)
            .await
            .unwrap();
    assert_eq!(remaining, ["other", "c1", "c3"]);
    // A small account must not walk another owner's backlog on every tick.
    sqlx::raw_sql(
        "DELETE FROM cover_queue;
         INSERT INTO cover_queue(collection) SELECT id FROM collections WHERE owner='u';
         INSERT INTO legacy_media(asset) SELECT id FROM assets;
         INSERT INTO preview_repairs(asset) SELECT id FROM assets;",
    )
    .execute(&app.db)
    .await
    .unwrap();
    {
        let mut sessions = app.sessions.write().await;
        sessions.retain(|_, u| u.id == "v");
        sessions.get_mut("pending").unwrap().step = auth::Step::Ready;
    }
    ops.store(0, Ordering::Relaxed);
    assert!(!worker.step(&app).await.unwrap());
    let backlog = ops.load(Ordering::Relaxed);
    assert!(backlog < 5000, "foreign backlog took {backlog} ops");

    sqlx::query("INSERT INTO cover_queue(collection) VALUES('other')")
        .execute(&app.db)
        .await
        .unwrap();
    let sessions = app.sessions.read().await;
    for user in sessions.values() {
        user.cancel.cancel();
    }
    drop(sessions);
    assert!(!worker.step(&app).await.unwrap());
}
