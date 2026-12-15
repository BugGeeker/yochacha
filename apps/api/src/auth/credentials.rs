use crate::http::error::{Result, bad};
use crate::state::App;
use serde::Deserialize;
use std::sync::Arc;
use tokio::sync::Semaphore;
use yo_crypto as crypto;
use zeroize::Zeroizing;

#[derive(Deserialize, utoipa::ToSchema)]
pub(super) struct Credentials {
    pub(super) username: String,
    pub(super) password: String,
}

pub(super) fn validate(c: &Credentials) -> Result<()> {
    username_valid(&c.username)?;
    password_valid(&c.password)
}

pub(super) fn username_valid(name: &str) -> Result<()> {
    if name.trim() != name
        || name.is_empty()
        || name.len() > 80
        || name.chars().any(char::is_control)
    {
        return Err(bad("请输入有效用户名"));
    }
    Ok(())
}

pub(super) fn password_valid(s: &str) -> Result<()> {
    if !(1..=256).contains(&s.chars().count()) {
        Err(bad("密码长度须为 1 到 256 个字符"))
    } else {
        Ok(())
    }
}

pub(super) async fn hashed(app: &App, pass: String) -> Result<String> {
    let pass = Zeroizing::new(pass);
    app.kdf.run(move || Ok(crypto::password_hash(&pass)?)).await
}

pub(crate) struct Kdf {
    total: Arc<Semaphore>,
    anonymous: Arc<Semaphore>,
}

impl Default for Kdf {
    fn default() -> Self {
        Self {
            total: Arc::new(Semaphore::new(2)),
            anonymous: Arc::new(Semaphore::new(1)),
        }
    }
}

impl Kdf {
    // Queue ordinary logins before the shared KDF so one slot stays available
    // to returning browsers. Both permits live through blocking work.
    pub(super) async fn login<T: Send + 'static>(
        &self,
        familiar: bool,
        work: impl FnOnce() -> Result<T> + Send + 'static,
    ) -> Result<T> {
        let public = if familiar {
            None
        } else {
            Some(self.anonymous.clone().acquire_owned().await.unwrap())
        };
        self.run(move || {
            let _public = public;
            work()
        })
        .await
    }

    pub(crate) async fn run<T: Send + 'static>(
        &self,
        work: impl FnOnce() -> Result<T> + Send + 'static,
    ) -> Result<T> {
        // The blocking task can outlive a cancelled HTTP request.
        let slot = self.total.clone().acquire_owned().await.unwrap();
        tokio::task::spawn_blocking(move || {
            let _slot = slot;
            work()
        })
        .await?
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn cancelling_request_keeps_slot_and_accounts_for_completed_password_work() {
        use crate::auth::{LoginLimits, limits::Block, pow::BASE};
        let limits = LoginLimits::default();
        for _ in 0..2 {
            limits.begin("example", BASE).ok().unwrap().failed();
        }
        let permit = limits.begin("example", BASE).ok().unwrap();
        let kdf = Arc::new(Kdf::default());
        let (started, ready) = tokio::sync::oneshot::channel();
        let (finish, wait) = std::sync::mpsc::channel();
        let pool = kdf.clone();
        let request = tokio::spawn(async move {
            pool.login(false, move || {
                started.send(()).unwrap();
                let _ = wait.recv();
                Ok(permit.failed())
            })
            .await
        });
        ready.await.unwrap();
        request.abort();
        assert!(request.await.unwrap_err().is_cancelled());
        assert_eq!(kdf.total.available_permits(), 1);
        assert_eq!(kdf.anonymous.available_permits(), 0);
        kdf.login(true, || Ok(())).await.unwrap();
        assert!(matches!(limits.begin("example", BASE), Err(Block::Wait(_))));
        finish.send(()).unwrap();
        let _both = kdf.total.acquire_many(2).await.unwrap();
        // This was the third completed failure, despite losing the HTTP waiter.
        assert!(matches!(limits.begin("example", BASE), Err(Block::Wait(_))));
    }
}
