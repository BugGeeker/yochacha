use super::super::{Access, commit, upload};
use super::{
    Permit,
    paths::{self, FnosRef, Roots},
};
use crate::{
    http::error::{Result, conflict, expired},
    state::App,
};
use axum::body::Body;
use sqlx::Row;
use std::sync::Arc;
use tokio::io::AsyncReadExt;

pub(super) fn launch(app: App, p: Permit) {
    app.fnos
        .running
        .lock()
        .unwrap()
        .insert(p.task.clone(), p.cancel.clone());
    tokio::spawn(async move {
        let deadline = p.deadline;
        let stop = p.cancel.clone();
        let timer = tokio::spawn(async move {
            tokio::time::sleep_until(deadline).await;
            stop.cancel()
        });
        let outcome = copy(&app, &p).await;
        timer.abort();
        let _gate = app.gate.lock().await;
        app.fnos.running.lock().unwrap().remove(&p.task);
        let (state, reason) = match outcome {
            Ok(true) => ("partial", None),
            Ok(false) => ("done", None),
            Err(e) if e.0 == expired().0 => ("waiting", None),
            Err(e) => ("waiting", Some(e.1)),
        };
        if sqlx::query("UPDATE fnos_tasks SET state=?,error=? WHERE id=? AND state='running'")
            .bind(state)
            .bind(reason)
            .bind(&p.task)
            .execute(&app.db)
            .await
            .is_err()
        {
            tracing::warn!("无法保存 fnOS 导入进度");
        }
    });
}
async fn copy(app: &App, p: &Permit) -> Result<bool> {
    let _slot = tokio::select! {
        _=p.cancel.cancelled()=>return Err(expired()),
        slot=app.fnos.copying.acquire()=>slot.map_err(|_|expired())?
    };
    let _access = app.backup.access.read().await;
    if app.backup.paused() {
        return Err(conflict("恢复期间暂停上传"));
    }
    let batches=sqlx::query_scalar::<_,String>("SELECT i.id FROM imports i JOIN assets a ON a.batch=i.id JOIN fnos_items f ON f.asset=a.id WHERE i.fnos_task=? AND i.owner=? AND i.state='open' AND f.reason IS NULL GROUP BY i.id ORDER BY min(f.ordinal)").bind(&p.task).bind(&p.owner).fetch_all(&app.db).await?;
    for batch in batches {
        p.check()?;
        let rows=sqlx::query("SELECT f.*,a.original_size IS NOT NULL ready FROM fnos_items f JOIN assets a ON a.id=f.asset WHERE f.task=? AND a.batch=? AND f.reason IS NULL ORDER BY f.ordinal").bind(&p.task).bind(&batch).fetch_all(&app.db).await?;
        let mut used = std::collections::HashSet::new();
        let mut success = false;
        let mut roots = Arc::new(paths::roots(&p.owner, p.epoch).await?);
        let mut checked = tokio::time::Instant::now();
        for r in rows {
            p.check()?;
            if app.backup.paused() {
                return Err(conflict("恢复期间暂停上传"));
            }
            let source = FnosRef {
                root: r.get("root"),
                path: r.get("path"),
            };
            if checked.elapsed().as_secs() >= 1 {
                roots = Arc::new(paths::roots(&p.owner, p.epoch).await?);
                p.check()?;
                checked = tokio::time::Instant::now();
            }
            if !roots.contains_key(&source.root) {
                return Err(conflict("请在 fnOS 应用设置中添加允许访问的路径"));
            }
            let root = source.root.clone();
            used.insert(root.clone());
            if r.get::<bool, _>("ready") {
                success = true;
                continue;
            }
            let a: &str = r.get("asset");
            let source_stamp: String = r.get("stamp");
            let reason = match open_source(roots.clone(), source, source_stamp).await? {
                Some(body) => {
                    match upload::receive(app, Access::Remote(p), &batch, a, body, Some(&root))
                        .await
                    {
                        Ok(_) => {
                            success = true;
                            continue;
                        }
                        Err(e) if matches!(e.0.as_u16(), 400 | 413 | 415) => e.1,
                        Err(e) => return Err(e),
                    }
                }
                None => "源文件已变更或不可读",
            };
            p.check()?;
            sqlx::query("UPDATE fnos_items SET reason=? WHERE task=? AND asset=? AND submitted=0")
                .bind(reason)
                .bind(&p.task)
                .bind(a)
                .execute(&app.db)
                .await?;
        }
        if success {
            p.check_roots(used.iter().map(String::as_str)).await?;
            let _ = commit::finish(app, Access::Remote(p), &batch, None)
                .await
                .map_err(|e| {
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

async fn open_source(roots: Arc<Roots>, source: FnosRef, expected: String) -> Result<Option<Body>> {
    let result = tokio::task::spawn_blocking(move || {
        let f = source.open(&roots).ok()?;
        let m = f.metadata().ok()?;
        if !m.is_file() || paths::stamp(&m) != expected {
            return None;
        }
        Some((f, paths::stamp(&m)))
    })
    .await?;
    let Some((file, stamp)) = result else {
        return Ok(None);
    };
    let mut file = tokio::fs::File::from_std(file);
    let stream = async_stream::try_stream! {
        let mut buf = vec![0u8; 256 * 1024];
        loop {
            let n = file.read(&mut buf).await?;
            if n == 0 { break; }
            yield axum::body::Bytes::copy_from_slice(&buf[..n]);
        }
        if paths::stamp(&file.metadata().await?) != stamp {
            Err(std::io::Error::other("source changed"))?;
        }
    };
    fn body(
        s: impl futures_util::Stream<Item = std::io::Result<axum::body::Bytes>> + Send + 'static,
    ) -> Body {
        Body::from_stream(s)
    }
    Ok(Some(body(stream)))
}
