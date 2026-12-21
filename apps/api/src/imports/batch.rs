use super::settings::Processing;
use crate::auth::User;
use crate::collections::credits::CreditInput;
use crate::gallery;
use crate::http::error::{Reply, Success, bad, ok};
use crate::objects::discard;
use crate::state::{App, id, now};
use axum::Json;
use axum::extract::{Path, Query, State};
use serde::Deserialize;
use sqlx::Row;
use yo_crypto as crypto;

#[derive(serde::Serialize, utoipa::ToSchema)]
pub(super) struct Batch {
    pub(super) id: String,
    pub(super) items: Vec<String>,
    state: String,
}

#[derive(serde::Serialize, utoipa::ToSchema)]
pub(super) struct Incomplete {
    total: i64,
    items: Vec<PendingBatch>,
}

#[derive(serde::Serialize, utoipa::ToSchema)]
struct PendingBatch {
    processing: Processing,
    id: String,
    count: i64,
    recipients: i64,
    remaining: i64,
    missing: Vec<MissingFile>,
}

#[derive(serde::Serialize, utoipa::ToSchema)]
struct MissingFile {
    id: String,
    name: String,
}

#[derive(Clone, Deserialize, utoipa::ToSchema, Default)]
#[serde(rename_all = "camelCase")]
pub(super) struct CatalogInput {
    pub(super) category: Option<String>,
    pub(super) album_category: Option<String>,
    pub(super) key: Option<String>,
    pub(super) title: Option<String>,
    pub(super) author: Option<String>,
    pub(super) edition: Option<u32>,
    pub(super) publication_year: Option<u16>,
    pub(super) cover: Option<bool>,
    pub(super) manual: Option<bool>,
    pub(super) audience: Option<String>,
}
#[derive(Deserialize, utoipa::ToSchema)]
pub(super) struct Item {
    pub(super) catalog: Option<CatalogInput>,
    pub(super) name: String,
    pub(super) path: Option<String>,
    pub(super) kind: String,
    #[serde(default)]
    pub(super) group: String,
    #[serde(default)]
    pub(super) creator: String,
    pub(super) creators: Option<Vec<CreditInput>>,
    #[serde(rename = "studioId")]
    pub(super) studio_id: Option<String>,
    pub(super) studio: Option<String>,
    #[serde(default)]
    pub(super) issue: u32,
}

#[derive(Deserialize, utoipa::ToSchema)]
pub(super) struct Begin {
    pub(super) processing: Processing,
    pub(super) request: String,
    pub(super) title: Option<String>,
    pub(super) items: Vec<Item>,
}

fn batch_title(value: Option<&str>) -> Option<String> {
    let value: String = value?.chars().filter(|c| !c.is_control()).collect();
    let value = value.trim();
    if value.is_empty() {
        return None;
    }
    let mut end = value.len().min(500);
    while !value.is_char_boundary(end) {
        end -= 1;
    }
    let value = value[..end].trim_end();
    (!value.is_empty()).then(|| value.to_owned())
}

fn asset_path(value: Option<&str>, name: &str) -> String {
    let value: String = value
        .unwrap_or(name)
        .chars()
        .filter(|c| !c.is_control())
        .collect();
    let value = value.trim();
    if value.is_empty() {
        return name.to_owned();
    }
    let mut end = value.len().min(4096);
    while !value.is_char_boundary(end) {
        end -= 1;
    }
    let value = value[..end].trim_end();
    if value.is_empty() {
        name.to_owned()
    } else {
        value.to_owned()
    }
}

#[utoipa::path(
    post,
    path = "/imports",
    operation_id = "beginImport",
    request_body = Begin,
    responses((status = 200, body = Batch))
)]
pub(super) async fn begin(State(app): State<App>, u: User, Json(req): Json<Begin>) -> Reply<Batch> {
    let mut tx = app.transaction().await?;
    let batch = prepare(&mut tx, &u, req, None).await?;
    tx.commit().await?;
    Ok(Json(batch))
}
pub(super) async fn prepare(
    tx: &mut crate::state::Tx<'_>,
    u: &User,
    req: Begin,
    task: Option<&str>,
) -> crate::http::error::Result<Batch> {
    if req.request.is_empty()
        || req.request.len() > 100
        || req.items.is_empty()
        || req.items.len() > 5000
    {
        return Err(bad("批次需包含 1 到 5000 项"));
    }
    let mut settings = req.processing;
    settings.validate()?;
    if !req.items.iter().any(|i| i.kind == "image") {
        settings.image = None;
    }
    if !req.items.iter().any(|i| i.kind == "video") {
        settings.video = None;
    }

    u.check()?;
    let existing = sqlx::query(
        "SELECT id,state FROM imports WHERE owner=? AND request=? AND fnos_task IS NULL",
    )
    .bind(&u.id)
    .bind(&req.request)
    .fetch_optional(&mut **tx)
    .await?;
    if let Some(r) = existing {
        let batch: &str = r.get("id");
        let items = sqlx::query_scalar::<_, String>(
            "SELECT id FROM assets WHERE batch=? ORDER BY position",
        )
        .bind(batch)
        .fetch_all(&mut **tx)
        .await?;
        return Ok(Batch {
            id: batch.to_owned(),
            items,
            state: r.get("state"),
        });
    }
    let batch = id();
    let title = batch_title(req.title.as_deref());
    sqlx::query("UPDATE import_clock SET revision=revision+1")
        .execute(&mut **tx)
        .await?;
    sqlx::query("INSERT INTO imports(id,owner,request,created,processing,fnos_task,revision,title) SELECT ?,?,?,?,?,?,revision,? FROM import_clock")
        .bind(&batch)
        .bind(&u.id)
        .bind(req.request)
        .bind(now())
        .bind(settings.encode()?)
        .bind(task)
        .bind(title)
        .execute(&mut **tx)
        .await?;
    let mut items = Vec::new();
    let mut studios = std::collections::HashMap::new();
    let mut people = std::collections::HashMap::new();
    for (i, item) in req.items.iter().enumerate() {
        let a = id();
        let name = gallery::title(&item.name)?;
        if name.contains(['/', '\\']) || !matches!(item.kind.as_str(), "image" | "video" | "pdf") {
            return Err(bad("请上传图片、视频或 PDF"));
        }
        if let Some(cid) = item.group.strip_prefix("existing:") {
            sqlx::query("SELECT id FROM collections WHERE owner=? AND id=?")
                .bind(&u.id)
                .bind(cid)
                .fetch_optional(&mut **tx)
                .await?
                .ok_or_else(|| super::unavailable("所选作品集不可用，请重新选择"))?;
        } else if !item.group.is_empty() {
            let name = item
                .group
                .strip_prefix("new:")
                .ok_or_else(|| bad("请求参数无效"))?;
            gallery::title(name)?;
        }
        let meta = item.catalog.clone().unwrap_or_default();
        crate::collections::categories::validate(tx, &u.id, meta.category.as_deref())
            .await
            .map_err(super::explain_missing("所选分类不可用，请重新选择"))?;
        crate::collections::categories::validate(tx, &u.id, meta.album_category.as_deref())
            .await
            .map_err(super::explain_missing("所选分类不可用，请重新选择"))?;
        if meta
            .publication_year
            .is_some_and(|v| !(1..=9999).contains(&v))
            || meta.edition == Some(0)
            || meta.key.as_ref().is_some_and(|v| v.len() > 128)
            || meta
                .author
                .as_ref()
                .is_some_and(|v| v.len() > 500 || v.chars().any(char::is_control))
            || meta.audience.as_ref().is_some_and(|v| v.len() > 64)
        {
            return Err(bad("请求参数无效"));
        }
        let legacy;
        let requested = match &item.creators {
            Some(_) if !item.creator.trim().is_empty() => return Err(bad("请求参数无效")),
            Some(inputs) => inputs.as_slice(),
            None => {
                legacy = crate::collections::credits::names(&item.creator);
                &legacy
            }
        };
        if !requested.is_empty() && !item.group.starts_with("new:") {
            return Err(bad("只有新建作品集能指定创作者"));
        }
        let mut inputs = Vec::with_capacity(requested.len());
        let mut unique = std::collections::HashSet::new();
        for input in requested {
            let key = input.key();
            if let std::collections::hash_map::Entry::Vacant(e) = people.entry(key.clone()) {
                e.insert(
                    input
                        .pin(tx, &u.id)
                        .await
                        .map_err(super::explain_missing("所选创作者不可用，请重新选择"))?,
                );
            }
            let pinned = &people[&key];
            if !unique.insert(pinned.key()) {
                return Err(bad("创作者不能重复"));
            }
            inputs.push(pinned.clone());
        }
        let credits =
            (!inputs.is_empty()).then(|| serde_json::to_string(&inputs).expect("credit list"));
        let studio_name = item.studio.as_deref().map(str::trim);
        let input = (item.studio_id.as_deref(), studio_name);
        if (input != (None, None) || item.issue != 0) && !item.group.starts_with("new:") {
            return Err(bad("请求参数无效"));
        }
        // Pin existing names to their IDs before upload, even if renamed before commit.
        // Leave new names pending so an aborted batch creates no studios.
        if let std::collections::hash_map::Entry::Vacant(entry) = studios.entry(input) {
            crate::studios::validate(tx, &u.id, input.0, studio_name)
                .await
                .map_err(super::explain_missing("所选厂牌不可用，请重新选择"))?;
            let sid = if let Some(name) = studio_name {
                sqlx::query_scalar::<_, String>("SELECT id FROM studios WHERE owner=? AND name=?")
                    .bind(&u.id)
                    .bind(name)
                    .fetch_optional(&mut **tx)
                    .await?
            } else {
                item.studio_id.clone()
            };
            entry.insert(sid);
        }
        let studio_id = studios[&input].as_deref();
        let key = if u.encrypted {
            Some(crypto::seal(
                u.master()?,
                &format!("asset/{a}"),
                &*crypto::random(),
            )?)
        } else {
            None
        };
        sqlx::query(
            "INSERT INTO assets(id,owner,batch,name,title,kind,grouping,position,wrapped,created,
             pending_creators,pending_studio_id,pending_studio,pending_issue,category,pending_album_category,pending_key,pending_cover,pending_audience,author,edition,publication_year,pending_manual,path)
             VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,nullif(?,''),nullif(?,''),?,?,?,?,?,?,?,?)",
        )
        .bind(&a)
        .bind(&u.id)
        .bind(&batch)
        .bind(name)
        .bind(gallery::title(meta.title.as_deref().unwrap_or(name))?)
        .bind(&item.kind)
        .bind(&item.group)
        .bind(i as i64)
        .bind(key)
        .bind(now())
        .bind(credits)
        .bind(studio_id)
        .bind(studio_name.filter(|_| studio_id.is_none()))
        .bind(item.issue)
        .bind(meta.category).bind(meta.album_category).bind(meta.key).bind(meta.cover.unwrap_or(false)).bind(meta.audience)
        .bind(meta.author.unwrap_or_default().trim()).bind(meta.edition).bind(meta.publication_year).bind(meta.manual.unwrap_or(false))
        .bind(asset_path(item.path.as_deref(), name))
        .execute(&mut **tx)
        .await?;
        items.push(a)
    }
    Ok(Batch {
        id: batch,
        items,
        state: "open".into(),
    })
}

#[utoipa::path(
    delete,
    path = "/imports/{batch}",
    operation_id = "abortImport",
    params(("batch" = String, Path)),
    responses((status = 200, body = Success))
)]
pub(super) async fn abort(State(app): State<App>, u: User, Path(batch): Path<String>) -> Reply {
    let mut tx = app.transaction().await?;
    u.check()?;
    sqlx::query(
        "SELECT id FROM imports WHERE id=? AND owner=? AND state='open' AND fnos_task IS NULL",
    )
    .bind(&batch)
    .bind(&u.id)
    .fetch_one(&mut *tx)
    .await?;
    let objects=sqlx::query_scalar::<_,String>("SELECT v.id FROM variants v JOIN assets a ON v.asset=a.id WHERE a.batch=? AND a.owner=? AND a.visible=0").bind(&batch).bind(&u.id).fetch_all(&mut *tx).await?;
    for v in &objects {
        sqlx::query("INSERT INTO staging VALUES(?)")
            .bind(v)
            .execute(&mut *tx)
            .await?;
    }
    sqlx::query("DELETE FROM assets WHERE batch=? AND owner=? AND visible=0")
        .bind(&batch)
        .bind(&u.id)
        .execute(&mut *tx)
        .await?;
    sqlx::query("DELETE FROM imports WHERE owner=? AND fnos_task IS NULL AND state='open' AND id=? RETURNING id")
        .bind(&u.id)
        .bind(&batch)
        .fetch_one(&mut *tx)
        .await?;
    tx.commit().await?;
    for v in objects {
        discard(&app, &v).await?
    }
    ok()
}

#[derive(Default, Deserialize)]
#[serde(default)]
pub(super) struct ImportPage {
    offset: u32,
    missing_offset: u32,
}

#[utoipa::path(
    get,
    path = "/imports",
    operation_id = "listImports",
    params(("offset" = Option<u32>, Query), ("missing_offset" = Option<u32>, Query)),
    responses((status = 200, body = Incomplete))
)]
pub(super) async fn incomplete(
    State(app): State<App>,
    u: User,
    Query(page): Query<ImportPage>,
) -> Reply<Incomplete> {
    let mut tx = app.db.begin().await?;
    let total = sqlx::query_scalar(
        "SELECT count(*) FROM imports WHERE owner=? AND fnos_task IS NULL AND state='open'",
    )
    .bind(&u.id)
    .fetch_one(&mut *tx)
    .await?;
    let rows=sqlx::query("SELECT i.id,i.processing,count(a.id) n,sum(a.original_size IS NULL) remaining,
        (SELECT count(DISTINCT s.recipient) FROM assets t JOIN shares s ON s.collection=substr(t.grouping,10)
         JOIN collections c ON c.id=s.collection AND c.owner=i.owner
         WHERE t.batch=i.id AND t.grouping GLOB 'existing:*') recipients
        FROM (SELECT * FROM imports WHERE owner=? AND fnos_task IS NULL AND state='open' ORDER BY created DESC,id LIMIT 1 OFFSET ?) i
        JOIN assets a ON a.batch=i.id GROUP BY i.id ORDER BY i.created DESC,i.id")
        .bind(&u.id).bind(page.offset).fetch_all(&mut *tx).await?;
    let mut batches = Vec::new();
    for r in rows {
        let batch = r.get::<&str, _>("id");
        let missing=sqlx::query_as::<_,(String,String)>("SELECT id,name FROM assets WHERE batch=? AND owner=? AND original_size IS NULL ORDER BY position LIMIT 20 OFFSET ?").bind(batch).bind(&u.id).bind(page.missing_offset).fetch_all(&mut *tx).await?;
        batches.push(PendingBatch {
            id: batch.to_owned(),
            processing: Processing::decode(r.get("processing"))?,
            count: r.get("n"),
            recipients: r.get("recipients"),
            remaining: r.get("remaining"),
            missing: missing
                .into_iter()
                .map(|(id, name)| MissingFile { id, name })
                .collect(),
        });
    }
    tx.commit().await?;
    u.check()?;
    Ok(Json(Incomplete {
        total,
        items: batches,
    }))
}

#[cfg(test)]
mod tests {
    use super::{asset_path, batch_title};

    #[test]
    fn batch_title_trims_and_bounds_folder_names() {
        assert_eq!(batch_title(None), None);
        assert_eq!(batch_title(Some(" \n\t ")), None);
        assert_eq!(batch_title(Some(" 相册\n ")), Some("相册".into()));
        let long = "海".repeat(200);
        assert_eq!(batch_title(Some(&long)).unwrap().len(), 498);
    }

    #[test]
    fn asset_path_falls_back_to_filename() {
        assert_eq!(asset_path(None, "1.png"), "1.png");
        assert_eq!(asset_path(Some(" \n "), "1.png"), "1.png");
        assert_eq!(
            asset_path(Some("相册/sub/1.png"), "1.png"),
            "相册/sub/1.png"
        );
        assert_eq!(
            asset_path(Some("相册\n/sub/1.png"), "1.png"),
            "相册/sub/1.png"
        );
    }
}
