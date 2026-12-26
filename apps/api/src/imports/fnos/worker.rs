use super::super::{Access, commit, upload};
use super::{Permit, input, paths::FnosRef};
use crate::{
    http::error::{Result, conflict, expired},
    state::App,
};
use sqlx::Row;

pub(super) fn launch(app: App, p: Permit) {
    let finished = tokio_util::sync::CancellationToken::new();
    app.fnos.unsaved.lock().unwrap().remove(&p.task);
    app.fnos.running.lock().unwrap().insert(
        p.task.clone(),
        super::Running {
            cancel: p.cancel.clone(),
            finished: finished.clone(),
        },
    );
    // Cross-device resumes can leave all aggregate counts unchanged.
    crate::jobs::changed(&app, &p.owner);
    tokio::spawn(async move {
        let deadline = p.deadline;
        let stop = p.cancel.clone();
        let timer = tokio::spawn(async move {
            tokio::time::sleep_until(deadline).await;
            stop.cancel()
        });
        let outcome = process_batches(&app, &p).await;
        timer.abort();
        let _gate = app.gate.lock().await;
        app.fnos.running.lock().unwrap().remove(&p.task);
        let (state, reason) = match outcome {
            Ok(true) => ("partial", None),
            Ok(false) => ("done", None),
            Err(e) if e.0 == expired().0 => ("waiting", None),
            Err(e) => {
                tracing::warn!(task=%p.task, cause=e.1, status=e.0.as_u16(), "fnOS 导入中断");
                ("blocked", Some(e.1))
            }
        };
        let saved = async {
            let mut tx = app.transaction().await?;
            sqlx::query("UPDATE fnos_tasks SET state=?,error=? WHERE id=? AND state='running'")
                .bind(state)
                .bind(reason)
                .bind(&p.task)
                .execute(&mut *tx)
                .await?;
            tx.commit().await?;
            Ok::<_, crate::http::error::Error>(())
        }
        .await;
        if let Err(err) = saved {
            let error = crate::http::error::Error::from(err);
            app.fnos
                .unsaved
                .lock()
                .unwrap()
                .insert(p.task.clone(), reason.unwrap_or(error.1));
            tracing::warn!(task=%p.task,cause=error.1,"无法保存 fnOS 导入进度");
        }
        crate::jobs::changed(&app, &p.owner);
        finished.cancel();
    });
}
async fn process_batches(app: &App, p: &Permit) -> Result<bool> {
    let _slot = p
        .wait(app, app.fnos.copying.acquire())
        .await?
        .map_err(|_| expired())?;
    let _access = p.wait(app, app.backup.access.read()).await?;
    let batches=sqlx::query_scalar::<_,String>("SELECT i.id FROM imports i JOIN assets a ON a.batch=i.id JOIN fnos_items f ON f.asset=a.id WHERE i.fnos_task=? AND i.owner=? AND i.state='open' AND f.reason IS NULL GROUP BY i.id ORDER BY min(f.ordinal)").bind(&p.task).bind(&p.owner).fetch_all(&app.db).await?;
    for batch in batches {
        p.check()?;
        let rows = sqlx::query(
            "SELECT f.*,a.kind,i.processing,a.original_size IS NOT NULL ready,
             EXISTS(SELECT 1 FROM variants v WHERE v.asset=a.id AND v.purpose='source') copied
             FROM fnos_items f JOIN assets a ON a.id=f.asset JOIN imports i ON i.id=a.batch
             WHERE f.task=? AND a.batch=? AND f.reason IS NULL ORDER BY f.ordinal",
        )
        .bind(&p.task)
        .bind(&batch)
        .fetch_all(&app.db)
        .await?;
        let mut used = std::collections::HashSet::new();
        let mut success = false;
        // Drain every in-flight writer before returning a batch-level error.
        // Commit order is always manifest order, independent of codec latency.
        use futures_util::{StreamExt, stream::FuturesUnordered};
        let images = rows.iter().all(|r| r.get::<&str, _>("kind") == "image");
        let _measuring = rows
            .iter()
            .any(|r| r.get::<&str, _>("kind") == "image")
            .then(|| app.resources.rates.started(&p.owner));
        let mut pending = rows.iter().peekable();
        let mut running = FuturesUnordered::new();
        let mut failure = None;
        loop {
            let width = if images {
                app.resources.capacity_now()
            } else {
                1
            };
            while failure.is_none() && running.len() < width {
                let Some(row) = pending.next() else { break };
                if let Err(e) = p.check() {
                    failure = Some(e);
                } else if app.backup.paused() {
                    failure = Some(conflict("恢复期间暂停上传"));
                } else {
                    running.push(process(app, p, &batch, row));
                }
            }
            if running.is_empty() {
                break;
            }
            let result = tokio::select! {
                result=running.next()=>result,
                _=tokio::time::sleep(std::time::Duration::from_millis(500)),if images && failure.is_none() && pending.peek().is_some()=>continue,
            };
            match result {
                Some(Ok(Some(root))) => {
                    used.insert(root);
                    success = true;
                }
                Some(Err(e)) if failure.is_none() => {
                    // Stop sibling resource waits without dropping in-flight writers.
                    // Retain the original batch error for the retry screen.
                    failure = Some(e);
                    p.cancel.cancel();
                }
                _ => (),
            }
        }
        if let Some(e) = failure {
            return Err(e);
        }
        if success {
            p.check_roots(used.iter().map(String::as_str)).await?;
            let _ = commit::finish(app, Access::Remote(p), &batch, None)
                .await
                .map_err(|e| {
                    tracing::warn!(task=%p.task,batch,cause=e.1,"fnOS commit failed");
                    if e == crate::http::error::missing() {
                        conflict("目标作品集不可用，请取消未提交的导入并重新选择")
                    } else {
                        e
                    }
                })?;
        }
    }
    Ok(sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM fnos_items WHERE task=? AND reason IS NOT NULL)",
    )
    .bind(&p.task)
    .fetch_one(&app.db)
    .await?)
}

async fn process(
    app: &App,
    p: &Permit,
    batch: &str,
    r: &sqlx::sqlite::SqliteRow,
) -> Result<Option<String>> {
    let source = FnosRef {
        root: r.get("root"),
        path: r.get("path"),
    };
    let root = source.root.clone();
    let a: &str = r.get("asset");
    let ready = r.get::<bool, _>("ready");
    let stamp: String = r.get("stamp");
    p.check()?;
    super::check_space(app, 0)?;
    let result = if ready && r.get::<bool, _>("copied") {
        // Pre-upgrade images and ordinary video/PDF uploads already have a source.
        Ok(())
    } else if r.get::<&str, _>("kind") == "image" {
        let settings = super::super::settings::Processing::decode(r.get("processing"))?;
        super::image::process(
            app,
            p,
            a,
            source,
            stamp,
            settings.image.unwrap_or_default(),
            ready,
        )
        .await
    } else if ready {
        // A copied non-image without its source cannot be committed.
        return Err(conflict("媒体读写或完整性检查失败"));
    } else {
        let _active = super::Active::new(app, a, &p.owner);
        upload::receive(
            app,
            Access::Remote(p),
            batch,
            a,
            input::stream(app, p, source, stamp),
        )
        .await
        .map(|_| ())
    };
    p.check()?;
    match result {
        Ok(()) => Ok(Some(root)),
        Err(e) if matches!(e.0.as_u16(), 400 | 413 | 415 | 422) => {
            let reason = if e.1 == "输出验证失败，已保留原件" {
                "输出验证失败"
            } else {
                e.1
            };
            let mut tx = app.transaction().await?;
            sqlx::query("UPDATE fnos_items SET reason=? WHERE task=? AND asset=? AND submitted=0")
                .bind(reason)
                .bind(&p.task)
                .bind(a)
                .execute(&mut *tx)
                .await?;
            tx.commit().await?;
            Ok(None)
        }
        Err(e) => {
            tracing::warn!(task=%p.task,batch,ordinal=r.get::<i64,_>("ordinal"),cause=e.1,"fnOS input failed");
            Err(e)
        }
    }
}
