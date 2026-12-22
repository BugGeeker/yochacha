use crate::auth::User;
use crate::gallery::{Card, item, tag_list};
use crate::http::error::{Result, bad};
use crate::state::App;
use axum::Json;
use axum::extract::{Query, State};
use serde::Deserialize;
use serde_json::json;
use sqlx::Row;
pub(crate) fn audience_key(value: &str) -> String {
    use sha2::{Digest, Sha256};
    format!("{:x}", Sha256::digest(value.as_bytes()))
}

#[derive(Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
pub(super) struct Filter {
    view: String,
    category: String,
    format: String,
    creator_id: String,
    studio_id: String,
    unassigned_studio: bool,
    issue: Option<u32>,
    query: String,
    tag_ids: String,
    include_collection_tags: bool,
    cursor: String,
}
// Keep the cursor and filters in each branch. Only the 49 selected rows
// need effective covers, item counts, media metadata and the full tag list.
const ASSETS: &str = "
 SELECT a.id,a.title,a.kind,a.author,a.created,NULL creator,0 issue,0 sort_issue,NULL studio,NULL studio_name
 FROM assets a
 WHERE a.owner=?1 AND a.visible=1 AND (a.created,a.id)<(?4,?5) AND ?6=''
 AND (?11='' OR a.kind=?11)
 AND (?10='' OR a.category=?10 OR (a.category IS NULL AND
    ((?10='none' AND NOT EXISTS(SELECT 1 FROM collection_items i JOIN collections c ON c.id=i.collection WHERE i.asset=a.id AND c.category IS NOT NULL))
    OR EXISTS(SELECT 1 FROM collection_items i JOIN collections c ON c.id=i.collection WHERE i.asset=a.id AND c.category=?10 AND c.owner=?1))))
 AND (?2='' OR instr(lower(a.title),lower(?2))>0 OR instr(lower(a.author),lower(?2))>0)
 AND (?3 IS NULL OR EXISTS (
    SELECT 1 FROM tags t WHERE t.owner=?1 AND t.target=a.id AND t.kind='asset'
      AND t.name IN (SELECT value FROM json_each(?3)))
 OR (?7 AND EXISTS (
    SELECT 1 FROM collection_items ci CROSS JOIN tags t
    WHERE ci.asset=a.id AND t.owner=?1 AND t.target=ci.collection AND t.kind='collection'
      AND t.name IN (SELECT value FROM json_each(?3)))))";

const COLLECTIONS: &str = "
 FROM collections c LEFT JOIN studios s ON s.id=c.studio AND s.owner=c.owner LEFT JOIN collection_creators first ON first.collection=c.id AND first.position=0
 LEFT JOIN creators p ON p.id=first.creator AND p.owner=c.owner
 WHERE c.owner=?1
 AND (?10='' OR coalesce(c.category,'none')=?10)
 AND (?11='' OR EXISTS(SELECT 1 FROM collection_items i JOIN assets a ON a.id=i.asset WHERE i.collection=c.id AND a.visible=1 AND a.kind=?11))
 AND (?2='' OR instr(lower(c.title),lower(?2))>0 OR EXISTS (
     SELECT 1 FROM collection_creators cc JOIN creators author ON author.id=cc.creator AND author.owner=c.owner
     WHERE cc.collection=c.id AND instr(lower(author.name),lower(?2))>0) OR instr(lower(s.name),lower(?2))>0)
 AND (?3 IS NULL OR EXISTS (
    SELECT 1 FROM tags t WHERE t.owner=?1 AND t.target=c.id AND t.kind='collection'
      AND t.name IN (SELECT value FROM json_each(?3))))";

fn cards_sql(assets: bool, q: &Filter, scoped: bool) -> String {
    // SQL fragments are constant. All user input is bound as parameters.
    let pick = if assets {
        format!("{ASSETS} ORDER BY a.created DESC,a.id DESC")
    } else if scoped {
        // Use direct equalities for the active indexes. Keep the same cursor
        // order for creator-only, studio-only and intersection views.
        let creator = if q.creator_id.is_empty() {
            ""
        } else {
            " AND c.id IN (SELECT collection FROM collection_creators WHERE creator=?6)"
        };
        let studio = if q.unassigned_studio {
            " AND c.studio IS NULL"
        } else if !q.studio_id.is_empty() {
            " AND c.studio=?8"
        } else {
            ""
        };
        let issue = if q.issue.is_some() {
            " AND c.issue=?9"
        } else {
            ""
        };
        format!("SELECT c.id,c.title,'collection' kind,p.name author,c.created,p.id AS creator,c.issue,c.issue sort_issue,c.studio,s.name studio_name
            {COLLECTIONS}{creator}{studio}{issue}
            AND (c.issue,c.created,c.id)<(?7,?4,?5)
            ORDER BY c.issue DESC,c.created DESC,c.id DESC")
    } else {
        format!(
            "{ASSETS} AND NOT EXISTS(SELECT 1 FROM collection_items WHERE asset=a.id)
            UNION ALL
            SELECT c.id,c.title,'collection',p.name,c.created,p.id AS creator,c.issue,0,c.studio,s.name
            {COLLECTIONS} AND (c.created,c.id)<(?4,?5)
            ORDER BY created DESC,id DESC"
        )
    };
    format!("WITH page AS MATERIALIZED ({pick} LIMIT 49),
    cards AS MATERIALIZED (
      SELECT page.*,CASE WHEN kind='collection' THEN
        (SELECT effective FROM collection_cards WHERE id=page.id) ELSE id END cover
      FROM page
    )
    SELECT d.*,CASE WHEN d.kind='collection' THEN (SELECT count(*) FROM collection_creators WHERE collection=d.id) END creator_count,
      CASE WHEN d.kind!='collection' THEN m.name END filename,
      CASE WHEN d.kind='collection' THEN (SELECT category FROM collections WHERE id=d.id) ELSE m.category END category,
      m.pdf_pages,m.publication_year,m.edition,m.width,m.height,m.duration,
      CASE WHEN d.kind='collection' THEN (
        SELECT count(*) FROM collection_items ci JOIN assets ready ON ready.id=ci.asset AND ready.visible=1
        WHERE ci.collection=d.id) ELSE 1 END n,
      v.id thumbnail,f.x fx,f.y fy,
      (SELECT id FROM variants WHERE asset=d.cover AND purpose='main' AND verified=1 AND mime LIKE 'image/%') main_image,
      CASE WHEN d.kind='collection' THEN NULL ELSE (
        SELECT json_group_array(json_array(c.id,c.title,c.revision) ORDER BY c.id)
          FROM collection_items i JOIN collections c ON c.id=i.collection
          WHERE i.asset=d.id AND c.owner=?1) END memberships,
      coalesce((SELECT group_concat(name) FROM tags WHERE owner=?1 AND target=d.id),'') tags
    FROM cards d LEFT JOIN assets m ON d.cover=m.id AND m.visible=1
    LEFT JOIN variants v ON v.asset=m.id AND v.purpose='thumb'
    LEFT JOIN cover_analysis f ON f.thumb=v.id
    ORDER BY d.sort_issue DESC,d.created DESC,d.id DESC")
}

#[utoipa::path(
    get,
    path = "/gallery",
    operation_id = "getGallery",
    params(
        ("view" = Option<String>, Query),("category"=Option<String>,Query),("format"=Option<String>,Query),
        ("creatorId" = Option<String>, Query),
        ("studioId" = Option<String>, Query),
        ("unassignedStudio" = Option<bool>, Query),
        ("issue" = Option<u32>, Query),
        ("query" = Option<String>, Query),
        ("tagIds" = Option<String>, Query),
        ("includeCollectionTags" = Option<bool>, Query),
        ("cursor" = Option<String>, Query)
    ),
    responses((status = 200, body = Page))
)]
pub(super) async fn gallery(
    State(app): State<App>,
    u: User,
    Query(q): Query<Filter>,
) -> Result<Json<Page>> {
    let page = read_page(&app.db, &u.id, &q).await?;
    u.check()?;
    Ok(Json(page))
}

async fn read_page(db: &sqlx::SqlitePool, owner: &str, q: &Filter) -> Result<Page> {
    let (issue, time, last) = if q.cursor.is_empty() {
        (i64::MAX, i64::MAX, "")
    } else {
        let invalid = || bad("分页位置无效");
        let (issue, cursor) = q.cursor.split_once(':').ok_or_else(invalid)?;
        let (time, last) = cursor.split_once('/').ok_or_else(invalid)?;
        if last.is_empty() || last.contains(['/', ':']) {
            return Err(invalid());
        }
        (
            issue.parse::<i64>().map_err(|_| invalid())?,
            time.parse::<i64>().map_err(|_| invalid())?,
            last,
        )
    };
    let tags = (!q.tag_ids.is_empty()).then(|| json!(tag_list(&q.tag_ids)).to_string());
    let assets = q.view == "assets";
    let studio = !q.studio_id.is_empty() || q.unassigned_studio;
    if (q.unassigned_studio && !q.studio_id.is_empty()) || (assets && (studio || q.issue.is_some()))
    {
        return Err(bad("请求参数无效"));
    }
    let scoped = !assets && (!q.creator_id.is_empty() || studio || q.issue.is_some());
    let sql = cards_sql(assets, q, scoped);
    let query = sqlx::query(sqlx::AssertSqlSafe(sql))
        .bind(owner)
        .bind(q.query.trim())
        .bind(tags)
        .bind(time)
        .bind(last)
        .bind(&q.creator_id);
    let query = if scoped {
        let query = query.bind(issue);
        if let Some(number) = q.issue {
            query.bind(&q.studio_id).bind(number)
        } else if !q.studio_id.is_empty() {
            query.bind(&q.studio_id).bind(0)
        } else {
            query.bind("").bind(0)
        }
    } else {
        query.bind(q.include_collection_tags).bind("").bind(0)
    };
    let rows = query
        .bind(&q.category)
        .bind(&q.format)
        .fetch_all(db)
        .await?;
    let next = (rows.len() > 48).then(|| {
        format!(
            "{}:{}/{}",
            rows[47].get::<i64, _>("sort_issue"),
            rows[47].get::<i64, _>("created"),
            rows[47].get::<String, _>("id")
        )
    });
    let tags = sqlx::query_scalar::<_, String>(
        "SELECT DISTINCT name FROM tags WHERE owner=? ORDER BY name",
    )
    .bind(owner)
    .fetch_all(db)
    .await?;
    // The profile header shows a global count. Only a multi-page intersection
    // needs an extra count; never scan the library again for a free-text search.
    let scope_count = if next.is_some()
        && q.cursor.is_empty()
        && !q.creator_id.is_empty()
        && studio
        && q.query.trim().is_empty()
        && q.tag_ids.is_empty()
        && q.category.is_empty()
        && q.format.is_empty()
        && q.issue.is_none()
    {
        Some(
            sqlx::query_scalar::<_, i64>(
                "SELECT count(*) FROM collections c JOIN collection_creators cc ON cc.collection=c.id WHERE c.owner=? AND c.studio IS ? AND cc.creator=?",
            )
            .bind(owner)
            .bind((!q.unassigned_studio).then_some(&q.studio_id))
            .bind(&q.creator_id)
            .fetch_one(db)
            .await?,
        )
    } else {
        None
    };
    Ok(Page {
        scope_count,
        items: rows.iter().take(48).map(|r| item(r, None)).collect(),
        next_cursor: next,
        tags,
    })
}

#[utoipa::path(
    get,
    path = "/collections",
    operation_id = "listCollections",
    responses((status = 200, body = Collections))
)]
pub(super) async fn list(State(app): State<App>, u: User) -> Result<Json<Collections>> {
    let rows = sqlx::query(
        "SELECT c.id,c.title,c.issue,c.category,c.studio,s.name studio_name,
         (SELECT group_concat(id,',' ORDER BY id) FROM shares WHERE collection=c.id) audience,
         (SELECT json_group_array(p.name ORDER BY cc.position) FROM collection_creators cc
          JOIN creators p ON p.id=cc.creator AND p.owner=c.owner WHERE cc.collection=c.id) names,
         (SELECT count(*) FROM shares WHERE collection=c.id) recipients
         FROM collections c LEFT JOIN studios s ON s.id=c.studio AND s.owner=c.owner
         WHERE c.owner=? ORDER BY c.created DESC",
    )
    .bind(&u.id)
    .fetch_all(&app.db)
    .await?;
    let mut items = Vec::with_capacity(rows.len());
    for r in rows {
        let names: Vec<String> =
            serde_json::from_str(r.get("names")).map_err(|e| sqlx::Error::Decode(Box::new(e)))?;
        items.push(Summary {
            id: r.get("id"),
            title: r.get("title"),
            author: names.first().cloned(),
            creator_names: (names.len() > 1).then_some(names),
            issue: r.get("issue"),
            studio_id: r.get("studio"),
            studio: r.get("studio_name"),
            recipients: r.get("recipients"),
            category: r.get("category"),
            audience: r.get::<Option<&str>, _>("audience").map(audience_key),
        });
    }
    u.check()?;
    Ok(Json(Collections { items }))
}

#[derive(serde::Serialize, utoipa::ToSchema)]
#[serde(rename_all = "camelCase")]
pub(super) struct Page {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) scope_count: Option<i64>,
    pub(super) items: Vec<Card>,
    #[schema(required)]
    pub(super) next_cursor: Option<String>,
    pub(super) tags: Vec<String>,
}

#[derive(serde::Serialize, utoipa::ToSchema)]
#[serde(rename_all = "camelCase")]
pub(super) struct Summary {
    studio_id: Option<String>,
    studio: Option<String>,
    id: String,
    title: String,
    #[schema(required)]
    author: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    creator_names: Option<Vec<String>>,
    issue: i64,
    recipients: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    category: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    audience: Option<String>,
}

#[derive(serde::Serialize, utoipa::ToSchema)]
pub(super) struct Collections {
    items: Vec<Summary>,
}

#[tokio::test]
async fn cursor_pages_preserve_ties_filters_and_collection_tags() {
    let db = sqlx::SqlitePool::connect("sqlite::memory:").await.unwrap();
    let mut tx = db.begin().await.unwrap();
    crate::db::migrations::migrate(&mut tx).await.unwrap();
    sqlx::raw_sql(
        "
        INSERT INTO users(id,username,hash,admin,first_login) VALUES('u','owner','',1,0);
        INSERT INTO imports(id,owner,request,created) VALUES('b','u','r',1);
        INSERT INTO creators(id,owner,name) VALUES('p','u','Author');
        WITH RECURSIVE seq(i) AS (VALUES(0) UNION ALL SELECT i+1 FROM seq WHERE i<100)
        INSERT INTO assets(id,owner,batch,name,title,kind,grouping,position,created,visible)
        SELECT printf('a%03d',i),'u','b','file','photo','image','',i,42,1 FROM seq;
        INSERT INTO collections(id,owner,title,created,issue)
        SELECT printf('c%03d',position),'u','album',42,position%2 FROM assets WHERE position<60;
        INSERT INTO collection_creators SELECT id,0,'p' FROM collections;
        INSERT INTO collection_items(collection,asset,position)
        SELECT printf('c%03d',position),id,0 FROM assets WHERE position<60;
        INSERT INTO tags VALUES('u','c000','collection','Travel'),('u','a100','asset','Travel');
    ",
    )
    .execute(&mut *tx)
    .await
    .unwrap();
    tx.commit().await.unwrap();

    for (view, creator, expected) in [
        ("assets", "", "SELECT id FROM assets ORDER BY id DESC"),
        (
            "",
            "",
            "SELECT id FROM collections UNION ALL SELECT id FROM assets WHERE position>=60 ORDER BY id DESC",
        ),
        (
            "",
            "p",
            "SELECT id FROM collections ORDER BY issue DESC,id DESC",
        ),
    ] {
        let mut q = Filter {
            view: view.into(),
            creator_id: creator.into(),
            ..Default::default()
        };
        let mut ids = Vec::new();
        loop {
            let page = read_page(&db, "u", &q).await.unwrap();
            ids.extend(page.items.into_iter().map(|item| item.id));
            assert!(ids.len() <= 101);
            let Some(cursor) = page.next_cursor else {
                break;
            };
            q.cursor = cursor;
        }
        assert_eq!(
            ids,
            sqlx::query_scalar::<_, String>(expected)
                .fetch_all(&db)
                .await
                .unwrap()
        );
    }
    let mut q = Filter {
        view: "assets".into(),
        tag_ids: "travel".into(),
        include_collection_tags: true,
        ..Default::default()
    };
    let page = read_page(&db, "u", &q).await.unwrap();
    assert_eq!(
        page.items.iter().map(|c| c.id.as_str()).collect::<Vec<_>>(),
        ["a100", "a000"]
    );
    q.view.clear();
    q.query = "author".into();
    let page = read_page(&db, "u", &q).await.unwrap();
    assert_eq!(page.items.len(), 1);
    assert_eq!(page.items[0].id, "c000");
    assert_eq!(page.items[0].count, 1);
    assert_eq!(page.items[0].cover.as_deref(), Some("a000"));
}
