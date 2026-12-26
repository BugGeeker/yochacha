use super::cursor::Key;
use crate::http::error::Result;

pub(super) struct Order<'a> {
    pub cid: &'a str,
    pub mode: &'a str,
}

impl Order<'_> {
    // Only these fixed identifiers are interpolated. Keep the membership
    // index in order even if SQLite prefers the more selective class index.
    fn columns(&self) -> (&'static str, &'static str, &'static str) {
        match self.mode {
            "series" => ("collection_series", "series_position", "media_class>=0"),
            "manual" => ("collection_manual", "position", "media_class>=0"),
            "original" => ("collection_original", "original_position", "media_class>=0"),
            _ => ("collection_by_media", "original_position", "media_class=?2"),
        }
    }

    fn groups(&self) -> &'static [i64] {
        match self.mode {
            "first" => &[1, 0],
            "last" => &[0, 1],
            _ => &[-1],
        }
    }

    pub async fn walk(
        &self,
        tx: &mut sqlx::SqliteConnection,
        from: Option<&Key>,
        reverse: bool,
        limit: i64,
    ) -> Result<Vec<Key>> {
        let (index, column, class) = self.columns();
        let (cmp, dir) = if reverse { ("<", "DESC") } else { (">", "ASC") };
        let mut groups = self.groups().to_vec();
        if reverse {
            groups.reverse()
        }
        let mut keys = Vec::new();
        let mut boundary = from;
        for group in groups {
            if keys.len() as i64 >= limit {
                break;
            }
            if boundary.is_some_and(|k| k.group != group) {
                continue;
            }
            let range = if boundary.is_some() {
                format!("AND ({column},asset){cmp}(?4,?5)")
            } else {
                String::new()
            };
            let sql = format!("SELECT {column},asset FROM collection_items INDEXED BY {index}
                WHERE collection=?1 AND {class} {range} ORDER BY {column} {dir},asset {dir} LIMIT ?3");
            let mut query = sqlx::query_as::<_, (i64, String)>(sqlx::AssertSqlSafe(sql))
                .bind(self.cid)
                .bind(group)
                .bind(limit - keys.len() as i64);
            if let Some(key) = boundary.take() {
                query = query.bind(key.position).bind(&key.id);
            }
            let rows = query.fetch_all(&mut *tx).await?;
            keys.extend(rows.into_iter().map(|(position, id)| Key {
                group,
                position,
                id,
            }));
        }
        if reverse {
            keys.reverse()
        }
        Ok(keys)
    }

    pub async fn around(
        &self,
        tx: &mut sqlx::SqliteConnection,
        id: &str,
        total: i64,
        limit: i64,
    ) -> Result<(i64, Vec<Key>)> {
        let (index, column, class) = self.columns();
        let Some((position,media)) = sqlx::query_as::<_,(i64,i64)>(sqlx::AssertSqlSafe(format!(
            "SELECT {column},media_class FROM collection_items WHERE collection=? AND asset=? AND media_class>=0"
        ))).bind(self.cid).bind(id).fetch_optional(&mut *tx).await? else {
            // A removed anchor must not disclose whether the asset exists elsewhere.
            return Ok((0,self.walk(tx,None,false,limit).await?));
        };
        let groups = self.groups();
        let group = if groups.len() == 1 { -1 } else { media };
        let key = Key {
            position,
            group,
            id: id.into(),
        };
        let mut rank: i64 = sqlx::query_scalar(sqlx::AssertSqlSafe(format!(
            "SELECT count(*) FROM collection_items INDEXED BY {index}
             WHERE collection=?1 AND {class} AND ({column},asset)<(?3,?4)"
        )))
        .bind(self.cid)
        .bind(group)
        .bind(position)
        .bind(id)
        .fetch_one(&mut *tx)
        .await?;
        if group != groups[0] {
            rank += sqlx::query_scalar::<_, i64>(
                "SELECT count(*) FROM collection_items WHERE collection=? AND media_class=?",
            )
            .bind(self.cid)
            .bind(groups[0])
            .fetch_one(&mut *tx)
            .await?;
        }
        let start = (rank - limit / 2).clamp(0, (total - limit).max(0));
        let mut keys = self.walk(tx, Some(&key), true, rank - start).await?;
        let right = self
            .walk(tx, Some(&key), false, limit - keys.len() as i64 - 1)
            .await?;
        keys.push(key);
        keys.extend(right);
        Ok((start, keys))
    }
}
