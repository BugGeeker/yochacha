use crate::http::error::{Result, expired};
use crate::jobs::{covers, work};
use crate::state::{App, now};
use sqlx::Row;

async fn tick(app: &App) -> Result<bool> {
    let gate = app.gate.lock().await;
    let r=sqlx::query("SELECT j.asset,j.state,j.progress FROM jobs j WHERE j.state='pending' OR (j.state='cleanup' AND j.updated<=?) ORDER BY j.updated + CASE WHEN j.progress=5 THEN 15 ELSE 0 END, j.rowid LIMIT 1").bind(now()-10).fetch_optional(&app.db).await?;
    let Some(r) = r else { return Ok(false) };
    let a: String = r.get("asset");
    let state: &str = r.get("state");
    let grant = app.grants.read().await.get(&a).cloned();
    let Some(g) = grant.filter(|x| x.check().is_ok()) else {
        sqlx::query("UPDATE jobs SET state='waiting' WHERE asset=?")
            .bind(&a)
            .execute(&app.db)
            .await?;
        app.grants.write().await.remove(&a);
        return Ok(true);
    };
    // Give new imports a head start on previews. The bounded priority
    // keeps older encodes moving even while more batches arrive.
    let previews = state == "pending"
        && r.get::<i64, _>("progress") == 0
        && sqlx::query_scalar::<_, bool>(
            "SELECT EXISTS(SELECT 1 FROM jobs WHERE state='pending' AND asset!=?)",
        )
        .bind(&a)
        .fetch_one(&app.db)
        .await?;
    if state == "pending" {
        sqlx::query("UPDATE jobs SET state='running',attempt=attempt+1,updated=? WHERE asset=?")
            .bind(now())
            .bind(&a)
            .execute(&app.db)
            .await?;
    }
    drop(gate);
    let action = async {
        if state == "cleanup" {
            work::cleanup(app, &a, &g).await
        } else {
            work::run(app, &a, &g, previews).await
        }
    };
    let result = tokio::select! {
    _=app.backup.wait_for_pause()=>{
     sqlx::query("UPDATE jobs SET state='pending' WHERE asset=? AND state='running'").bind(&a).execute(&app.db).await?;
     return Ok(true)
    },
    _=g.cancel.cancelled()=>Err(expired()),
    _=tokio::time::sleep_until(g.deadline)=>Err(expired()),
    r=action=>r
    };
    let _gate = app.gate.lock().await;
    if app
        .grants
        .read()
        .await
        .get(&a)
        .is_none_or(|current| current.generation != g.generation)
    {
        return Ok(true);
    }
    if let Err(e) = result {
        let state = if g.check().is_err() {
            "waiting"
        } else {
            "failed"
        };
        sqlx::query("UPDATE jobs SET state=?,error=?,updated=? WHERE asset=? AND state IN ('running','cleanup')").bind(state).bind(e.1).bind(now()).bind(&a).execute(&app.db).await?;
    }
    let current: String = sqlx::query_scalar("SELECT state FROM jobs WHERE asset=?")
        .bind(&a)
        .fetch_one(&app.db)
        .await?;
    if current == "pending" {
        return Ok(true);
    }
    if current != "cleanup" {
        app.grants.write().await.remove(&a);
    } else if state == "cleanup" {
        sqlx::query("UPDATE jobs SET updated=? WHERE asset=?")
            .bind(now())
            .bind(&a)
            .execute(&app.db)
            .await?;
    }
    Ok(true)
}

pub async fn worker(app: App) {
    let mut covers = covers::Worker::default();
    loop {
        if app.db.is_closed() {
            return;
        }
        let _running = app.backup.access.read().await;
        if app.backup.paused() {
            drop(_running);
            tokio::time::sleep(std::time::Duration::from_millis(300)).await;
            continue;
        }
        match tick(&app).await {
            Ok(true) => {
                covers.reset();
                continue;
            }
            Ok(false) => {
                let result = tokio::select! {
                    _=app.backup.wait_for_pause()=>{covers.reset();continue},
                    r=covers.step(&app)=>r
                };
                if matches!(result, Ok(true)) {
                    drop(_running);
                    tokio::time::sleep(std::time::Duration::from_millis(30)).await;
                    continue;
                }
                if result.is_err() {
                    covers.reset();
                    tracing::warn!("封面调度暂缓")
                }
            }
            Err(e) => tracing::error!("后台任务调度异常 {}", e.1),
        }
        drop(_running);
        tokio::time::sleep(std::time::Duration::from_millis(450)).await
    }
}
