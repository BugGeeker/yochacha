use super::super::{
    batch::{self, Begin, Item},
    settings::Processing,
};
use super::{Permit, access, browse, paths, worker};
use crate::{
    auth::User,
    http::error::{Id, Reply, Result, Success, bad, conflict, missing, ok},
    state::{App, Tx, id, now},
};
use axum::{
    Json,
    extract::{Path, Query, State},
};
use serde::{Deserialize, Serialize};
use sqlx::Row;
use std::collections::{HashMap, HashSet};
use utoipa::ToSchema;

#[derive(Deserialize, ToSchema)]
struct FnosDestination {
    index: Option<usize>,
    catalog: Option<batch::CatalogInput>,
    folder: String,
    group: String,
    creators: Option<Vec<crate::collections::credits::CreditInput>>,
    studio: Option<String>,
    #[serde(rename = "studioId")]
    studio_id: Option<String>,
    #[serde(default)]
    issue: u32,
}
#[derive(Deserialize, ToSchema)]
pub(super) struct FnosImport {
    scan: String,
    request: String,
    processing: Processing,
    title: Option<String>,
    destinations: Vec<FnosDestination>,
    order: Vec<usize>,
}

async fn permit(app: &App, tx: &mut Tx<'_>, u: &User, task: String, epoch: i64) -> Result<Permit> {
    let hours: i64 = sqlx::query_scalar("SELECT hours FROM settings")
        .fetch_one(&mut **tx)
        .await?;
    let end = yo_domain::deadline(now(), hours).ok_or_else(missing)?;
    let rows=sqlx::query("SELECT a.id,a.wrapped FROM assets a JOIN imports i ON a.batch=i.id WHERE i.fnos_task=? AND i.state='open' AND a.owner=? AND i.owner=a.owner")
        .bind(&task).bind(&u.id).fetch_all(&mut **tx).await?;
    let mut keys = HashMap::new();
    for r in rows {
        let a: String = r.get("id");
        let key = crate::objects::asset_key(u, &a, r.get("wrapped"))?;
        keys.insert(a, key);
    }
    sqlx::query(
        "UPDATE fnos_tasks SET state='running',expires=?,error=NULL WHERE id=? AND owner=?",
    )
    .bind(end)
    .bind(&task)
    .bind(&u.id)
    .execute(&mut **tx)
    .await?;
    u.check()?;
    Ok(Permit {
        owner: u.id.clone(),
        task,
        epoch,
        end,
        deadline: tokio::time::Instant::now() + std::time::Duration::from_secs(hours as u64 * 3600),
        encrypted: u.encrypted,
        keys,
        cancel: app.fnos.token(&u.id).child_token(),
    })
}
#[utoipa::path(post,path="/fnos/imports",operation_id="startFnosImport",request_body=FnosImport,responses((status=200,body=Id)))]
pub(super) async fn start(
    State(app): State<App>,
    u: User,
    Json(req): Json<FnosImport>,
) -> Reply<Id> {
    let epoch = access(&app, &u).await?;
    if req.request.is_empty() || req.request.len() > 100 || req.order.is_empty() {
        return Err(bad("请求参数无效"));
    }
    let roots = paths::roots(&u.id, epoch).await?;
    // Never hold the global commit gate while contacting the external gateway.
    let _gate = app.gate.lock().await;
    if access(&app, &u).await? != epoch {
        return Err(missing());
    }
    if let Some(id) = sqlx::query_scalar("SELECT id FROM fnos_tasks WHERE owner=? AND request=?")
        .bind(&u.id)
        .bind(&req.request)
        .fetch_optional(&app.db)
        .await?
    {
        return Ok(Json(Id { id }));
    }
    let scan = browse::get(&app, &u, epoch, &req.scan)?;
    let title = req.title.clone().or_else(|| {
        let mut names = std::collections::BTreeSet::new();
        for &n in &req.order {
            if let Some(name) = scan
                .items
                .get(n)
                .and_then(|f| f.folder.split('/').next())
                .map(str::trim)
                .filter(|name| !name.is_empty())
            {
                names.insert(name.to_owned());
            }
        }
        (!names.is_empty()).then(|| names.into_iter().collect::<Vec<_>>().join("、"))
    });
    let individual: HashMap<_, _> = req
        .destinations
        .iter()
        .filter_map(|d| Some((d.index?, d)))
        .collect();
    let dest: HashMap<_, _> = req
        .destinations
        .iter()
        .filter(|d| d.index.is_none())
        .map(|d| (&d.folder, d))
        .collect();
    let task = id();
    let mut tx = app.transaction().await?;
    sqlx::query("INSERT INTO fnos_tasks(id,owner,request,created,expires,total,state) VALUES(?,?,?,?,0,?,'running')").bind(&task).bind(&u.id).bind(&req.request).bind(now()).bind(req.order.len() as i64).execute(&mut *tx).await?;
    let mut seen = HashSet::new();
    let mut ordinal = 0i64;
    // Keep committed segments out of the open-import cleanup domain.
    let segment = if req
        .order
        .iter()
        .any(|&n| scan.items.get(n).is_some_and(|f| f.kind == "image"))
    {
        32
    } else {
        5000
    };
    for indexes in req.order.chunks(segment) {
        let mut items = Vec::new();
        for &n in indexes {
            let f = scan
                .items
                .get(n)
                .ok_or_else(|| bad("导入列表与扫描结果不匹配，请重新扫描"))?;
            if !seen.insert(n) {
                return Err(bad("导入列表与扫描结果不匹配，请重新扫描"));
            }
            if !roots.contains_key(&f.source.root) {
                return Err(bad("请在 fnOS 应用设置中添加允许访问的路径"));
            }
            let d = individual
                .get(&n)
                .or_else(|| dest.get(&f.folder))
                .ok_or_else(|| bad("导入列表与扫描结果不匹配，请重新扫描"))?;
            items.push(Item {
                name: f.name.clone(),
                path: Some(f.source.path.clone()),
                kind: f.kind.clone(),
                group: d.group.clone(),
                creator: String::new(),
                creators: d.creators.clone(),
                studio_id: d.studio_id.clone(),
                studio: d.studio.clone(),
                issue: d.issue,
                catalog: d.catalog.clone(),
            });
        }
        let batch = batch::prepare(
            &mut tx,
            &u,
            Begin {
                request: id(),
                processing: req.processing.clone(),
                title: title.clone(),
                items,
            },
            Some(&task),
        )
        .await?;
        for (a, &index) in batch.items.iter().zip(indexes) {
            let f = &scan.items[index];
            sqlx::query(
                "INSERT INTO fnos_items(asset,task,ordinal,root,path,stamp) VALUES(?,?,?,?,?,?)",
            )
            .bind(a)
            .bind(&task)
            .bind(ordinal)
            .bind(&f.source.root)
            .bind(&f.source.path)
            .bind(&f.stamp)
            .execute(&mut *tx)
            .await?;
            ordinal += 1;
        }
    }
    let p = permit(&app, &mut tx, &u, task.clone(), epoch).await?;
    tx.commit().await?;
    app.fnos.scans.lock().unwrap().remove(&req.scan);
    worker::launch(app.clone(), p);
    Ok(Json(Id { id: task }))
}

#[derive(Serialize, ToSchema, sqlx::FromRow)]
pub(super) struct FnosTask {
    id: String,
    state: String,
    created: i64,
    expires: i64,
    total: i64,
    submitted: i64,
    copied: i64,
    failed: i64,
    error: Option<String>,
}
#[derive(Serialize, ToSchema)]
pub(super) struct FnosTasks {
    items: Vec<FnosTask>,
    more: bool,
}
#[derive(Default, Deserialize)]
pub(super) struct TaskFilter {
    #[serde(default)]
    offset: u32,
    history: Option<bool>,
}
#[derive(Serialize, ToSchema, sqlx::FromRow)]
struct FnosFailure {
    asset: String,
    path: String,
    reason: String,
}
#[derive(Serialize, ToSchema)]
pub(super) struct FnosFailures {
    items: Vec<FnosFailure>,
}
#[utoipa::path(get,path="/fnos/imports",operation_id="listFnosImports",params(("offset"=Option<u32>,Query),("history"=Option<bool>,Query)),responses((status=200,body=FnosTasks)))]
pub(super) async fn list(
    State(app): State<App>,
    u: User,
    Query(q): Query<TaskFilter>,
) -> Reply<FnosTasks> {
    access(&app, &u).await?;
    let mut items = sqlx::query_as(
        "WITH page AS (
            SELECT *, rowid AS seq FROM fnos_tasks WHERE owner=?1
            AND (?2 IS NULL OR (state IN ('done','cancelled'))=?2)
            ORDER BY state='running' DESC,created DESC,rowid DESC LIMIT 21 OFFSET ?3
        )
        SELECT t.*,
            (SELECT count(*) FROM fnos_items WHERE task=t.id AND submitted=1) submitted,
            (SELECT count(*) FROM fnos_items f JOIN assets a ON a.id=f.asset
                WHERE f.task=t.id AND f.submitted=0 AND a.original_size IS NOT NULL) copied,
            (SELECT count(*) FROM fnos_items WHERE task=t.id AND reason IS NOT NULL) failed
        FROM page t ORDER BY state='running' DESC,created DESC,seq DESC",
    )
    .bind(&u.id)
    .bind(q.history)
    .bind(q.offset)
    .fetch_all(&app.db)
    .await?;
    let more = items.len() > 20;
    items.truncate(20);
    Ok(Json(FnosTasks { items, more }))
}
#[utoipa::path(get,path="/fnos/imports/{id}",operation_id="fnosFailures",params(("id"=String,Path),("offset"=Option<usize>,Query)),responses((status=200,body=FnosFailures)))]
pub(super) async fn detail(
    State(app): State<App>,
    u: User,
    Path(id): Path<String>,
    Query(q): Query<browse::Offset>,
) -> Reply<FnosFailures> {
    access(&app, &u).await?;
    let items=sqlx::query_as("SELECT f.asset,f.path,f.reason FROM fnos_items f JOIN fnos_tasks t ON t.id=f.task WHERE t.owner=? AND t.id=? AND reason IS NOT NULL ORDER BY ordinal LIMIT 20 OFFSET ?").bind(&u.id).bind(id).bind(q.offset as i64).fetch_all(&app.db).await?;
    Ok(Json(FnosFailures { items }))
}

#[derive(Deserialize, ToSchema)]
pub(super) struct FnosRetry {
    asset: String,
}

// Explicit retry accepts the current file once. A queued or restarted retry
// must still verify the same identity when the worker eventually opens it.
async fn retry_stamp(app: &App, u: &User, task: &str, asset: &str, epoch: i64) -> Result<String> {
    let (root, path) = sqlx::query_as::<_, (String, String)>(
        "SELECT f.root,f.path FROM fnos_items f JOIN fnos_tasks t ON t.id=f.task
         WHERE t.owner=? AND t.id=? AND f.asset=? AND f.submitted=0 AND f.reason IS NOT NULL",
    )
    .bind(&u.id)
    .bind(task)
    .bind(asset)
    .fetch_one(&app.db)
    .await?;
    let roots = paths::roots(&u.id, epoch).await?;
    if !roots.contains_key(&root) {
        return Err(conflict("请在 fnOS 应用设置中添加允许访问的路径"));
    }
    let guard = super::metadata_guard(app, u, epoch).await?;
    tokio::task::spawn_blocking(move || {
        let _guard = guard;
        paths::FnosRef { root, path }
            .open(&roots)
            .ok()
            .and_then(|file| file.metadata().ok())
            .filter(|m| m.is_file())
            .map(|m| paths::stamp(&m))
            .ok_or_else(|| conflict("源文件已变更或不可读"))
    })
    .await?
}
async fn resume(app: &App, u: &User, task: String, retry: Option<String>) -> Reply {
    let epoch = access(app, u).await?;
    let retry = match retry {
        Some(asset) => {
            let stamp = retry_stamp(app, u, &task, &asset, epoch).await?;
            Some((asset, stamp))
        }
        None => None,
    };
    let _gate = app.gate.lock().await;
    if access(app, u).await? != epoch {
        return Err(missing());
    }
    let mut tx = app.transaction().await?;
    let state: String = sqlx::query_scalar("SELECT state FROM fnos_tasks WHERE id=? AND owner=?")
        .bind(&task)
        .bind(&u.id)
        .fetch_one(&mut *tx)
        .await?;
    if let Some((asset, stamp)) = retry {
        if state != "partial" {
            return Err(conflict("请求参数无效"));
        }
        sqlx::query("UPDATE fnos_items SET reason=NULL,retried=1,stamp=? WHERE task=? AND asset=? AND submitted=0 AND reason IS NOT NULL RETURNING asset").bind(stamp).bind(&task).bind(asset).fetch_one(&mut *tx).await?;
    } else if state != "waiting" {
        return Err(conflict("请求参数无效"));
    }
    let p = permit(app, &mut tx, u, task, epoch).await?;
    tx.commit().await?;
    worker::launch(app.clone(), p);
    ok()
}
#[utoipa::path(post,path="/fnos/imports/{id}/authorize",operation_id="authorizeFnos",params(("id"=String,Path)),responses((status=200,body=Success)))]
pub(super) async fn authorize(State(app): State<App>, u: User, Path(task): Path<String>) -> Reply {
    resume(&app, &u, task, None).await
}
#[utoipa::path(post,path="/fnos/imports/{id}/retry",operation_id="retryFnos",params(("id"=String,Path)),request_body=FnosRetry,responses((status=200,body=Success)))]
pub(super) async fn retry(
    State(app): State<App>,
    u: User,
    Path(task): Path<String>,
    Json(r): Json<FnosRetry>,
) -> Reply {
    resume(&app, &u, task, Some(r.asset)).await
}
#[utoipa::path(delete,path="/fnos/imports/{id}",operation_id="cancelFnosImport",params(("id"=String,Path)),responses((status=200,body=Success)))]
pub(super) async fn cancel(State(app): State<App>, u: User, Path(task): Path<String>) -> Reply {
    let gate = app.gate.lock().await;
    access(&app, &u).await?;
    let mut tx = app.transaction().await?;
    sqlx::query("SELECT id FROM fnos_tasks WHERE id=? AND owner=?")
        .bind(&task)
        .bind(&u.id)
        .fetch_one(&mut *tx)
        .await?;
    app.fnos.cancel_task(&task).await;
    let objects = super::cleanup(&mut tx, &u.id, Some(&task)).await?;
    tx.commit().await?;
    drop(gate);
    for v in objects {
        crate::objects::discard(&app, &v).await?
    }
    ok()
}
