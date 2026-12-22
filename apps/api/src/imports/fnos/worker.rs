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
use std::io::Read;
use std::sync::Arc;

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
        let outcome = process_batches(&app, &p).await;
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
async fn process_batches(app: &App, p: &Permit) -> Result<bool> {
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
        let width = if rows.iter().all(|r| r.get::<&str, _>("kind") == "image") {
            app.resources.capacity_now()
        } else {
            1
        };
        for window in rows.chunks(width) {
            p.check()?;
            if app.backup.paused() {
                return Err(conflict("恢复期间暂停上传"));
            }
            let results =
                futures_util::future::join_all(window.iter().map(|r| process(app, p, &batch, r)))
                    .await;
            for r in results {
                if let Some(root) = r? {
                    used.insert(root);
                    success = true;
                }
            }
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
        let roots = Arc::new(paths::roots(&p.owner, p.epoch).await?);
        p.check_roots([root.as_str()]).await?;
        match open_source(app, p, roots, source, stamp).await? {
            Some(body) => upload::receive(app, Access::Remote(p), batch, a, body, Some(&root))
                .await
                .map(|_| ()),
            None => Err(crate::http::error::bad("源文件已变更或不可读")),
        }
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
            sqlx::query("UPDATE fnos_items SET reason=? WHERE task=? AND asset=? AND submitted=0")
                .bind(reason)
                .bind(&p.task)
                .bind(a)
                .execute(&app.db)
                .await?;
            Ok(None)
        }
        Err(e) => Err(e),
    }
}

async fn open_source(
    app: &App,
    p: &Permit,
    roots: Arc<Roots>,
    source: FnosRef,
    expected: String,
) -> Result<Option<Body>> {
    let reads = app.fnos.reads.clone();
    let guard = reads.clone().read_owned().await;
    p.check()?;
    let token = p.cancel.clone();
    let end = p.end;
    let deadline = p.deadline;
    let result = tokio::task::spawn_blocking(move || {
        let _guard = guard;
        if token.is_cancelled()
            || crate::state::now() >= end
            || tokio::time::Instant::now() >= deadline
        {
            return None;
        }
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
    let mut file = file;
    let stamp = Arc::new(stamp);
    let token = p.cancel.clone();
    let stream = async_stream::try_stream! {
        let mut buf = vec![0u8; 256 * 1024];
        loop {
            // Keep the read guard inside the blocking task even if upload
            // cancellation drops the response stream before read returns.
            let guard=reads.clone().read_owned().await;
            let stop=token.clone();
            let stamp=stamp.clone();
            let (f,b,n)=tokio::task::spawn_blocking(move|| -> std::io::Result<_> {
                let _guard=guard;
                if stop.is_cancelled() || crate::state::now()>=end || tokio::time::Instant::now()>=deadline {
                    return Err(std::io::Error::other("authorization expired"));
                }
                let n=file.read(&mut buf)?;
                if n==0 && paths::stamp(&file.metadata()?)!=*stamp {
                    return Err(std::io::Error::other("source changed"));
                }
                Ok((file,buf,n))
            }).await.map_err(std::io::Error::other)??;
            file=f;
            buf=b;
            if n == 0 { break; }
            yield axum::body::Bytes::copy_from_slice(&buf[..n]);
        }
    };
    fn body(
        s: impl futures_util::Stream<Item = std::io::Result<axum::body::Bytes>> + Send + 'static,
    ) -> Body {
        Body::from_stream(s)
    }
    Ok(Some(body(stream)))
}
