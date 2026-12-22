use super::{
    access,
    paths::{self, FnosEntry, FnosRef, Roots},
};
use crate::{
    auth::User,
    http::error::{Reply, Result, Success, bad, conflict, missing, ok},
    state::{App, id, now},
};
use axum::{
    Json,
    extract::{Path, Query, State},
};
use serde::{Deserialize, Serialize};
use std::{collections::HashSet, io::Read, sync::Arc};
use utoipa::ToSchema;

// A directory lookup may have waited on a slow NAS or the external gateway.
// Never return metadata if the member was revoked (even if granted again).
pub(super) async fn recheck(app: &App, u: &User, epoch: i64) -> Result<()> {
    if access(app, u).await? != epoch {
        return Err(missing());
    }
    Ok(())
}

#[derive(Serialize, ToSchema)]
pub(super) struct FnosPage {
    items: Vec<FnosEntry>,
    total: usize,
}
#[derive(Deserialize, ToSchema)]
pub(super) struct FnosDirectory {
    source: FnosRef,
    offset: usize,
}
#[utoipa::path(get,path="/fnos/roots",operation_id="fnosRoots",responses((status=200,body=FnosPage)))]
pub(super) async fn roots(State(app): State<App>, u: User) -> Result<Json<FnosPage>> {
    let epoch = access(&app, &u).await?;
    let paths = paths::roots(&u.id, epoch).await?;
    let mut items: Vec<_> = paths
        .into_iter()
        .map(|(root, p)| FnosEntry {
            name: paths::directory_name(&p),
            source: FnosRef {
                root,
                path: String::new(),
            },
            directory: true,
            size: 0,
        })
        .collect();
    items.sort_by(|a, b| a.name.cmp(&b.name));
    // Distinguish equal leaf names without revealing ungranted parent paths.
    for group in items.chunk_by_mut(|a, b| a.name == b.name) {
        if group.len() > 1 {
            for (i, item) in group.iter_mut().enumerate() {
                item.name = format!("{} · {}", item.name, i + 1);
            }
        }
    }
    recheck(&app, &u, epoch).await?;
    Ok(Json(FnosPage {
        total: items.len(),
        items,
    }))
}
#[utoipa::path(post,path="/fnos/list",operation_id="fnosList",request_body=FnosDirectory,responses((status=200,body=FnosPage)))]
pub(super) async fn list(
    State(app): State<App>,
    u: User,
    Json(req): Json<FnosDirectory>,
) -> Result<Json<FnosPage>> {
    let epoch = access(&app, &u).await?;
    let paths = paths::roots(&u.id, epoch).await?;
    let root = req.source.root.clone();
    let guard = super::metadata_guard(&app, &u, epoch).await?;
    let page = tokio::task::spawn_blocking(move || -> Result<_> {
        let _guard = guard;
        let dir = req.source.open(&paths)?;
        let items = req.source.list(&dir)?;
        Ok(FnosPage {
            total: items.len(),
            items: items.into_iter().skip(req.offset).take(200).collect(),
        })
    })
    .await??;
    if !paths::roots(&u.id, epoch).await?.contains_key(&root) {
        return Err(conflict("请在 fnOS 应用设置中添加允许访问的路径"));
    }
    recheck(&app, &u, epoch).await?;
    Ok(Json(page))
}

#[derive(Clone, Serialize, ToSchema)]
pub(super) struct FnosFile {
    pub name: String,
    pub folder: String,
    pub size: u64,
    pub kind: String,
    pub format: String,
    #[serde(skip)]
    pub source: FnosRef,
    #[serde(skip)]
    pub stamp: String,
}
pub(super) struct Scan {
    pub owner: String,
    pub epoch: i64,
    pub expires: i64,
    pub items: Vec<FnosFile>,
    pub skipped: usize,
    unreadable: usize,
}
#[derive(Deserialize, ToSchema)]
pub(super) struct FnosSelection {
    items: Vec<FnosRef>,
}
#[derive(Serialize, ToSchema)]
pub(super) struct FnosPreview {
    id: String,
    total: usize,
    skipped: usize,
    unreadable: usize,
    items: Vec<FnosFile>,
}
impl Scan {
    fn page(&self, id: String, offset: usize) -> Json<FnosPreview> {
        Json(FnosPreview {
            id,
            total: self.items.len(),
            skipped: self.skipped,
            unreadable: self.unreadable,
            items: self.items.iter().skip(offset).take(1000).cloned().collect(),
        })
    }
}
pub(super) fn get(app: &App, u: &User, epoch: i64, id: &str) -> Result<Arc<Scan>> {
    app.fnos
        .scans
        .lock()
        .unwrap()
        .get(id)
        .filter(|s| s.owner == u.id && s.epoch == epoch && s.expires > now())
        .cloned()
        .ok_or_else(|| super::super::unavailable("扫描结果已失效，请重新选择目录并扫描"))
}
fn collect(
    paths: &Roots,
    stack: &mut Vec<(FnosRef, String)>,
    seen: &mut HashSet<(u64, u64)>,
    scan: &mut Scan,
    stop: &tokio_util::sync::CancellationToken,
) -> Result<()> {
    for _ in 0..256 {
        let Some((source, folder)) = stack.pop() else {
            break;
        };
        if stop.is_cancelled() {
            return Err(missing());
        }
        if !paths.contains_key(&source.root) {
            return Err(crate::http::error::denied());
        }
        let Ok(file) = source.open(paths) else {
            scan.unreadable += 1;
            scan.skipped += 1;
            continue;
        };
        let Ok(m) = file.metadata() else {
            scan.unreadable += 1;
            scan.skipped += 1;
            continue;
        };
        #[cfg(unix)]
        use std::os::unix::fs::MetadataExt;
        #[cfg(windows)]
        let _ = &seen;
        #[cfg(unix)]
        if !seen.insert((m.dev(), m.ino())) {
            continue;
        }
        let name = if source.path.is_empty() {
            paths::directory_name(&paths[&source.root])
        } else {
            paths::directory_name(source.path.as_ref())
        };
        if m.is_dir() {
            let path = if folder.is_empty() {
                name
            } else {
                format!("{folder}/{name}")
            };
            let Ok(children) = source.list(&file) else {
                scan.unreadable += 1;
                scan.skipped += 1;
                continue;
            };
            stack.extend(children.into_iter().rev().map(|e| (e.source, path.clone())));
            continue;
        }
        let mut bytes = Vec::new();
        if file.take(4096).read_to_end(&mut bytes).is_err() {
            scan.unreadable += 1;
            scan.skipped += 1;
            continue;
        }
        if crate::gallery::title(&name).is_err() {
            scan.skipped += 1;
            continue;
        }
        let Some((kind, mime)) = super::super::upload::detect(&bytes) else {
            scan.skipped += 1;
            continue;
        };
        let format = match mime {
            "video/x-matroska" => "MKV".into(),
            "video/quicktime" => "MOV".into(),
            "video/webm" => "WebM".into(),
            _ => mime.split('/').next_back().unwrap_or(mime).to_uppercase(),
        };
        scan.items.push(FnosFile {
            name,
            folder,
            kind: kind.to_owned(),
            format,
            source,
            size: m.len(),
            stamp: paths::stamp(&m),
        });
    }
    Ok(())
}
#[utoipa::path(post,path="/fnos/scans",operation_id="scanFnos",request_body=FnosSelection,responses((status=200,body=FnosPreview)))]
pub(super) async fn scan(
    State(app): State<App>,
    u: User,
    Json(mut selection): Json<FnosSelection>,
) -> Result<Json<FnosPreview>> {
    let epoch = access(&app, &u).await?;
    if selection.items.is_empty() {
        return Err(bad("请求参数无效"));
    }
    let _permit = app
        .fnos
        .scanning
        .try_acquire()
        .map_err(|_| conflict("请稍后重试"))?;
    let stop = {
        let _gate = app.gate.lock().await;
        recheck(&app, &u, epoch).await?;
        app.fnos.token(&u.id).child_token()
    };
    let _cleanup = stop.clone().drop_guard();
    selection.items.sort_by_key(|s| s.path.len());
    let stack = selection
        .items
        .into_iter()
        .rev()
        .map(|r| (r, String::new()))
        .collect::<Vec<_>>();
    let mut state = (
        stack,
        HashSet::new(),
        Scan {
            owner: u.id.clone(),
            epoch,
            expires: 0,
            items: vec![],
            skipped: 0,
            unreadable: 0,
        },
    );
    while !state.0.is_empty() {
        u.check()?;
        let roots = paths::roots(&u.id, epoch).await?;
        let cancel = stop.clone();
        let guard = app.fnos.reads.clone().read_owned().await;
        state = tokio::task::spawn_blocking(move || -> Result<_> {
            let _guard = guard;
            collect(&roots, &mut state.0, &mut state.1, &mut state.2, &cancel)?;
            Ok(state)
        })
        .await??;
    }
    let mut s = state.2;
    if s.items.is_empty() && s.unreadable > 0 {
        return Err(conflict("请在 fnOS 应用设置中添加允许访问的路径"));
    }
    let roots = paths::roots(&u.id, epoch).await?;
    if s.items.iter().any(|i| !roots.contains_key(&i.source.root)) {
        return Err(conflict("请在 fnOS 应用设置中添加允许访问的路径"));
    }
    recheck(&app, &u, epoch).await?;
    s.expires = now() + 3600;
    let id = id();
    let page = s.page(id.clone(), 0);
    let mut scans = app.fnos.scans.lock().unwrap();
    scans.retain(|_, s| s.expires > now());
    if scans.values().filter(|s| s.owner == u.id).count() >= 8 {
        return Err(conflict("请稍后重试"));
    }
    scans.insert(id, Arc::new(s));
    Ok(page)
}
#[derive(Default, Deserialize)]
pub(super) struct Offset {
    #[serde(default)]
    pub offset: usize,
}
#[utoipa::path(get,path="/fnos/scans/{id}",operation_id="readFnosScan",params(("id"=String,Path),("offset"=usize,Query)),responses((status=200,body=FnosPreview)))]
pub(super) async fn read(
    State(app): State<App>,
    u: User,
    Path(id): Path<String>,
    Query(q): Query<Offset>,
) -> Result<Json<FnosPreview>> {
    let epoch = access(&app, &u).await?;
    let scan = get(&app, &u, epoch, &id)?;
    let roots = paths::roots(&u.id, epoch).await?;
    if scan
        .items
        .iter()
        .skip(q.offset)
        .take(1000)
        .any(|i| !roots.contains_key(&i.source.root))
    {
        return Err(super::super::unavailable(
            "请在 fnOS 应用设置中添加允许访问的路径",
        ));
    }
    recheck(&app, &u, epoch).await?;
    Ok(scan.page(id, q.offset))
}
#[utoipa::path(delete,path="/fnos/scans/{id}",operation_id="cancelFnosScan",params(("id"=String,Path)),responses((status=200,body=Success)))]
pub(super) async fn cancel(State(app): State<App>, u: User, Path(id): Path<String>) -> Reply {
    let epoch = access(&app, &u).await?;
    get(&app, &u, epoch, &id)?;
    app.fnos.scans.lock().unwrap().remove(&id);
    ok()
}
