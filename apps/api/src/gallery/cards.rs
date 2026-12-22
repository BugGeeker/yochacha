use sqlx::Row;
use sqlx::sqlite::SqliteRow;

pub(super) fn tag_list(v: &str) -> Vec<String> {
    v.split(',')
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
        .collect()
}

pub(super) fn focus(r: &SqliteRow) -> Option<[f64; 2]> {
    Some([
        r.try_get::<Option<f64>, _>("fx").ok()??,
        r.try_get::<Option<f64>, _>("fy").ok()??,
    ])
}

#[derive(serde::Serialize, utoipa::ToSchema)]
#[serde(rename_all = "camelCase")]
pub(super) struct Card {
    pub(super) id: String,
    pub(super) kind: Kind,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) pdf_pages: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) edition: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) publication_year: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) category: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) filename: Option<String>,
    pub(super) title: String,
    #[schema(required)]
    pub(super) author: Option<String>,
    pub(super) count: i64,
    #[schema(required)]
    pub(super) cover: Option<String>,
    #[schema(min_items = 2, max_items = 2)]
    pub(super) cover_focus: Option<[f64; 2]>,
    #[schema(required)]
    pub(super) thumbnail: Option<String>,
    pub(super) main_image: Option<String>,
    #[schema(required)]
    pub(super) width: Option<i64>,
    #[schema(required)]
    pub(super) height: Option<i64>,
    #[schema(required)]
    pub(super) duration: Option<f64>,
    #[schema(required)]
    pub(super) grant: Option<String>,
    pub(super) tags: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) collection_titles: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) membership_version: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) creator_id: Option<Option<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) creator_count: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) creators: Option<Vec<crate::collections::credits::Credit>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) studio_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) studio: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) issue: Option<i64>,
}

#[derive(serde::Serialize, utoipa::ToSchema, sqlx::Type)]
#[serde(rename_all = "lowercase")]
#[sqlx(type_name = "TEXT", rename_all = "lowercase")]
pub(super) enum Kind {
    Image,
    Video,
    Pdf,
    Collection,
}

#[derive(serde::Serialize, utoipa::ToSchema, sqlx::Type)]
#[serde(rename_all = "lowercase")]
#[sqlx(type_name = "TEXT", rename_all = "lowercase")]
pub(super) enum OrderMode {
    Original,
    Global,
    Manual,
}

#[derive(serde::Serialize, utoipa::ToSchema)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Collection {
    pub(super) id: String,
    pub(super) title: String,
    pub(super) revision: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) category: Option<String>,
    pub(super) order_mode: OrderMode,
    #[schema(required)]
    pub(super) cover: Option<String>,
    pub(super) effective_cover: Option<String>,
    #[schema(min_items = 2, max_items = 2)]
    pub(super) cover_focus: Option<[f64; 2]>,
    pub(super) creator_id: Option<String>,
    pub(super) creators: Vec<crate::collections::credits::Credit>,
    pub(super) studio_id: Option<String>,
    pub(super) studio: Option<String>,
    #[schema(required)]
    pub(super) author: Option<String>,
    pub(super) issue: Option<i64>,
    pub(super) tags: Vec<String>,
    pub(super) items: Vec<Card>,
}

pub(super) fn item(r: &SqliteRow, grant: Option<&str>) -> Card {
    let private = grant.is_none();
    let collection = private && r.get::<&str, _>("kind") == "collection";
    let memberships = r
        .try_get::<Option<&str>, _>("memberships")
        .ok()
        .flatten()
        .filter(|_| private);
    Card {
        id: r.get("id"),
        kind: r.get("kind"),
        pdf_pages: r.try_get("pdf_pages").ok().flatten(),
        publication_year: private
            .then(|| r.try_get("publication_year").ok().flatten())
            .flatten(),
        edition: private
            .then(|| r.try_get("edition").ok().flatten())
            .flatten(),
        category: private
            .then(|| r.try_get("category").ok().flatten())
            .flatten(),
        filename: if private { r.get("filename") } else { None },
        title: r.get("title"),
        count: r.get("n"),
        cover: r.get("cover"),
        author: private.then(|| r.get("author")).flatten(),
        cover_focus: focus(r),
        thumbnail: r.get("thumbnail"),
        main_image: r.try_get("main_image").ok().flatten(),
        width: r.get("width"),
        height: r.get("height"),
        duration: r.get("duration"),
        grant: grant.map(str::to_owned),
        tags: if private {
            tag_list(r.get("tags"))
        } else {
            vec![]
        },
        membership_version: memberships.map(super::audience_key),
        collection_titles: memberships
            .and_then(|value| serde_json::from_str::<Vec<(String, String, i64)>>(value).ok())
            .filter(|items| !items.is_empty())
            .map(|items| {
                let mut titles: Vec<_> = items.into_iter().map(|(_, title, _)| title).collect();
                titles.sort();
                titles
            }),
        studio_id: collection.then(|| r.get("studio")).flatten(),
        studio: collection.then(|| r.get("studio_name")).flatten(),
        creators: None,
        creator_count: if collection {
            r.try_get("creator_count").ok()
        } else {
            None
        },
        creator_id: collection.then(|| r.get("creator")),
        issue: collection.then(|| r.get("issue")),
    }
}
