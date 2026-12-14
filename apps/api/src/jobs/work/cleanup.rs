use crate::http::error::Result;
use crate::jobs::Grant;
use crate::jobs::work::Failure;
use crate::objects::file_key;
use crate::state::App;
use sha2::{Digest, Sha256};
use sqlx::Row;
use yo_crypto::Key;

pub async fn cleanup(app: &App, a: &str, g: &Grant) -> Result<()> {
    let r = sqlx::query("SELECT original,replacement FROM cleanup_tasks WHERE asset=?")
        .bind(a)
        .fetch_one(&app.db)
        .await?;
    let original: String = r.get("original");
    let replacement: String = r.get("replacement");
    if app.cdn.reading(&original) || app.readers.lock().unwrap().contains_key(&original) {
        return Ok(());
    }
    let rows=sqlx::query("SELECT id,purpose,wrapped,size,(SELECT digest FROM integrity i WHERE i.id=variants.id) digest FROM variants WHERE asset=? AND (id=? OR purpose='h264') AND verified=1").bind(a).bind(&replacement).fetch_all(&app.db).await?;
    if !rows.iter().any(|r| r.get::<&str, _>("id") == replacement)
        || rows.iter().any(|r| r.get::<&str, _>("purpose") == "av1") && rows.len() != 2
    {
        return Err(Failure::Verify.into());
    }
    for row in rows {
        let v: &str = row.get("id");
        let len = row.get::<i64, _>("size") as u64;
        let fk = file_key(a, v, g.key.as_ref(), row.get("wrapped"))?;
        let expected: Option<Vec<u8>> = row.get("digest");
        if let Err(e) = check_version(app, g, v, fk, len, expected.as_deref()).await {
            // 原件仍在时撤下复核失败的衍生版，保留对象以便诊断。下次重试使用新版本号。
            let _gate = app.gate.lock().await;
            g.check()?;
            let mut tx = app.transaction().await?;
            let changed=sqlx::query("UPDATE variants SET purpose='damaged:'||id,verified=0
              WHERE id=?1 AND asset=?2 AND purpose IN ('display','av1','h264')
              AND EXISTS(SELECT 1 FROM variants o WHERE o.id=?3 AND o.asset=?2 AND o.purpose='original')")
              .bind(v).bind(a).bind(&original).execute(&mut *tx).await?;
            if changed.rows_affected() == 1 {
                sqlx::query("DELETE FROM cleanup_tasks WHERE original=? AND asset=?")
                    .bind(&original)
                    .bind(a)
                    .execute(&mut *tx)
                    .await?;
            }
            g.check()?;
            tx.commit().await?;
            return Err(e);
        }
    }
    let _gate = app.gate.lock().await;
    g.check()?;
    if app.cdn.reading(&original) || app.readers.lock().unwrap().contains_key(&original) {
        return Ok(());
    }
    let mut tx = app.transaction().await?;
    // 提交逻辑退役后若进程中断，清理记录会保留到下次授权。
    if sqlx::query_scalar::<_, bool>("SELECT EXISTS(SELECT 1 FROM variants WHERE id=?)")
        .bind(&original)
        .fetch_one(&mut *tx)
        .await?
    {
        sqlx::query("DELETE FROM variants WHERE id=? AND purpose='original' AND asset=? AND EXISTS(SELECT 1 FROM variants v WHERE v.asset=? AND v.id=? AND v.verified=1 AND v.size<variants.size) RETURNING id").bind(&original).bind(a).bind(a).bind(&replacement).fetch_one(&mut *tx).await?;
    }
    g.check()?;
    tx.commit().await?;
    g.check()?;
    let _hold = app.backup.unlink.read().await;
    app.store.delete(&original).await?;
    let mut tx = app.transaction().await?;
    sqlx::query("DELETE FROM cleanup_tasks WHERE original=?")
        .bind(original)
        .execute(&mut *tx)
        .await?;
    sqlx::query("UPDATE jobs SET state='done',progress=100 WHERE asset=?")
        .bind(a)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(())
}

async fn check_version(
    app: &App,
    g: &Grant,
    v: &str,
    fk: Option<Key>,
    len: u64,
    expected: Option<&[u8]>,
) -> Result<()> {
    let mut file = app.store.read(v, fk, len).await?;
    let mut offset = 0;
    let mut hash = Sha256::new();
    while offset < len {
        g.check()?;
        let part = file.part(offset, len - 1).await?;
        hash.update(&part);
        offset += part.len() as u64;
    }
    if expected != Some(&hash.finalize()[..]) {
        return Err(Failure::Verify.into());
    }
    Ok(())
}
