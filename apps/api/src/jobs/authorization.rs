use crate::http::error::{Result, expired};
use crate::state::{App, now};
use tokio_util::sync::CancellationToken;
use uuid::Uuid;
use yo_crypto::Key;

#[derive(Clone)]
pub struct Grant {
    pub owner: String,
    pub end: i64,
    pub(super) generation: Uuid,
    pub(super) deadline: tokio::time::Instant,
    pub key: Option<Key>,
    pub cancel: CancellationToken,
}

impl Grant {
    pub fn new(owner: &str, end: i64, key: Option<Key>) -> Self {
        Self {
            owner: owner.into(),
            end,
            generation: Uuid::new_v4(),
            deadline: tokio::time::Instant::now()
                + std::time::Duration::from_secs((end - now()).clamp(0, 8760 * 3600) as u64),
            key,
            cancel: CancellationToken::new(),
        }
    }
}

impl Grant {
    pub(super) fn check(&self) -> Result<()> {
        if self.deadline <= tokio::time::Instant::now()
            || self.end <= now()
            || self.cancel.is_cancelled()
        {
            return Err(expired());
        }
        Ok(())
    }
}

pub async fn expire(app: &App) {
    let _gate = app.gate.lock().await;
    let mut expired = vec![];
    app.grants.write().await.retain(|a, g| {
        if g.check().is_err() {
            g.cancel.cancel();
            super::events::changed(app, &g.owner);
            expired.push(a.clone());
            false
        } else {
            true
        }
    });
    for a in expired {
        let written = async {
            let mut tx = app.transaction().await?;
            sqlx::query(
                "UPDATE jobs SET state='waiting' WHERE asset=? AND state IN ('pending','running')",
            )
            .bind(&a)
            .execute(&mut *tx)
            .await?;
            tx.commit().await?;
            Ok::<_, crate::http::error::Error>(())
        }
        .await;
        if written.is_err() {
            tracing::warn!("任务授权已结束，写入等待状态失败")
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test(start_paused = true)]
    async fn authorization_clock() {
        let grant = Grant::new("test", now() + 86400, None);
        tokio::time::advance(std::time::Duration::from_secs(86398)).await;
        assert!(grant.check().is_ok());
        tokio::time::advance(std::time::Duration::from_secs(2)).await;
        assert!(grant.check().is_err());
        let next = Grant::new("test", now() + 3600, None);
        assert!(next.check().is_ok());
        next.cancel.cancel();
        assert!(next.check().is_err());
    }
}
