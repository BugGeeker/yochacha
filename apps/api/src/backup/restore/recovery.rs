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
    // 仅回收本库已登记导出任务下的临时目录，避免误删挂载点中同前缀文件夹。
    let tasks = sqlx::query_scalar::<_, String>(
        "SELECT id FROM tasks WHERE library=? AND kind IN ('server','stream','browser')",
    )
    .bind(&c.generation)
    .fetch_all(&c.db)
    .await?
    .into_iter()
    .collect::<std::collections::HashSet<_>>();
    for (root, prefix) in [(c.temp.clone(), "snapshot-"), (c.media(), ".yo-snapshot-")] {
        if !root.is_dir() {
            return Err(conflict("活动库目录缺失"));
        }
        let mut list = fs::read_dir(root).await?;
        while let Some(e) = list.next_entry().await? {
            if e.file_type().await?.is_dir()
                && let Some(name) = e.file_name().to_str().and_then(|s| s.strip_prefix(prefix))
                && let Some((task, suffix)) = name.rsplit_once('-')
                && tasks.contains(task)
                && suffix.len() == 6
                && suffix.bytes().all(|b| b.is_ascii_alphanumeric())
            {
                fs::remove_dir_all(e.path()).await?
            }
        }
    }
    Ok(())
}
