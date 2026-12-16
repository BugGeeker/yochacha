use crate::backup::{Control, locate, uuid};
use crate::http::error::{Result, conflict};
use tokio::fs;

pub(super) async fn discard(c: &Control, g: &str) -> Result<()> {
    uuid(g)?;
    for dir in [locate(&c.objects, g), locate(&c.root, g)] {
        if fs::try_exists(&dir).await? {
            fs::remove_dir_all(&dir).await?;
        }
    }
    Ok(())
}

pub async fn recover(c: &Control) -> Result<()> {
    for g in sqlx::query_scalar::<_, String>("SELECT id FROM libraries WHERE state='staging'")
        .fetch_all(&c.db)
        .await?
    {
        discard(c, &g).await?;
        sqlx::query("DELETE FROM libraries WHERE id=? AND state='staging'")
            .bind(g)
            .execute(&c.db)
            .await?;
    }
    if !c.media().is_dir() || !c.temp.is_dir() {
        return Err(conflict("活动库目录缺失"));
    }
    Ok(())
}

pub(crate) async fn snapshots(c: &Control, tasks: std::collections::HashSet<String>) -> Result<()> {
    // 只回收启动前已登记的本库导出快照，不能匹配同时开始的备份。
    for (root, prefix) in [(c.temp.clone(), "snapshot-"), (c.media(), ".yo-snapshot-")] {
        if !root.is_dir() {
            return Err(conflict("活动库目录缺失"));
        }
        let mut list = fs::read_dir(root).await?;
        let mut count = 0;
        while let Some(e) = list.next_entry().await? {
            count += 1;
            if count % 1024 == 0 {
                tokio::time::sleep(std::time::Duration::from_millis(5)).await;
            }
            if let Some(name) = e.file_name().to_str().and_then(|s| s.strip_prefix(prefix))
                && let Some((task, suffix)) = name.rsplit_once('-')
                && tasks.contains(task)
                && suffix.len() == 6
                && suffix.bytes().all(|b| b.is_ascii_alphanumeric())
                && e.file_type().await?.is_dir()
            {
                fs::remove_dir_all(e.path()).await?
            }
        }
    }
    Ok(())
}
