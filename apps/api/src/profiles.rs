//! Private directory artwork. Its lifetime belongs to the directory entry, not a media asset.
use crate::{
    auth::User,
    gallery::title,
    http::error::{Result, bad, conflict, missing},
    state::{App, id},
};
use axum::{
    extract::{Path, Query, State},
    http::header,
    response::{IntoResponse, Response},
};
use base64::{Engine, engine::general_purpose::STANDARD};
use serde::{Deserialize, Serialize};
use sqlx::{Row, sqlite::SqliteRow};
use utoipa::ToSchema;

pub const BODY_LIMIT: usize = 28 << 20; // Two 10 MiB files as base64 plus metadata.
#[derive(Serialize, ToSchema)]
pub struct Photo {
    pub(crate) id: String,
    pub(crate) x: i64,
    pub(crate) y: i64,
    pub(crate) zoom: i64,
}
#[derive(Serialize, ToSchema)]
pub struct Profile {
    revision: i64,
    related: i64,
    avatar: Option<Photo>,
    background: Option<Photo>,
}

impl Profile {
    pub fn read(row: &SqliteRow) -> Self {
        let photo = |id: &str, x: &str, y: &str, z: &str| {
            row.get::<Option<String>, _>(id).map(|id| Photo {
                id,
                x: row.get(x),
                y: row.get(y),
                zoom: row.get(z),
            })
        };
        Self {
            revision: row.get("revision"),
            related: row.get("related"),
            avatar: photo("aid", "ax", "ay", "az"),
            background: photo("bid", "bx", "by", "bz"),
        }
    }
}

#[derive(Clone, Copy)]
pub enum Directory {
    Creator,
    Studio,
}

#[derive(Deserialize)]
pub struct Removal {
    revision: Option<i64>,
}

impl Directory {
    fn column(self) -> &'static str {
        match self {
            Self::Creator => "creator",
            Self::Studio => "studio",
        }
    }
    pub async fn list(self, app: &App, u: &User, studio: Option<&str>) -> Result<Vec<SqliteRow>> {
        let column = self.column();
        let totals = match self {
            Self::Creator => "cc.creator entity,count(*) n,count(DISTINCT c.studio) related
                 FROM collections c JOIN collection_creators cc ON cc.collection=c.id WHERE c.owner=?1",
            Self::Studio => "c.studio entity,count(DISTINCT c.id) n,count(DISTINCT cc.creator) related
                 FROM collections c LEFT JOIN collection_creators cc ON cc.collection=c.id
                 WHERE c.owner=?1 AND c.studio IS NOT NULL",
        };
        // Aggregate before joining the pictures. Never materialize blobs in directory queries.
        let scope = if studio.is_some() {
            "AND studio=?2"
        } else {
            ""
        };
        let join = if studio.is_some() {
            "JOIN"
        } else {
            "LEFT JOIN"
        };
        let sql = format!(
            "SELECT p.id,p.name,p.revision,coalesce(t.n,0) n,coalesce(t.related,0) related,
             a.id aid,a.x ax,a.y ay,a.zoom az,b.id bid,b.x bx,b.y by,b.zoom bz
           FROM {column}s p
           {join} (SELECT {totals} {scope} GROUP BY entity) t ON t.entity=p.id
           LEFT JOIN directory_images a ON a.{column}=p.id AND a.slot='avatar'
           LEFT JOIN directory_images b ON b.{column}=p.id AND b.slot='background'
           WHERE p.owner=?1 ORDER BY p.name"
        );
        let mut q = sqlx::query(sqlx::AssertSqlSafe(sql)).bind(&u.id);
        if let Some(s) = studio {
            q = q.bind(s)
        }
        let rows = q.fetch_all(&app.db).await?;
        u.check()?;
        Ok(rows)
    }

    pub async fn remove(self, app: &App, u: &User, id: &str, req: Removal) -> Result<()> {
        let column = self.column();
        let (reason, unused) = match self {
            Self::Creator => (
                "只能移除自己的空目录",
                "NOT EXISTS(SELECT 1 FROM collection_creators WHERE creator=?2)
                 AND NOT EXISTS(SELECT 1 FROM assets a, json_tree(a.pending_creators) j
                     WHERE a.owner=?1 AND a.pending_creators IS NOT NULL AND j.key='id' AND j.value=?2)",
            ),
            Self::Studio => (
                "只能移除自己未使用的厂牌",
                "NOT EXISTS(SELECT 1 FROM collections WHERE owner=?1 AND studio=?2)
                 AND NOT EXISTS(SELECT 1 FROM assets WHERE pending_studio_id=?2)",
            ),
        };
        // A legacy client can only confirm deletion of an entry without artwork.
        let mut tx = app.transaction().await?;
        u.check()?;
        let sql = format!(
            "SELECT (?3 IS NOT NULL AND revision=?3) OR (?3 IS NULL AND NOT EXISTS(
                 SELECT 1 FROM directory_images WHERE {column}=?2))
             FROM {column}s WHERE owner=?1 AND id=?2"
        );
        let current = sqlx::query_scalar::<_, bool>(sqlx::AssertSqlSafe(sql))
            .bind(&u.id)
            .bind(id)
            .bind(req.revision)
            .fetch_optional(&mut *tx)
            .await?;
        match current {
            None => return Err(conflict(reason)),
            Some(false) => return Err(conflict("资料已变更，请刷新后再试")),
            Some(true) => {}
        }
        let sql = format!(
            "DELETE FROM {column}s WHERE owner=?1 AND id=?2
             AND {unused}"
        );
        let deleted = sqlx::query(sqlx::AssertSqlSafe(sql))
            .bind(&u.id)
            .bind(id)
            .execute(&mut *tx)
            .await?;
        if deleted.rows_affected() == 0 {
            return Err(conflict(reason));
        }
        tx.commit().await?;
        Ok(())
    }

    pub async fn save(
        self,
        app: &App,
        u: &User,
        target: Option<String>,
        req: ProfileEdit,
    ) -> Result<String> {
        let name = title(&req.name)?;
        let column = self.column();
        if target.is_some()
            && req.revision.is_none()
            && (req.avatar.is_some() || req.background.is_some())
        {
            return Err(bad("请求参数无效"));
        }
        let entity = target.clone().unwrap_or_else(id);
        let mut changes = Vec::new();
        for (slot, edit) in [("avatar", req.avatar), ("background", req.background)] {
            if let Some(edit) = edit {
                changes.push((slot, edit.prepare(slot == "background").await?));
            }
        }
        let mut tx = app.transaction().await?;
        u.check()?;
        if !changes.is_empty() {
            // A storage mode change can race a long decode, before session revocation.
            sqlx::query("SELECT id FROM settings WHERE encrypted=?")
                .bind(u.encrypted)
                .fetch_one(&mut *tx)
                .await?;
        }
        if target.is_some() {
            // Old clients can still rename without sending new fields.
            let sql = format!(
                "UPDATE {column}s SET name=?1,revision=revision+1 WHERE id=?2 AND owner=?3 AND (?4 IS NULL OR revision=?4)"
            );
            let result = sqlx::query(sqlx::AssertSqlSafe(sql))
                .bind(name)
                .bind(&entity)
                .bind(&u.id)
                .bind(req.revision)
                .execute(&mut *tx)
                .await?;
            if result.rows_affected() == 0 {
                let sql = format!("SELECT id FROM {column}s WHERE id=? AND owner=?");
                sqlx::query(sqlx::AssertSqlSafe(sql))
                    .bind(&entity)
                    .bind(&u.id)
                    .fetch_one(&mut *tx)
                    .await?;
                return Err(conflict("资料已变更，请刷新后再试"));
            }
        } else {
            let sql = format!("INSERT INTO {column}s(id,owner,name) VALUES(?,?,?)");
            sqlx::query(sqlx::AssertSqlSafe(sql))
                .bind(&entity)
                .bind(&u.id)
                .bind(name)
                .execute(&mut *tx)
                .await?;
        }
        for (slot, change) in changes {
            change.apply(&mut tx, u, column, &entity, slot).await?;
        }
        u.check()?;
        tx.commit().await?;
        Ok(entity)
    }
}

#[derive(Deserialize, ToSchema)]
pub struct ProfileEdit {
    name: String,
    revision: Option<i64>,
    avatar: Option<PhotoEdit>,
    background: Option<PhotoEdit>,
}
#[derive(Deserialize, ToSchema)]
struct PhotoEdit {
    /// Omit to reposition the existing picture.
    data: Option<String>,
    #[serde(default)]
    remove: bool,
    x: Option<u8>,
    y: Option<u8>,
    zoom: Option<u16>,
}
enum Change {
    Remove,
    Position {
        x: u8,
        y: u8,
        zoom: u16,
    },
    Replace {
        x: u8,
        y: u8,
        zoom: u16,
        image: Vec<u8>,
        preview: Option<Vec<u8>>,
    },
}
fn invalid_image() -> crate::http::error::Error {
    bad("请使用不超过 10 MB 和 2400 万像素的静态 JPG、PNG 或 WebP 图片")
}

impl PhotoEdit {
    async fn prepare(self, background: bool) -> Result<Change> {
        if self.remove {
            if self.data.is_some() || self.x.is_some() || self.y.is_some() || self.zoom.is_some() {
                return Err(bad("请求参数无效"));
            }
            return Ok(Change::Remove);
        }
        let (x, y, zoom) = (
            self.x.unwrap_or(50),
            self.y.unwrap_or(50),
            self.zoom.unwrap_or(100),
        );
        if x > 100 || y > 100 || !(100..=300).contains(&zoom) {
            return Err(bad("请求参数无效"));
        }
        let Some(data) = self.data else {
            return Ok(Change::Position { x, y, zoom });
        };
        // Serialize expensive decodes outside the database write lock.
        static DECODE: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(1);
        let permit = DECODE.acquire().await.expect("permanent semaphore");
        let (image, preview) = tokio::task::spawn_blocking(move || {
            let _permit = permit;
            let raw = STANDARD.decode(data).map_err(|_| invalid_image())?;
            if raw.len() > 10 << 20 {
                return Err(invalid_image());
            }
            yo_media::profile_picture(&raw, background).map_err(|_| invalid_image())
        })
        .await??;
        Ok(Change::Replace {
            x,
            y,
            zoom,
            image,
            preview,
        })
    }
}

fn context(column: &str, entity: &str, slot: &str, id: &str, thumb: bool) -> String {
    format!("directory/{column}/{entity}/{slot}/{id}/{thumb}")
}
impl Change {
    async fn apply(
        self,
        tx: &mut sqlx::SqliteConnection,
        u: &User,
        column: &str,
        entity: &str,
        slot: &str,
    ) -> Result<()> {
        if let Self::Position { x, y, zoom } = self {
            let sql = format!(
                "UPDATE directory_images SET x=?,y=?,zoom=? WHERE {column}=? AND slot=? RETURNING id"
            );
            sqlx::query(sqlx::AssertSqlSafe(sql))
                .bind(x)
                .bind(y)
                .bind(zoom)
                .bind(entity)
                .bind(slot)
                .fetch_one(&mut *tx)
                .await?;
            return Ok(());
        }
        let sql = format!("DELETE FROM directory_images WHERE {column}=? AND slot=?");
        sqlx::query(sqlx::AssertSqlSafe(sql))
            .bind(entity)
            .bind(slot)
            .execute(&mut *tx)
            .await?;
        if let Self::Replace {
            x,
            y,
            zoom,
            image,
            preview,
        } = self
        {
            let pid = id();
            let encode = |bytes: Vec<u8>, thumb| -> Result<Vec<u8>> {
                if !u.encrypted {
                    return Ok(bytes);
                }
                Ok(yo_crypto::seal(
                    u.master()?,
                    &context(column, entity, slot, &pid, thumb),
                    &bytes,
                )?)
            };
            let sql = format!(
                "INSERT INTO directory_images(id,{column},slot,x,y,zoom,image,preview) VALUES(?,?,?,?,?,?,?,?)"
            );
            sqlx::query(sqlx::AssertSqlSafe(sql))
                .bind(&pid)
                .bind(entity)
                .bind(slot)
                .bind(x)
                .bind(y)
                .bind(zoom)
                .bind(encode(image, false)?)
                .bind(preview.map(|p| encode(p, true)).transpose()?)
                .execute(&mut *tx)
                .await?;
        }
        Ok(())
    }
}
#[derive(Deserialize)]
pub struct Size {
    #[serde(default)]
    pub small: bool,
}

#[utoipa::path(get,path="/profile-images/{id}",operation_id="profileImage",
params(("id"=String,Path),("small"=Option<bool>,Query)),
responses((status=200,body=Vec<u8>,content_type="image/*")))]
pub async fn image(
    State(app): State<App>,
    u: User,
    Path(id): Path<String>,
    Query(size): Query<Size>,
) -> Result<Response> {
    let row = sqlx::query(
        "SELECT d.creator,d.studio,d.slot,CASE WHEN ?3 AND d.slot='background' THEN d.preview ELSE d.image END bytes
        FROM directory_images d
        LEFT JOIN creators c ON d.creator=c.id LEFT JOIN studios s ON d.studio=s.id
        WHERE d.id=?1 AND coalesce(c.owner,s.owner)=?2")
        .bind(&id)
        .bind(&u.id)
        .bind(size.small)
        .fetch_one(&app.db)
        .await?;
    let mut bytes: Vec<u8> = row.try_get("bytes")?;
    if u.encrypted {
        let (column, entity) = match row.try_get::<Option<&str>, _>("creator")? {
            Some(c) => ("creator", c),
            None => ("studio", row.try_get("studio")?),
        };
        let slot: &str = row.try_get("slot")?;
        bytes = yo_crypto::open(
            u.master()?,
            &context(
                column,
                entity,
                slot,
                &id,
                size.small && slot == "background",
            ),
            &bytes,
        )?
        .to_vec();
    }
    u.check()?;
    if !bytes.starts_with(b"RIFF") || bytes.get(8..12) != Some(b"WEBP") {
        return Err(missing());
    }
    Ok(([(header::CONTENT_TYPE, "image/webp")], bytes).into_response())
}
