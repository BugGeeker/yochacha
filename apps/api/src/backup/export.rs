use crate::auth::User;
use crate::backup::{actor, archive, busy, invalid, sync_dir, verify};
use crate::http::error::{Reply, Result, Success, bad, conflict, missing, ok};
use crate::state::App;
use axum::Json;
use axum::body::Body;
use axum::extract::{Path, State};
use axum::http::{HeaderMap, StatusCode, header};
use axum::response::{IntoResponse, Response};
use futures_util::StreamExt;
use serde::Deserialize;
use sqlx::Row;
use tokio::fs;
use tokio::fs::File;
use tokio::io::{AsyncReadExt, AsyncSeekExt};
use tokio_util::io::{ReaderStream, SyncIoBridge};
use tokio_util::sync::CancellationToken;
use zeroize::Zeroizing;

#[derive(Deserialize, utoipa::ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct Export {
    mode: String,
    password: String,
    backup_password: Option<String>,
    #[serde(default)]
    plain: bool,
}

#[utoipa::path(
    post,
    path = "/admin/backups",
    operation_id = "exportBackup",
    request_body = Export,
    responses((status = 200, body = TaskId))
)]
pub async fn begin(
    State(app): State<App>,
    u: User,
    h: HeaderMap,
    Json(req): Json<Export>,
) -> Reply<TaskId> {
    u.admin()?;
    if !matches!(req.mode.as_str(), "server" | "browser" | "stream") {
        return Err(invalid());
    }
    let owner = verify(&app, &h, req.password).await?;
    if owner.starts_with("setup:") {
        return Err(crate::http::error::denied());
    }
    let pass = req.backup_password.map(Zeroizing::new);
    if req.plain == pass.is_some() || pass.as_ref().is_some_and(|s| s.is_empty()) {
        return Err(bad("请设置独立的备份密码或明确关闭加密"));
    }
    let c = app.backup.clone();
    let guard = c.operation.clone().try_lock_owned().map_err(|_| busy())?;
    let lease = c.leases.clone().try_read_owned().map_err(|_| busy())?;
    let task = c.new_task(&owner, &req.mode, "snapshot").await?;
    let result = Json(TaskId {
        task_id: task.clone(),
    });
    if req.mode == "stream" {
        c.live.lock().await.insert(task.clone(), pass);
        tokio::spawn(async move {
            tokio::time::sleep(std::time::Duration::from_secs(60)).await;
            if c.live.lock().await.remove(&task).is_some() {
                c.fail(&task, bad("下载未开始，请重新导出")).await
            }
        });
    } else {
        let cancel = CancellationToken::new();
        c.stops.lock().await.insert(task.clone(), cancel.clone());
        tokio::spawn(async move {
            let (_guard, _lease) = (guard, lease);
            let dir = if req.mode == "server" {
                &c.formal
            } else {
                &c.temp
            };
            let part = dir.join(format!("{task}.part"));
            let output = dir.join(format!("{task}.ycb"));
            let result: Result<()> = async {
                let file = File::create_new(&part).await?.into_std().await;
                let (file, _) =
                    archive::encode(&app, &task, pass, file, Some(dir), Some(&cancel)).await?;
                let file = File::from_std(file);
                file.sync_all().await?;
                let n = file.metadata().await?.len();
                drop(file);
                let stopped = {
                    let mut stops = c.stops.lock().await;
                    stops
                        .remove(&task)
                        .is_some_and(|token| token.is_cancelled())
                        || cancel.is_cancelled()
                };
                if stopped {
                    return Err(conflict("备份中断"));
                }
                if fs::try_exists(&output).await? {
                    return Err(conflict("同名归档已存在"));
                }
                fs::rename(&part, &output).await?;
                sync_dir(dir).await?;
                if req.mode == "server" && super::records::bind(&c, &task, n).await.is_err() {
                    tracing::warn!("服务器备份已保存，暂时无法核实目录");
                }
                c.progress(&task, "ready", n, n).await
            }
            .await;
            c.stops.lock().await.remove(&task);
            if let Err(e) = result {
                if let Err(error) = fs::remove_file(&part).await
                    && error.kind() != std::io::ErrorKind::NotFound
                {
                    tracing::warn!(%task,?error,"备份临时文件清理失败，将重试");
                }
                if cancel.is_cancelled() {
                    if let Err(error) = c.cancel_task(&task).await {
                        tracing::warn!(%task,?error,"无法保存备份取消状态");
                        c.fail(&task, error).await;
                    }
                } else {
                    c.fail(&task, e).await;
                }
            }
        });
    }
    Ok(result)
}

#[utoipa::path(
    get,
    path = "/admin/backups/{id}/download",
    operation_id = "downloadBackup",
    params(("id" = String, Path), ("Range" = Option<String>, Header)),
    responses(
        (status = 200, body = Vec<u8>, content_type = "application/octet-stream", headers(("Content-Disposition" = String))),
        (status = 206, body = Vec<u8>, content_type = "application/octet-stream", headers(("Content-Range" = String))),
        (status = 416, description = "范围无效", headers(("Content-Range" = String)))
    )
)]
pub async fn download(
    State(app): State<App>,
    u: User,
    Path(task): Path<String>,
    h: HeaderMap,
) -> Result<Response> {
    u.admin()?;
    let c = app.backup.clone();
    let lease = c.leases.clone().try_read_owned().map_err(|_| busy())?;
    let record = c.task(&u.id, &task).await?;
    let mut r = Response::builder()
        .header(header::CONTENT_TYPE, "application/octet-stream")
        .header(
            header::CONTENT_DISPOSITION,
            format!("attachment; filename=\"{task}.ycb\""),
        );
    let kind = record.get::<&str, _>("kind");
    if kind == "stream" {
        let guard = c.operation.clone().try_lock_owned().map_err(|_| busy())?;
        let pass = c
            .live
            .lock()
            .await
            .remove(&task)
            .ok_or_else(|| conflict("请重新发起实时导出"))?;
        let (writer, reader) = tokio::io::duplex(2 << 20);
        // Drop can happen before the first byte, while the snapshot is still being built.
        let stop = CancellationToken::new();
        let disconnect = stop.clone().drop_guard();
        let result = tokio::spawn(async move {
            let (_guard, _lease) = (guard, lease);
            match archive::encode(
                &app,
                &task,
                pass,
                SyncIoBridge::new(writer),
                None,
                Some(&stop),
            )
            .await
            {
                Ok((_, n)) => {
                    let _ = c.progress(&task, "done", n, n).await;
                    true
                }
                Err(e) => {
                    c.fail(&task, e).await;
                    false
                }
            }
        });
        let stream = async_stream::stream! {
         let _disconnect = disconnect;
         let mut input=ReaderStream::new(reader);
         while let Some(bytes)=input.next().await{
          if u.admin().is_err(){yield Err(std::io::Error::other("会话已锁定"));return}
          yield bytes;
         }
         if !result.await.unwrap_or(false){yield Err(std::io::Error::other("备份中断"))}
        };
        return Ok(r.body(Body::from_stream(stream)).unwrap());
    }
    if kind != "browser" || record.get::<&str, _>("phase") != "ready" {
        return Err(missing());
    }
    let mut file = File::open(c.file(&task)).await?;
    let n = file.metadata().await?.len();
    let range = h.get(header::RANGE).and_then(|s| s.to_str().ok());
    let Some(span) = yo_domain::Span::parse(range, n) else {
        return Ok((
            StatusCode::RANGE_NOT_SATISFIABLE,
            [(header::CONTENT_RANGE, format!("bytes */{n}"))],
        )
            .into_response());
    };
    if range.is_some() {
        r = r.status(206).header(
            header::CONTENT_RANGE,
            format!("bytes {}-{}/{n}", span.start, span.end),
        )
    }
    file.seek(std::io::SeekFrom::Start(span.start)).await?;
    let stream = ReaderStream::new(file.take(span.length())).take_while(move |_| {
        let _keep = &lease;
        std::future::ready(u.admin().is_ok() && !c.paused())
    });
    Ok(r.header(header::ACCEPT_RANGES, "bytes")
        .header(header::ETAG, format!("\"{task}\""))
        .header(header::CONTENT_LENGTH, span.length())
        .body(Body::from_stream(stream))
        .unwrap())
}

#[derive(serde::Serialize, utoipa::ToSchema)]
#[serde(rename_all = "camelCase")]
pub(super) struct TaskId {
    task_id: String,
}

#[utoipa::path(
    post,
    path = "/admin/backups/{id}/stop",
    operation_id = "stopBackup",
    params(("id" = String, Path)),
    responses((status = 200, body = Success))
)]
pub async fn stop(State(app): State<App>, h: HeaderMap, Path(task): Path<String>) -> Reply {
    let owner = actor(&app, &h).await?;
    let c = &app.backup;
    let row = c.task(&owner, &task).await?;
    let kind = row.get::<&str, _>("kind");
    let phase = row.get::<&str, _>("phase");
    if !matches!(kind, "server" | "browser") || !matches!(phase, "snapshot" | "packing") {
        return Err(conflict("此任务无法停止"));
    }
    let stops = c.stops.lock().await;
    let Some(token) = stops.get(&task) else {
        return Err(conflict("此任务无法停止"));
    };
    token.cancel();
    ok()
}
