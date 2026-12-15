use crate::http::error::{Result, expired};
use crate::jobs::{covers, work};
use crate::state::{App, now};
use sqlx::Row;

async fn tick(app: &App) -> Result<bool> {
    let gate = app.gate.lock().await;
    let r =
        sqlx::query("SELECT asset FROM jobs WHERE state='pending' ORDER BY updated,rowid LIMIT 1")
            .fetch_optional(&app.db)
            .await?;
    let Some(r) = r else { return Ok(false) };
    let a: String = r.get("asset");

    let grant = app.grants.read().await.get(&a).cloned();
    let Some(g) = grant.filter(|x| x.check().is_ok()) else {
        sqlx::query("UPDATE jobs SET state='waiting' WHERE asset=?")
            .bind(&a)
            .execute(&app.db)
            .await?;
        app.grants.write().await.remove(&a);
        return Ok(true);
    };
    sqlx::query("UPDATE jobs SET state='running',attempt=attempt+1,updated=? WHERE asset=?")
        .bind(now())
        .bind(&a)
        .execute(&app.db)
        .await?;
    drop(gate);
    let action = work::run(app, &a, &g);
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
        sqlx::query("UPDATE jobs SET state=?,error=?,updated=? WHERE asset=? AND state='running'")
            .bind(state)
            .bind(e.1)
            .bind(now())
            .bind(&a)
            .execute(&app.db)
            .await?;
        // A failed job may have the same progress and count as a queued job.
        *app.cover_events
            .lock()
            .unwrap()
            .entry(g.owner.clone())
            .or_default() += 1;
    }
    app.grants.write().await.remove(&a);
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
