mod transfer;
pub(crate) use transfer::Backfill;
mod zip;

use crate::auth::User;
use crate::http::error::{Reply, Result, bad, conflict, missing};
use crate::state::{App, id, now};
use axum::{
    Json,
    extract::{Path, State},
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use sqlx::Row;
use std::collections::HashMap;
use utoipa_axum::{router::OpenApiRouter, routes};

pub(super) fn routes() -> OpenApiRouter<App> {
    OpenApiRouter::new()
        .routes(routes!(preview))
        .routes(routes!(create))
        .routes(routes!(transfer::download))
}

#[derive(Deserialize, utoipa::ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct DownloadSelection {
    grant: Option<String>,
    all: bool,
    items: Vec<String>,
}

#[derive(Deserialize, utoipa::ToSchema)]
#[serde(rename_all = "camelCase")]
struct DownloadConfirmation {
    selection: DownloadSelection,
    token: String,
    request: String,
}

#[derive(Serialize, utoipa::ToSchema)]
#[serde(rename_all = "camelCase")]
struct DownloadPreview {
    name: String,
    count: usize,
    bytes: u64,
    token: String,
    request: String,
}

#[derive(Serialize, utoipa::ToSchema)]
#[serde(untagged)]
enum DownloadTicket {
    /// Repeat the same confirmation to continue checksumming older files.
    Preparing {
        prepared: u64,
    },
    Ready {
        id: String,
        expires: i64,
    },
}

#[derive(Serialize, Deserialize)]
struct Entry {
    asset: String,
    version: String,
    name: String,
    size: u64,
    #[serde(skip)]
    crc: u32,
}

#[derive(Serialize, Deserialize)]
struct Manifest {
    name: String,
    files: Vec<Entry>,
}

fn clean(name: &str) -> String {
    let mut out = String::new();
    for c in name.chars() {
        if out.len() + c.len_utf8() > 180 {
            break;
        }
        out.push(
            if c.is_control()
                || r#"\/:*?"<>|"#.contains(c)
                || matches!(c,'\u{202a}'..='\u{202e}'|'\u{2066}'..='\u{2069}')
            {
                '-'
            } else {
                c
            },
        );
    }
    let title = out.trim_matches([' ', '.']);
    if title.is_empty() {
        "download".to_owned()
    } else {
        title.to_owned()
    }
}

fn filename(name: &str, mime: &str) -> String {
    let ext = match mime {
        "image/jpeg" => "jpg",
        "video/x-matroska" => "mkv",
        "video/quicktime" => "mov",
        _ => mime
            .split_once('/')
            .map(|(_, v)| v)
            .filter(|s| {
                !s.is_empty() && s.len() < 16 && s.bytes().all(|b| b.is_ascii_alphanumeric())
            })
            .unwrap_or("bin"),
    };
    let stem = name
        .rsplit_once('.')
        .filter(|(_, s)| {
            matches!(
                s.to_ascii_lowercase().as_str(),
                "png"
                    | "jpg"
                    | "jpeg"
                    | "gif"
                    | "bmp"
                    | "webp"
                    | "avif"
                    | "heic"
                    | "mov"
                    | "mp4"
                    | "m4v"
                    | "mkv"
                    | "webm"
                    | "pdf"
            )
        })
        .map_or(name, |(s, _)| s);
    format!("{}.{ext}", clean(stem))
}

fn changed() -> crate::http::error::Error {
    conflict("作品集已变更，请刷新")
}

// Keep membership, effective order, filenames, and sizes in one read snapshot.
async fn snapshot(
    tx: &mut sqlx::SqliteConnection,
    u: &User,
    cid: &str,
    selection: &DownloadSelection,
) -> Result<Manifest> {
    if selection.all != selection.items.is_empty() || (!selection.all && selection.grant.is_some())
    {
        return Err(bad("请选择要下载的作品"));
    }
    let (title,mode):(String,String)=sqlx::query_as(
        "SELECT title,CASE WHEN order_mode='global' AND (SELECT presentation FROM collection_layout WHERE id=?1) IN ('comic','periodical') THEN 'series' ELSE order_mode END FROM collections c WHERE id=?1 AND
        ((owner=?2 AND ?3 IS NULL) OR EXISTS(SELECT 1 FROM shares WHERE collection=c.id AND recipient=?2 AND id=?3))")
        .bind(cid).bind(&u.id).bind(&selection.grant).fetch_one(&mut *tx).await?;
    let rows=sqlx::query(
        "SELECT a.id, CASE WHEN ?3 IS NULL THEN a.name ELSE a.title END name,
            v.id version,v.mime,v.size FROM collection_items ci
         JOIN assets a ON ci.asset=a.id AND a.visible=1
         LEFT JOIN variants v ON v.asset=a.id AND v.verified=1 AND v.purpose='main'
         WHERE ci.collection=?1 ORDER BY
         CASE WHEN ?2='global' THEN (a.kind='video')=((SELECT video_position FROM settings)='last') ELSE 0 END,
         CASE WHEN ?2='series' THEN ci.series_position WHEN ?2='manual' THEN ci.position ELSE ci.original_position END,ci.asset")
        .bind(cid).bind(mode).bind(&selection.grant).fetch_all(&mut *tx).await?;
    let rows = if selection.all {
        rows
    } else {
        let mut map: HashMap<String, _> =
            rows.into_iter().map(|row| (row.get("id"), row)).collect();
        selection
            .items
            .iter()
            .map(|k| map.remove(k).ok_or_else(changed))
            .collect::<Result<Vec<_>>>()?
    };
    if rows.is_empty() {
        return Err(bad("请选择要下载的作品"));
    }
    let width = rows.len().to_string().len().max(3);
    let mut files = Vec::with_capacity(rows.len());
    for (i, row) in rows.iter().enumerate() {
        let version = row
            .get::<Option<String>, _>("version")
            .ok_or_else(missing)?;
        let name = filename(row.get("name"), row.get("mime"));
        files.push(Entry {
            asset: row.get("id"),
            version,
            name: format!("{:0width$}-{name}", i + 1),
            size: row.get::<i64, _>("size") as u64,
            crc: 0,
        });
    }
    let title = clean(&title);
    let name = if selection.all {
        format!("{title}.zip")
    } else {
        let suffix = crate::http::language::translated("已选{count}项")
            .unwrap_or("{count}")
            .replace("{count}", &files.len().to_string());
        format!("{title}-{suffix}.zip")
    };
    u.check()?;
    Ok(Manifest { name, files })
}

fn encode(m: &Manifest) -> Result<String> {
    serde_json::to_string(m).map_err(|_| missing())
}
fn token(m: &Manifest) -> Result<String> {
    Ok(format!("{:x}", Sha256::digest(encode(m)?)))
}

#[utoipa::path(post,path="/collections/{id}/downloads/preview",operation_id="previewCollectionDownload",
 params(("id"=String,Path)),request_body=DownloadSelection,responses((status=200,body=DownloadPreview)))]
async fn preview(
    State(app): State<App>,
    u: User,
    Path(cid): Path<String>,
    Json(s): Json<DownloadSelection>,
) -> Reply<DownloadPreview> {
    let mut tx = app.db.begin().await?;
    let m = snapshot(&mut tx, &u, &cid, &s).await?;
    tx.commit().await?;
    let bytes = m
        .files
        .iter()
        .try_fold(0u64, |n, f| n.checked_add(f.size))
        .ok_or_else(|| bad("文件大小无效"))?;
    Ok(Json(DownloadPreview {
        token: token(&m)?,
        count: m.files.len(),
        name: m.name,
        bytes,
        request: id(),
    }))
}

#[utoipa::path(post,path="/collections/{id}/downloads",operation_id="createCollectionDownload",
 params(("id"=String,Path)),request_body=DownloadConfirmation,responses((status=200,body=DownloadTicket)))]
async fn create(
    State(app): State<App>,
    u: User,
    Path(cid): Path<String>,
    Json(c): Json<DownloadConfirmation>,
) -> Reply<DownloadTicket> {
    if uuid::Uuid::parse_str(&c.request).is_err() {
        return Err(bad("请刷新页面后重试"));
    }
    let mut tx = app.db.begin().await?;
    let m = snapshot(&mut tx, &u, &cid, &c.selection).await?;
    tx.commit().await?;
    if token(&m)? != c.token {
        return Err(changed());
    }
    if let Some(prepared) =
        transfer::prepare(&app, &u, &cid, c.selection.grant.as_deref(), &m).await?
    {
        return Ok(Json(DownloadTicket::Preparing { prepared }));
    }
    let mut tx = app.transaction().await?;
    let current = snapshot(&mut tx, &u, &cid, &c.selection).await?;
    if token(&current)? != c.token {
        return Err(changed());
    }
    let data = encode(&current)?;
    sqlx::query(
        "INSERT INTO zip_downloads(id,account,collection,grant_id,request,manifest,expires)
        VALUES(?,?,?,?,?,?,?) ON CONFLICT(account,request) DO NOTHING",
    )
    .bind(id())
    .bind(&u.id)
    .bind(&cid)
    .bind(&c.selection.grant)
    .bind(&c.request)
    .bind(&data)
    .bind(now() + 86400)
    .execute(&mut *tx)
    .await?;
    let (id,expires):(String,i64)=sqlx::query_as("SELECT id,expires FROM zip_downloads WHERE account=? AND request=? AND collection=? AND grant_id IS ? AND manifest=? AND expires>?")
        .bind(&u.id).bind(&c.request).bind(&cid).bind(&c.selection.grant).bind(data).bind(now())
        .fetch_optional(&mut *tx).await?.ok_or_else(changed)?;
    u.check()?;
    tx.commit().await?;
    Ok(Json(DownloadTicket::Ready { id, expires }))
}
