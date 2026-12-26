use super::{OrganizeCount, OrganizeMetadata, OrganizePreview, OrganizeRequest, digest};
use crate::{
    auth::User,
    collections::credits::{self, CreditInput},
    gallery::title,
    http::error::{Result, bad, conflict},
    studios,
};
use base64::Engine;
use serde::Serialize;
use sqlx::Row;
use std::collections::HashSet;
use utoipa::ToSchema;

#[derive(Clone, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub(in crate::collections) struct OrganizeInfo {
    pub(super) title: String,
    pub(super) creators: Vec<String>,
    pub(super) issue: u32,
    pub(super) studio: Option<String>,
    pub(super) category: Option<String>,
    pub(super) cover: Option<String>,
    pub(super) tags: Vec<String>,
}

#[derive(Serialize)]
struct Album {
    id: String,
    info: OrganizeInfo,
    revision: i64,
    order: String,
    studio: Option<String>,
    creator_ids: Vec<String>,
    grants: Vec<(String, String, String)>,
    items: Vec<String>,
}
impl Album {
    fn count(&self, after: usize, removes_cover: bool) -> Result<OrganizeCount> {
        Ok(OrganizeCount {
            snapshot: super::B64.encode(digest(self)?),
            id: Some(self.id.clone()),
            title: self.info.title.clone(),
            creators: self.info.creators.clone(),
            before: self.items.len(),
            after,
            recipients: self.grants.len(),
            removes_cover,
        })
    }
}

pub(super) struct Plan {
    pub view: OrganizePreview,
    pub shape: Vec<u8>,
    pub additions: Vec<String>,
}

// Read members in the same effective order as downloads and gallery detail.
// A pending append may exist before any collection_items row is reserved.
async fn read(tx: &mut sqlx::SqliteConnection, owner: &str, id: &str) -> Result<Album> {
    let row=sqlx::query("SELECT c.title,c.cover,c.issue,c.studio,c.category,c.revision,s.name studio_name,
        CASE WHEN c.order_mode='global' AND l.presentation IN ('comic','periodical') THEN 'series'
             WHEN c.order_mode='global' THEN (SELECT video_position FROM settings) ELSE c.order_mode END ordering
        FROM collections c JOIN collection_layout l ON l.id=c.id
        LEFT JOIN studios s ON s.id=c.studio AND s.owner=c.owner WHERE c.id=? AND c.owner=?")
        .bind(id).bind(owner).fetch_one(&mut *tx).await?;
    let order: String = row.get("ordering");
    let pending: bool = sqlx::query_scalar(
        "SELECT EXISTS(
        SELECT 1 FROM collection_items WHERE collection=?1 AND media_class<0
        UNION ALL SELECT 1 FROM imports b JOIN assets a ON a.batch=b.id
          WHERE b.owner=?2 AND b.state='open' AND a.grouping GLOB 'existing:*' AND a.grouping='existing:'||?1
        UNION ALL SELECT 1 FROM fnos_groups g JOIN fnos_items f ON g.task=f.task
          WHERE g.collection=?1 AND f.submitted=0)",
    )
    .bind(id)
    .bind(owner)
    .fetch_one(&mut *tx)
    .await?;
    if pending {
        return Err(conflict(
            "作品集还有未完成的导入，请先在处理任务中完成或放弃",
        ));
    }
    let items=sqlx::query_scalar("SELECT i.asset FROM collection_items i CROSS JOIN assets a ON a.id=i.asset
        WHERE i.collection=?1 AND a.owner=?2 AND a.visible=1 ORDER BY
        CASE WHEN ?3 IN ('first','last') THEN (a.kind='video')=(?3='last') ELSE 0 END,
        CASE WHEN ?3='manual' THEN i.position WHEN ?3='series' THEN i.series_position ELSE i.original_position END,i.asset")
        .bind(id).bind(owner).bind(&order).fetch_all(&mut *tx).await?;
    let tags = sqlx::query_scalar(
        "SELECT name FROM tags WHERE kind='collection' AND owner=? AND target=? ORDER BY name",
    )
    .bind(owner)
    .bind(id)
    .fetch_all(&mut *tx)
    .await?;
    let grants = sqlx::query_as("SELECT s.id,s.recipient,u.username FROM shares s JOIN users u ON u.id=s.recipient WHERE s.collection=? ORDER BY s.id")
        .bind(id)
        .fetch_all(&mut *tx)
        .await?;
    let (creator_ids, creators) = credits::read(tx, id)
        .await?
        .into_iter()
        .map(|c| (c.id, c.name))
        .unzip();
    let info = OrganizeInfo {
        title: row.get("title"),
        creators,
        issue: row.get("issue"),
        cover: row.get("cover"),
        category: row.get("category"),
        studio: row.get("studio_name"),
        tags,
    };
    Ok(Album {
        id: id.to_owned(),
        revision: row.get("revision"),
        order,
        grants,
        creator_ids,
        studio: row.get("studio"),
        items,
        info,
    })
}

async fn edit(
    tx: &mut sqlx::SqliteConnection,
    owner: &str,
    info: &mut OrganizeInfo,
    m: &OrganizeMetadata,
) -> Result<()> {
    info.title = title(&m.title)?.to_owned();
    info.issue = m.issue;
    if let Some(cover) = &m.cover {
        info.cover.clone_from(cover);
    }
    if m.studio_id.is_some() && m.studio.is_some() {
        return Err(bad("请求参数无效"));
    }
    if let Some(id) = &m.studio_id {
        info.studio = match id {
            Some(id) => Some(
                sqlx::query_scalar("SELECT name FROM studios WHERE owner=? AND id=?")
                    .bind(owner)
                    .bind(id)
                    .fetch_one(&mut *tx)
                    .await?,
            ),
            None => None,
        };
    } else if let Some(name) = &m.studio {
        studios::validate(tx, owner, None, name.as_deref()).await?;
        info.studio = match name {
            Some(name) => Some(
                sqlx::query_scalar("SELECT name FROM studios WHERE owner=? AND name=?")
                    .bind(owner)
                    .bind(name.trim())
                    .fetch_optional(&mut *tx)
                    .await?
                    .unwrap_or_else(|| name.trim().to_owned()),
            ),
            None => None,
        };
    }
    info.creators.clear();
    let mut seen = HashSet::new();
    for c in &m.creators {
        let name = match c.pin(tx, owner).await? {
            CreditInput::Existing { id } => {
                sqlx::query_scalar("SELECT name FROM creators WHERE owner=? AND id=?")
                    .bind(owner)
                    .bind(id)
                    .fetch_one(&mut *tx)
                    .await?
            }
            CreditInput::Name(n) => n,
        };
        if !seen.insert(name.to_ascii_lowercase()) {
            return Err(bad("创作者不能重复"));
        }
        info.creators.push(name);
    }
    Ok(())
}

fn distinct(ids: &[String]) -> Result<HashSet<&str>> {
    let set: HashSet<_> = ids.iter().map(String::as_str).collect();
    if set.is_empty() || set.len() != ids.len() || set.contains("") {
        return Err(bad("请求参数无效"));
    }
    Ok(set)
}

// Keep the source display order, even for a reversed or non-contiguous UI
// selection. Duplicate counts include overlaps between different sources.
#[derive(Default)]
struct Membership<'a> {
    members: HashSet<&'a str>,
    additions: Vec<String>,
    overlaps: usize,
}
impl<'a> Membership<'a> {
    fn include(&mut self, items: &'a [String], selected: Option<&HashSet<&str>>) -> Result<usize> {
        let mut count = 0;
        for item in items {
            if selected.is_some_and(|s| !s.contains(item.as_str())) {
                continue;
            }
            count += 1;
            if self.members.insert(item) {
                self.additions.push(item.clone());
            } else {
                self.overlaps += 1;
            }
        }
        if selected.is_some_and(|s| count != s.len()) {
            return Err(conflict("作品集已变更，请刷新"));
        }
        Ok(count)
    }
}

pub(super) async fn build(
    tx: &mut sqlx::SqliteConnection,
    u: &User,
    req: &OrganizeRequest,
) -> Result<Plan> {
    use OrganizeRequest::*;
    let (ids, target, selected, keep) = match req {
        Merge {
            source_ids,
            target_id,
            ..
        } => (source_ids.as_slice(), Some(target_id), None, false),
        Move {
            source_id,
            target_id,
            asset_ids,
            keep_source,
        } => (
            std::slice::from_ref(source_id),
            Some(target_id),
            Some(distinct(asset_ids)?),
            *keep_source,
        ),
        Split {
            source_id,
            asset_ids,
            keep_source,
            ..
        } => (
            std::slice::from_ref(source_id),
            None,
            Some(distinct(asset_ids)?),
            *keep_source,
        ),
    };
    let sources = distinct(ids)?;
    if target.is_some_and(|id| sources.contains(id.as_str())) {
        return Err(bad("请求参数无效"));
    }
    let mut albums = Vec::new();
    for id in ids {
        albums.push(read(tx, &u.id, id).await?)
    }
    let dest = if let Some(id) = target {
        Some(read(tx, &u.id, id).await?)
    } else {
        None
    };
    let mut info = if let Some(d) = &dest {
        d.info.clone()
    } else if let Split { new_collection, .. } = req {
        OrganizeInfo {
            title: title(&new_collection.title)?.to_owned(),
            creators: vec![],
            issue: 0,
            studio: None,
            category: albums[0].info.category.clone(),
            cover: None,
            tags: vec![],
        }
    } else {
        return Err(bad("请求参数无效"));
    };
    let mut tags: HashSet<_> = info.tags.iter().map(|s| s.to_ascii_lowercase()).collect();
    let mut membership = Membership::default();
    if let Some(d) = &dest {
        membership
            .members
            .extend(d.items.iter().map(String::as_str));
    }
    let mut counts = vec![];
    let mut removed_collection_ids = vec![];
    for a in &albums {
        let n = membership.include(&a.items, selected.as_ref())?;
        if selected.is_none() {
            removed_collection_ids.push(a.id.clone());
            for name in &a.info.tags {
                if tags.insert(name.to_ascii_lowercase()) {
                    info.tags.push(name.clone())
                }
            }
        }
        counts.push(
            a.count(
                a.items.len() - if keep { 0 } else { n },
                !keep
                    && a.info
                        .cover
                        .as_ref()
                        .is_some_and(|c| selected.as_ref().is_none_or(|s| s.contains(c.as_str()))),
            )?,
        );
    }
    if info.tags.len() > 100 {
        return Err(bad("最多添加 100 个标签"));
    }
    if let Merge {
        metadata: Some(m), ..
    } = req
    {
        edit(tx, &u.id, &mut info, m).await?
    }
    let Membership {
        members,
        additions,
        overlaps: overlap_count,
    } = membership;
    if info.cover.as_deref().is_some_and(|c| !members.contains(c)) {
        return Err(bad("请求参数无效"));
    }
    let last = if let Some(d) = &dest {
        d.count(members.len(), false)?
    } else {
        OrganizeCount {
            id: None,
            snapshot: String::new(),
            title: info.title.clone(),
            creators: vec![],
            before: 0,
            after: members.len(),
            recipients: 0,
            removes_cover: false,
        }
    };
    let target_recipient_count = last.recipients;
    counts.push(last);
    // Each count includes a digest of the full original album, including
    // member order, grants and revision. Never sign just the displayed totals.
    let shape = digest(&(&u.id, req, &counts, &info))?;
    let target_recipients = dest
        .iter()
        .flat_map(|d| d.grants.iter().map(|g| g.2.clone()))
        .collect();
    let view = OrganizePreview {
        preview_token: String::new(),
        counts,
        added_count: additions.len(),
        overlap_count,
        removed_collection_ids,
        target_recipient_count,
        target_recipients,
        target: info,
    };
    Ok(Plan {
        view,
        shape,
        additions,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn merge_counts_each_repeated_membership_once() {
        let b = ["2".to_owned(), "3".to_owned()];
        let c = ["3".to_owned(), "4".to_owned()];
        let mut m = Membership::default();
        m.members.extend(["1", "2"]);
        m.include(&b, None).unwrap();
        m.include(&c, None).unwrap();
        assert_eq!(m.members.len(), 4);
        assert_eq!(m.additions, ["3", "4"]);
        assert_eq!(m.overlaps, 2);
    }
    #[test]
    fn selection_must_match_visible_items_and_keeps_display_order() {
        let items = ["z".to_owned(), "b".to_owned(), "a".to_owned()];
        let mut m = Membership::default();
        assert_eq!(
            m.include(&items, Some(&HashSet::from(["a", "z"]))).unwrap(),
            2
        );
        assert_eq!(m.additions, ["z", "a"]);
        assert!(
            m.include(&items, Some(&HashSet::from(["missing"])))
                .is_err()
        );
        assert!(distinct(&[]).is_err());
        assert!(distinct(&["a".to_owned(), "a".to_owned()]).is_err());
    }
}
