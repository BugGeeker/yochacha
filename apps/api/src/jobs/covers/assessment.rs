use crate::auth::User;
use crate::http::error::{Result, bad, expired};
use crate::jobs::covers::{Analysis, Candidate, VERSION, cover};
use crate::jobs::{Grant, work};
use crate::objects;
use crate::state::{App, Tx};
use sha2::{Digest, Sha256};
use sqlx::Row;
use sqlx::sqlite::SqliteRow;

pub(in crate::jobs) async fn analyze(bytes: Vec<u8>) -> Result<Analysis> {
    Ok(tokio::task::spawn_blocking(move || cover::from_thumbnail(&bytes)).await??)
}

pub(in crate::jobs) async fn record(
    tx: &mut Tx<'_>,
    thumb: &str,
    a: Analysis,
    phase: &str,
) -> Result<()> {
    sqlx::query("INSERT OR REPLACE INTO cover_analysis(thumb,phase,x,y,quality,algorithm) VALUES(?,?,?,?,?,?)")
    .bind(thumb).bind(phase).bind(a.focus[0]).bind(a.focus[1]).bind(a.quality).bind(VERSION).execute(&mut **tx).await?;
    Ok(())
}

async fn read(app: &App, u: &User, r: &SqliteRow) -> Result<Analysis> {
    u.check()?;
    let size = r.get::<i64, _>("size");
    if !(1..=4 << 20).contains(&size) {
        return Err(bad("预览尺寸异常"));
    }
    let a = r.get::<&str, _>("asset");
    let v = r.get::<&str, _>("thumb");
    let key = objects::asset_key(u, a, r.get("wrapped"))?;
    let fk = objects::file_key(a, v, key.as_ref(), r.get("file_key"))?;
    let mut reader = app.store.read(v, fk, size as u64).await?;
    let mut bytes = Vec::with_capacity(size as usize);
    while bytes.len() < size as usize {
        u.check()?;
        bytes.extend(reader.part(bytes.len() as u64, size as u64 - 1).await?);
    }
    if let Some(digest) = r.get::<Option<Vec<u8>>, _>("digest")
        && digest[..] != Sha256::digest(&bytes)[..]
    {
        return Err(bad("预览校验失败"));
    }
    analyze(bytes).await
}

pub(super) async fn assess(app: &App, u: &User, r: &SqliteRow) -> Result<bool> {
    let v = r.get::<&str, _>("thumb");
    if r.get::<&str, _>("phase") == "scan" {
        let a = read(app, u, r).await?;
        let next = match (r.get::<&str, _>("kind"), a.weak) {
            ("video", true) => "urgent",
            ("video", false) => "sample",
            _ => "ready",
        };
        let _gate = app.gate.lock().await;
        u.check()?;
        let mut tx = app.transaction().await?;
        record(&mut tx, v, a, next).await?;
        tx.commit().await?;
        return Ok(false);
    }
    let a = r.get::<&str, _>("asset");
    let mut g = Grant::new(&u.id, u.until, objects::asset_key(u, a, r.get("wrapped"))?);
    g.cancel = u.cancel.child_token();
    tokio::select! {
        _=g.cancel.cancelled()=>Err(expired()),
        _=tokio::time::sleep_until(g.deadline)=>Err(expired()),
        result=work::resample(app,a,&g,v,r.get("quality"))=>result
    }
}

pub(super) struct Selection {
    pub(super) owner: String,
    pub(super) collection: String,
    pub(super) revision: i64,
    pub(super) current: Option<String>,
    pub(super) position: i64,
    pub(super) items: Vec<Candidate>,
}

impl Selection {
    pub(super) async fn advance(&mut self, app: &App, u: &User) -> Result<bool> {
        let rows=sqlx::query("SELECT i.original_position,a.id asset,a.kind,a.name,a.wrapped,v.id thumb,v.size,v.wrapped file_key,(SELECT digest FROM integrity WHERE id=v.id) digest
           FROM collection_items i JOIN assets a ON a.id=i.asset JOIN variants v ON v.asset=a.id AND v.purpose='thumb' AND v.verified=1
           WHERE i.collection=? AND a.owner=? AND (i.original_position,i.asset)>(?,?) ORDER BY i.original_position,i.asset LIMIT 16").bind(&self.collection).bind(&u.id).bind(self.position).bind(self.items.last().map_or("",|item|item.id.as_str())).fetch_all(&app.db).await?;
        for r in &rows {
            self.position = r.get("original_position");
            self.items.push(Candidate {
                id: r.get("asset"),
                image: r.get::<&str, _>("kind") == "image",
                dedicated: cover::dedicated(r.get("name")),
                analysis: read(app, u, r).await?,
            });
        }
        if rows.len() == 16 {
            return Ok(false);
        }
        let best = cover::rank(&self.items, self.current.as_deref());
        let _gate = app.gate.lock().await;
        u.check()?;
        let mut tx = app.transaction().await?;
        // 成员变动、切到手选或删除作品时，丢弃过时计算。
        let changed=sqlx::query("DELETE FROM cover_queue WHERE collection=?1 AND EXISTS(SELECT 1 FROM collections WHERE id=?1 AND owner=?2 AND revision=?3 AND cover IS NULL)")
            .bind(&self.collection).bind(&u.id).bind(self.revision).execute(&mut *tx).await?;
        if changed.rows_affected() == 1
            && let Some(c) = best
        {
            sqlx::query("INSERT OR REPLACE INTO cover_choices VALUES(?,?,?)")
                .bind(&self.collection)
                .bind(&c.id)
                .bind(VERSION)
                .execute(&mut *tx)
                .await?;
        }
        u.check()?;
        tx.commit().await?;
        Ok(true)
    }
}
