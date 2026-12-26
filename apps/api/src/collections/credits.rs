use crate::{
    creators,
    http::error::{Result, bad, conflict},
    profiles::Photo,
};
use serde::{Deserialize, Serialize};
use sqlx::Row;
use utoipa::ToSchema;

#[derive(Clone, Hash, PartialEq, Eq, Deserialize, Serialize, ToSchema)]
#[serde(untagged)]
pub(crate) enum CreditInput {
    Existing { id: String },
    Name(String),
}

impl CreditInput {
    pub(crate) fn key(&self) -> Self {
        match self {
            Self::Name(name) => Self::Name(name.trim().to_ascii_lowercase()),
            Self::Existing { .. } => self.clone(),
        }
    }

    // Resolve existing entries without creating anything until the import commits.
    pub(crate) async fn pin(&self, tx: &mut sqlx::SqliteConnection, owner: &str) -> Result<Self> {
        match self {
            Self::Existing { id } => {
                check_creator(tx, owner, id).await?;
                Ok(self.clone())
            }
            Self::Name(name) => {
                let name = crate::gallery::title(name)?;
                let existing =
                    sqlx::query_scalar("SELECT id FROM creators WHERE owner=? AND name=?")
                        .bind(owner)
                        .bind(name)
                        .fetch_optional(&mut *tx)
                        .await?;
                Ok(match existing {
                    Some(id) => Self::Existing { id },
                    None => Self::Name(name.to_owned()),
                })
            }
        }
    }
}

async fn check_creator(tx: &mut sqlx::SqliteConnection, owner: &str, id: &str) -> Result<()> {
    sqlx::query("SELECT 1 FROM creators WHERE owner=? AND id=?")
        .bind(owner)
        .bind(id)
        .fetch_one(&mut *tx)
        .await?;
    Ok(())
}

#[derive(Serialize, ToSchema)]
pub(crate) struct Credit {
    pub id: String,
    pub name: String,
    pub avatar: Option<Photo>,
}

pub(crate) async fn read(tx: &mut sqlx::SqliteConnection, cid: &str) -> Result<Vec<Credit>> {
    let rows = sqlx::query(
        "SELECT p.id,p.name,a.id aid,a.x,a.y,a.zoom
        FROM collection_creators cc JOIN collections c ON c.id=cc.collection
        JOIN creators p ON p.id=cc.creator AND p.owner=c.owner
        LEFT JOIN directory_images a ON a.creator=p.id AND a.slot='avatar'
        WHERE cc.collection=? ORDER BY cc.position",
    )
    .bind(cid)
    .fetch_all(&mut *tx)
    .await?;
    Ok(rows
        .iter()
        .map(|r| Credit {
            id: r.get("id"),
            name: r.get("name"),
            avatar: r.get::<Option<String>, _>("aid").map(|id| Photo {
                id,
                x: r.get("x"),
                y: r.get("y"),
                zoom: r.get("zoom"),
            }),
        })
        .collect())
}

pub(crate) fn names(creator: &str) -> Vec<CreditInput> {
    if creator.trim().is_empty() {
        vec![]
    } else {
        vec![CreditInput::Name(creator.to_owned())]
    }
}

// Only called after verifying collection ownership and revision in the same write transaction.
pub(super) async fn replace(
    tx: &mut sqlx::SqliteConnection,
    owner: &str,
    cid: &str,
    inputs: &[CreditInput],
) -> Result<()> {
    let mut seen = std::collections::HashSet::new();
    sqlx::query("DELETE FROM collection_creators WHERE collection=?")
        .bind(cid)
        .execute(&mut *tx)
        .await?;
    for (position, input) in inputs.iter().enumerate() {
        let id = match input {
            CreditInput::Existing { id } => {
                check_creator(tx, owner, id).await?;
                id.clone()
            }
            CreditInput::Name(name) => creators::resolve(tx, owner, name).await?,
        };
        if !seen.insert(id.clone()) {
            return Err(bad("创作者不能重复"));
        }
        sqlx::query("INSERT INTO collection_creators(collection,position,creator) VALUES(?,?,?)")
            .bind(cid)
            .bind(position as i64)
            .bind(id)
            .execute(&mut *tx)
            .await?;
    }
    Ok(())
}

pub(super) async fn edit(
    tx: &mut sqlx::SqliteConnection,
    owner: &str,
    cid: &str,
    legacy: Option<String>,
    inputs: Option<Vec<CreditInput>>,
) -> Result<()> {
    match (legacy, inputs) {
        (Some(_), Some(_)) => Err(bad("请求参数无效")),
        (None, Some(inputs)) => replace(tx, owner, cid, &inputs).await,
        (Some(name), None) => {
            // Old clients send the first name even when only the title was edited.
            let current = read(tx, cid).await?;
            if current.len() > 1 {
                if current[0].name.eq_ignore_ascii_case(name.trim()) {
                    return Ok(());
                }
                return Err(conflict("请更新客户端后再修改多人署名"));
            }
            replace(tx, owner, cid, &names(&name)).await
        }
        (None, None) => Ok(()),
    }
}
