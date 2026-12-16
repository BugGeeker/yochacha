use crate::backup::restore::{Reader, recover, validate};
use crate::backup::{Control, actor, sync_dir};
use crate::bootstrap::{install, open_library};
use crate::http::error::{Result, bad, denied};
use crate::state::{App, id, now};
use axum::http::HeaderMap;
use std::sync::atomic::Ordering;
use tokio::fs;
use zeroize::Zeroizing;

pub(super) struct Candidate {
    pub(super) reader: Reader,
    pub(super) admin: String,
    pub(super) password: Zeroizing<String>,
}

impl Candidate {
    async fn stage(self, c: &Control, next: &Control, task: &str, secure: bool) -> Result<App> {
        sqlx::query("INSERT INTO libraries VALUES(?,'staging',?)")
            .bind(&next.generation)
            .bind(now())
            .execute(&c.db)
            .await?;
        crate::backup::layout::mark_new(next).await?;
        fs::create_dir(next.data()).await?;
        fs::create_dir(next.media()).await?;
        sync_dir(&c.root).await?;
        sync_dir(&c.objects).await?;
        let m = self.reader.unpack(next, task).await?;
        c.progress(task, "checking", 0, m.files).await?;
        validate(next, &m, self.admin, self.password, task).await?;
        let ready = open_library(next.clone(), secure)
            .await
            .map_err(|_| bad("新库启动检查失败"))?;
        c.progress(task, "switching", 0, 1).await?;
        let mut tx = c.db.begin().await?;
        sqlx::query(
            "UPDATE libraries SET state='old',created=? WHERE id=? AND state='active' RETURNING id",
        )
        .bind(now())
        .bind(&c.generation)
        .fetch_one(&mut *tx)
        .await?;
        sqlx::query(
            "UPDATE libraries SET state='active' WHERE id=? AND state='staging' RETURNING id",
        )
        .bind(&next.generation)
        .fetch_one(&mut *tx)
        .await?;
        sqlx::query("UPDATE tasks SET phase='done',done=1,total=1 WHERE id=?")
            .bind(task)
            .execute(&mut *tx)
            .await?;
        tx.commit().await?;

        Ok(ready)
    }
    pub(super) async fn restore(self, app: App, h: HeaderMap, owner: String, task: String) {
        let c = &app.backup;
        let _lock = c.access.write().await;
        let next = c.for_library(id());
        let restore = match actor(&app, &h).await {
            Ok(current) if current == owner => self.stage(c, &next, &task, app.secure).await,
            _ => Err(denied()),
        };
        match restore {
            Ok(ready) => {
                for (_, user) in app.sessions.write().await.drain() {
                    user.cancel.cancel()
                }
                for (_, grant) in app.grants.write().await.drain() {
                    grant.cancel.cancel()
                }
                let _ = fs::remove_file(app.backup.data().join("setup-token")).await;
                app.db.close().await;
                install(ready)
            }
            Err(e) => {
                c.fail(&task, e).await;
                // 只回收仍标记为暂存的目录。指针事务结果不明确时保持维护，禁止误删。
                let state = sqlx::query_scalar::<_, String>(
                    "SELECT id FROM libraries WHERE state='active'",
                )
                .fetch_one(&c.db)
                .await;
                if state.is_ok_and(|s| s == c.generation) {
                    let _ = recover(c).await;
                    if sqlx::query_scalar::<_, String>("PRAGMA quick_check")
                        .fetch_one(&app.db)
                        .await
                        .is_ok_and(|s| s == "ok")
                        && c.media().is_dir()
                    {
                        c.maintenance.store(false, Ordering::SeqCst)
                    }
                }
            }
        }
    }
}
