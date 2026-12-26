use crate::http::error::Result;
use crate::jobs::covers;
use crate::jobs::work::{Failure, Input, Object, Task, cover};
use crate::objects;
use crate::objects::{file_key, new_file};
use crate::state::{id, now};
use sqlx::Row;

impl Task<'_> {
    pub(super) async fn input(&self, obj: &Object, format: &'static str) -> Result<Input> {
        let key = file_key(self.a, &obj.v, self.g.key.as_ref(), obj.wrapped.clone())?;
        Input::start(
            self.app.store.clone(),
            &obj.v,
            key,
            obj.size,
            format,
            self.g,
        )
        .await
    }
    pub(super) async fn save(
        &self,
        purpose: &str,
        mime: &str,
        data: &[u8],
        old: Option<&str>,
    ) -> Result<Object> {
        let analysis = if purpose == "thumb" {
            Some(covers::analyze(data.to_vec()).await?)
        } else {
            None
        };
        self.stage(crate::jobs::JobStage::Writing);
        let (v, wrapped, mut w) = self.writer().await?;
        let result = async {
            w.push(data).await?;
            let checksum = w.checksum();
            let obj = Object {
                v: v.clone(),
                wrapped,
                size: w.finish().await?,
            };
            self.stage(crate::jobs::JobStage::Verifying);
            self.verify_bytes(&obj, data).await?;
            if mime == "image/avif" {
                let f = self.input(&obj, "mov").await?;
                let expected: (i64, i64) =
                    sqlx::query_as("SELECT width,height FROM assets WHERE id=?")
                        .bind(self.a)
                        .fetch_one(&self.app.db)
                        .await?;
                f.validate_avif(expected).await?;
            }
            self.publish(&obj, purpose, mime, checksum, analysis, old)
                .await?;
            Ok(obj)
        }
        .await;
        if result.is_err() {
            crate::objects::discard_staged(self.app, &v).await;
        }
        result
    }
    pub(super) async fn verify_bytes(&self, obj: &Object, data: &[u8]) -> Result<()> {
        if obj.size != data.len() as u64 {
            return Err(Failure::Verify.into());
        }
        let k = file_key(self.a, &obj.v, self.g.key.as_ref(), obj.wrapped.clone())?;
        let mut r = self.app.store.read(&obj.v, k, obj.size).await?;
        let mut pos = 0;
        while pos < obj.size {
            self.g.check()?;
            let b = r.part(pos, obj.size - 1).await?;
            let i = pos as usize;
            if b.is_empty() || b != data[i..i + b.len()] {
                return Err(Failure::Verify.into());
            }
            pos += b.len() as u64;
        }
        Ok(())
    }
    pub(super) async fn writer(&self) -> Result<(String, Option<Vec<u8>>, yo_storage::Writer)> {
        self.g.check()?;
        let v = id();
        let (k, w) = new_file(self.a, &v, self.g.key.as_ref())?;
        let writer = objects::stage(self.app, &v, k).await?;
        Ok((v, w, writer))
    }
    pub(super) async fn publish(
        &self,
        obj: &Object,
        purpose: &str,
        mime: &str,
        checksum: Vec<u8>,
        analysis: Option<cover::Analysis>,
        old: Option<&str>,
    ) -> Result<()> {
        let _gate = self.app.gate.lock().await;
        self.g.check()?;
        let mut tx = self.app.transaction().await?;
        if purpose == "reader960" {
            // During import this is the source. Backfill must still refer
            // to the same published main after a concurrent edit or delete.
            sqlx::query(
                "SELECT 1 FROM variants WHERE id=? AND asset=? AND purpose IN ('source','main')",
            )
            .bind(&self.orig.v)
            .bind(self.a)
            .fetch_one(&mut *tx)
            .await?;
        }
        if let Some(previous) = old {
            sqlx::query(
                "SELECT 1 FROM variants WHERE id=? AND asset=? AND purpose='main' AND verified=1",
            )
            .bind(&self.orig.v)
            .bind(self.a)
            .fetch_one(&mut *tx)
            .await?;
            sqlx::query("DELETE FROM variants WHERE id=? AND asset=? AND purpose=? AND purpose IN ('thumb','reader960') AND verified=1 RETURNING id")
              .bind(previous).bind(self.a).bind(purpose).fetch_one(&mut *tx).await?;
            sqlx::query("INSERT INTO staging VALUES(?)")
                .bind(previous)
                .execute(&mut *tx)
                .await?;
        }
        sqlx::query("INSERT INTO variants(id,asset,purpose,mime,size,wrapped,verified) VALUES(?,?,?,?,?,?,1)").bind(&obj.v).bind(self.a).bind(purpose).bind(mime).bind(obj.size as i64).bind(&obj.wrapped).execute(&mut *tx).await?;
        sqlx::query("INSERT INTO integrity VALUES(?,?)")
            .bind(&obj.v)
            .bind(checksum)
            .execute(&mut *tx)
            .await?;
        if let Some(a) = analysis {
            sqlx::query("DELETE FROM preview_repairs WHERE asset=?")
                .bind(self.a)
                .execute(&mut *tx)
                .await?;
            covers::record(&mut tx, &obj.v, a, "ready").await?;
            sqlx::query("INSERT OR REPLACE INTO cover_queue(collection) SELECT i.collection FROM collection_items i JOIN collections c ON c.id=i.collection WHERE i.asset=? AND c.cover IS NULL").bind(self.a).execute(&mut *tx).await?;
        }
        objects::published(&mut tx, &obj.v).await?;
        self.g.check()?;
        tx.commit().await?;
        Ok(())
    }
    pub(super) async fn existing(&self, purpose: &str) -> Result<Option<Object>> {
        let row = sqlx::query(
            "SELECT id,size,wrapped FROM variants WHERE asset=? AND purpose=? AND verified=1",
        )
        .bind(self.a)
        .bind(purpose)
        .fetch_optional(&self.app.db)
        .await?;
        Ok(row.map(|r| Object {
            v: r.get("id"),
            size: r.get::<i64, _>("size") as u64,
            wrapped: r.get("wrapped"),
        }))
    }
    pub(super) async fn meta(&self, w: i64, h: i64, dur: f64) -> Result<()> {
        let mut tx = self.app.transaction().await?;
        sqlx::query("UPDATE assets SET width=?,height=?,duration=? WHERE id=?")
            .bind(w)
            .bind(h)
            .bind(dur)
            .bind(self.a)
            .execute(&mut *tx)
            .await?;
        tx.commit().await?;
        Ok(())
    }
    pub(super) async fn progress(&self, n: i32) -> Result<()> {
        self.g.check()?;
        let mut tx = self.app.transaction().await?;
        sqlx::query("UPDATE jobs SET progress=?,updated=? WHERE asset=? AND state='running'")
            .bind(n)
            .bind(now())
            .bind(self.a)
            .execute(&mut *tx)
            .await?;
        tx.commit().await?;
        Ok(())
    }
}
