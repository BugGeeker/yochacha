use crate::http::error::{Result, expired};
use crate::jobs::{Grant, covers, work};
use crate::state::{App, now};
use std::collections::HashMap;
use std::time::Duration;
use tokio::task::{Id, JoinSet};

#[derive(Default)]
struct Pool {
    active: HashMap<Id, (String, bool)>,
    tasks: JoinSet<Result<()>>,
}

fn allowance(cap: usize, jobs: usize, videos: usize) -> (bool, bool) {
    let used = jobs + videos;
    let images = used < cap;
    let max_videos = if cap >= 6 { 2 } else { 1 };
    let video = videos < max_videos && (jobs == 0 || used + 2 <= cap);
    (images, video)
}

impl Pool {
    async fn start(&mut self, app: &App, cap: usize) -> Result<bool> {
        let videos = self.active.values().filter(|v| v.1).count();
        let (image, video) = allowance(cap, self.active.len(), videos);
        if !image || app.backup.paused() {
            return Ok(false);
        }
        let Ok(access) = app.backup.access.clone().try_read_owned() else {
            return Ok(false);
        };
        let _gate = app.gate.lock().await;
        #[cfg(windows)]
        if crate::bootstrap::desktop::stopping() {
            return Ok(false);
        }
        // Only skip queued videos when another one is already running. Otherwise
        // leave the last slot free long enough for the oldest video to start.
        let row = sqlx::query_as::<_, (String, bool)>(
            "SELECT j.asset,a.kind='video' FROM jobs j
        CROSS JOIN assets a ON a.id=j.asset WHERE j.state='pending' AND (? OR a.kind IN ('image','pdf'))
        ORDER BY j.updated,j.rowid LIMIT 1",
        )
        .bind(video || videos == 0)
        .fetch_optional(&app.db)
        .await?;
        let Some((a, is_video)) = row else {
            return Ok(false);
        };
        if (is_video && !video) || self.active.values().any(|v| v.0 == a) {
            return Ok(false);
        }
        let Some(slot) = app.resources.try_slot(cap, is_video) else {
            return Ok(false);
        };
        let grant = app.grants.read().await.get(&a).cloned();
        let Some(g) = grant.filter(|x| x.check().is_ok()) else {
            let mut tx = app.transaction().await?;
            sqlx::query("UPDATE jobs SET state='waiting' WHERE asset=? AND state='pending'")
                .bind(&a)
                .execute(&mut *tx)
                .await?;
            tx.commit().await?;
            app.grants.write().await.remove(&a);
            return Ok(true);
        };
        let mut tx = app.transaction().await?;
        sqlx::query(
            "UPDATE jobs SET state='running',attempt=attempt+1,updated=?
             WHERE asset=? AND state='pending' RETURNING asset",
        )
        .bind(now())
        .bind(&a)
        .fetch_one(&mut *tx)
        .await?;
        tx.commit().await?;
        super::events::changed(app, &g.owner);
        let task = app.clone();
        let asset = a.clone();
        let id = self
            .tasks
            .spawn(async move {
                let _slot = slot;
                let _access = access;
                execute(&task, &asset, g).await
            })
            .id();
        self.active.insert(id, (a, is_video));
        Ok(true)
    }
    async fn wait(&mut self, app: &App, delay: Duration) {
        let result = tokio::select! {
            Some(done) = self.tasks.join_next_with_id(), if !self.tasks.is_empty() => done,
            _ = tokio::time::sleep(delay) => return,
        };
        let (id, success) = match result {
            Ok((id, r)) => (id, r.is_ok()),
            Err(e) => (e.id(), false),
        };
        if let Some((asset, _)) = self.active.remove(&id)
            && !success
        {
            tracing::error!("后台任务中断");
            let _gate = app.gate.lock().await;
            let updated: Result<bool> = async {
                let mut tx = app.transaction().await?;
                let row = sqlx::query(
                    "UPDATE jobs SET state='failed',error='后台任务中断',updated=? WHERE state='running' AND asset=?",
                )
                .bind(now())
                .bind(&asset)
                .execute(&mut *tx)
                .await?;
                tx.commit().await?;
                Ok(row.rows_affected() > 0)
            }
            .await;
            if let Ok(true) = updated
                && let Some(g) = app.grants.write().await.remove(&asset)
            {
                super::events::changed(app, &g.owner);
            }
        }
    }
}

async fn execute(app: &App, a: &str, g: Grant) -> Result<()> {
    let result = tokio::select! {
        _=app.backup.wait_for_pause()=>{
            let mut tx = app.transaction().await?;
            sqlx::query("UPDATE jobs SET state='pending' WHERE asset=? AND state='running'").bind(a).execute(&mut *tx).await?;
            tx.commit().await?;
            return Ok(())
        },
        _=g.cancel.cancelled()=>Err(expired()),
        _=tokio::time::sleep_until(g.deadline)=>Err(expired()),
        r=work::run(app,a,&g)=>r
    };
    let _gate = app.gate.lock().await;
    if app
        .grants
        .read()
        .await
        .get(a)
        .is_none_or(|current| current.generation != g.generation)
    {
        return Ok(());
    }
    if let Err(e) = result {
        let state = if g.check().is_err() {
            "waiting"
        } else {
            "failed"
        };
        let mut tx = app.transaction().await?;
        sqlx::query("UPDATE jobs SET state=?,error=?,updated=? WHERE asset=? AND state='running'")
            .bind(state)
            .bind(e.1)
            .bind(now())
            .bind(a)
            .execute(&mut *tx)
            .await?;
        tx.commit().await?;
        super::events::changed(app, &g.owner);
    }
    app.grants.write().await.remove(a);
    Ok(())
}

pub async fn worker(app: App) {
    let mut covers = covers::Worker::default();
    let mut pool = Pool::default();

    while !app.db.is_closed() {
        let mut delay = Duration::from_millis(450);
        if !app.backup.paused() {
            let cap = app.resources.capacity_now();
            match pool.start(&app, cap).await {
                Ok(true) => {
                    covers.reset();
                    continue;
                }
                Ok(false) if pool.tasks.is_empty() => {
                    let _access = app.backup.access.read().await;
                    if app.db.is_closed() {
                        return;
                    }
                    let result = tokio::select! {
                        _=app.backup.wait_for_pause()=>{covers.reset();continue},
                        r=covers.step(&app)=>r
                    };
                    match result {
                        Ok(true) => delay = Duration::from_millis(30),
                        Err(_) => {
                            covers.reset();
                            tracing::warn!("封面调度暂缓")
                        }
                        _ => {}
                    }
                }
                Ok(false) => {}
                Err(e) => tracing::error!("后台任务调度异常 {}", e.1),
            }
        }
        pool.wait(&app, delay).await;
    }
}

#[test]
fn mixed_queue_budget() {
    assert_eq!(allowance(1, 0, 0), (true, true));
    assert_eq!(allowance(1, 1, 0), (false, false));
    assert_eq!(allowance(3, 1, 1), (true, false));
    assert_eq!(allowance(3, 2, 1), (false, false));
    assert_eq!(allowance(6, 1, 1), (true, true));
    assert_eq!(allowance(8, 2, 2), (true, false));
}
