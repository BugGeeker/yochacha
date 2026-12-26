use crate::{
    http::error::{BUSY, DATABASE, FULL, Result},
    state::App,
};
use serde::Serialize;
use sqlx::Row;
use utoipa::ToSchema;

// A file contributes to exactly one bucket. submitted is a subtotal, not
// another bucket. In particular an image can be processed before submission.
#[derive(Serialize, ToSchema, Default, sqlx::FromRow)]
pub(super) struct FnosProgress {
    pending: i64,
    copying: i64,
    preparing: i64,
    copied: i64,
    prepared: i64,
    failed: i64,
    queued: i64,
    processing: i64,
    waiting: i64,
    job_failed: i64,
    completed: i64,
    unavailable: i64,
}

#[derive(Serialize, ToSchema)]
pub(super) struct FnosBatch {
    id: String,
    total: i64,
    submitted: i64,
    progress: FnosProgress,
}

#[derive(Serialize, ToSchema)]
pub(super) struct FnosTask {
    id: String,
    title: Option<String>,
    /// Import phase only. Even a done or cancelled import may have active jobs.
    state: String,
    created: i64,
    expires: i64,
    total: i64,
    submitted: i64,
    /// Compatibility subtotal of copied sources and prepared direct images.
    copied: i64,
    failed: i64,
    error: Option<String>,
    /// Last failure, independent of the current authorization deadline.
    cause: Option<FnosCause>,
    progress: FnosProgress,
    batches: Vec<FnosBatch>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    stages: Vec<FnosStage>,
}

#[derive(Serialize, ToSchema, Debug, PartialEq)]
#[serde(rename_all = "snake_case")]
enum FnosCause {
    Authorization,
    DatabaseBusy,
    Database,
    StorageFull,
    Source,
    Other,
}

#[derive(Serialize, ToSchema)]
struct FnosStage {
    #[serde(rename = "memoryWait", skip_serializing_if = "Option::is_none")]
    memory_wait: Option<crate::jobs::MemoryWait>,
    title: String,
    stage: crate::jobs::JobStage,
}

fn cause(state: &str, message: Option<&str>) -> Option<FnosCause> {
    match message {
        Some(s) if s == BUSY.1 => Some(FnosCause::DatabaseBusy),
        Some(s) if s == FULL.1 => Some(FnosCause::StorageFull),
        Some(s) if s == DATABASE.1 => Some(FnosCause::Database),
        Some(
            "请在 fnOS 应用设置中添加允许访问的路径"
            | "无法读取 fnOS 授权目录，请刷新重试"
            | "源目录不可访问",
        ) => Some(FnosCause::Source),
        Some(_) => Some(FnosCause::Other),
        None if state == "waiting" => Some(FnosCause::Authorization),
        None => None,
    }
}

pub(super) async fn page(
    app: &App,
    tx: &mut sqlx::SqliteConnection,
    owner: &str,
    history: Option<bool>,
    offset: u32,
) -> Result<Vec<FnosTask>> {
    // Only scan unfinished jobs for the history boundary. A cancelled import
    // stays active while a committed batch still needs work or attention.
    let rows = sqlx::query(concat!(include_str!("../../jobs/fnos_history.sql"),"
        SELECT t.*, (SELECT submitted FROM fnos_summary WHERE task=t.id) archived, (SELECT title FROM imports WHERE fnos_task=t.id LIMIT 1) title
        FROM fnos_tasks t WHERE t.owner=?1 AND t.retired=0 AND (
          (?4 IS NOT 0 AND t.id IN (SELECT id FROM history)) OR
          (?4 IS NOT 1 AND (t.state NOT IN ('done','cancelled') OR t.id IN (SELECT task FROM active))))
        ORDER BY t.state='running' DESC,t.created DESC,t.rowid DESC LIMIT 21 OFFSET ?5"))
    .bind(owner)
    .bind(crate::jobs::history::IMPORTS)
    .bind(0_i64)
    .bind(history)
    .bind(offset)
    .fetch_all(&mut *tx)
    .await?;
    let active = serde_json::json!(app.fnos.active_inputs(owner)).to_string();
    let mut tasks = Vec::new();
    for row in rows {
        let id: String = row.get("id");
        let mut state: String = row.get("state");
        let mut error: Option<String> = row.get("error");
        if state == "running" {
            if let Some(msg) = app.fnos.unsaved.lock().unwrap().get(&id) {
                error = Some((*msg).into());
                state = "blocked".into();
            }
        } else if state == "waiting" && error.is_some() {
            // Older builds persisted all task-level failures as waiting.
            state = "blocked".into();
        }
        let total: i64 = row.get("total");
        let mut progress = FnosProgress::default();
        let mut submitted = 0;
        let mut batches = Vec::new();
        let archived = row.get::<Option<i64>, _>("archived");
        let counts = if archived.is_some() {
            // An actual gallery deletion still reduces the live batch count.
            sqlx::query(
                "SELECT i.id batch,count(*) total,count(*) submitted,count(*) completed,
                0 pending,0 copying,0 preparing,0 copied,0 prepared,0 failed,0 queued,
                0 processing,0 waiting,0 job_failed,0 unavailable
                FROM fnos_summary s CROSS JOIN json_each(s.offsets) o
                CROSS JOIN imports i ON i.id=o.key AND i.fnos_task=s.task AND i.owner=?2
                CROSS JOIN assets a ON a.batch=i.id AND a.owner=?2 AND a.visible=1
                WHERE s.task=?1 GROUP BY i.id ORDER BY min(a.position+o.value)",
            )
            .bind(&id)
            .bind(owner)
            .fetch_all(&mut *tx)
            .await?
        } else {
            sqlx::query(
                "WITH items AS MATERIALIZED (
                  SELECT a.batch,f.ordinal,f.submitted,
                    CASE WHEN a.id IS NULL THEN 'unavailable'
                    WHEN f.submitted=1 AND j.asset IS NULL AND f.processed=1 AND a.visible=1 THEN 'done'
                    WHEN f.submitted=1 THEN coalesce(j.state,'unavailable')
                    WHEN f.reason IS NOT NULL THEN 'rejected'
                    WHEN a.kind='image' AND EXISTS(SELECT 1 FROM fnos_ready WHERE asset=f.asset) THEN 'prepared'
                    WHEN a.original_size IS NOT NULL THEN 'copied'
                    WHEN a.id IN (SELECT value FROM json_each(?2))
                         THEN CASE WHEN a.kind='image' THEN 'preparing' ELSE 'copying' END
                    ELSE 'todo' END stage
                  FROM fnos_items f LEFT JOIN assets a ON a.id=f.asset AND a.owner=?3
                  LEFT JOIN jobs j ON j.asset=f.asset WHERE f.task=?1
                )
                SELECT batch,count(*) total,sum(submitted) submitted,
                    sum(stage='todo') pending,sum(stage='copying') copying,
                    sum(stage='preparing') preparing,sum(stage='copied') copied,
                    sum(stage='prepared') prepared,sum(stage='rejected') failed,sum(stage='pending') queued,
                    sum(stage='running') processing,sum(stage='waiting') waiting,
                    sum(stage='failed') job_failed,sum(stage='done') completed,
                    sum(stage='unavailable') unavailable
                FROM items GROUP BY batch ORDER BY min(ordinal)",
            )
            .bind(&id)
            .bind(&active)
            .bind(owner)
            .fetch_all(&mut *tx)
            .await?
        };
        let mut accounted = 0;
        for r in counts {
            let part = <FnosProgress as sqlx::FromRow<_>>::from_row(&r)?;
            let n: i64 = r.get("total");
            let sent: i64 = r.get("submitted");
            accounted += n;
            submitted += sent;
            progress.pending += part.pending;
            progress.copying += part.copying;
            progress.preparing += part.preparing;
            progress.copied += part.copied;
            progress.prepared += part.prepared;
            progress.failed += part.failed;
            progress.queued += part.queued;
            progress.processing += part.processing;
            progress.waiting += part.waiting;
            progress.job_failed += part.job_failed;
            progress.completed += part.completed;
            progress.unavailable += part.unavailable;
            if let Some(batch) = r.get::<Option<String>, _>("batch") {
                batches.push(FnosBatch {
                    id: batch,
                    total: n,
                    submitted: sent,
                    progress: part,
                });
            }
        }
        // Cleanup deletes unsubmitted rows, never infer completion from absence.
        progress.unavailable += (total - accounted).max(0);
        let mut stages = Vec::new();
        if state == "running" && progress.preparing + progress.prepared > 0 {
            let current = app.resources.stages.member(owner);
            let items=sqlx::query_as::<_,(String,String,bool)>(
            "SELECT a.id,a.name,EXISTS(SELECT 1 FROM fnos_ready WHERE asset=a.id) ready
            FROM fnos_items f JOIN assets a ON a.id=f.asset
            WHERE f.task=?1 AND a.owner=?2 AND f.submitted=0 AND f.reason IS NULL AND a.kind='image'
            AND (a.id IN (SELECT value FROM json_each(?3)) OR EXISTS(SELECT 1 FROM fnos_ready WHERE asset=a.id))
            ORDER BY ready,f.ordinal LIMIT 32")
            .bind(&id).bind(owner).bind(&active).fetch_all(&mut *tx).await?;
            for (asset, title, ready) in items {
                if let Some(stage) = if ready {
                    Some(crate::jobs::JobStage::Ready)
                } else {
                    current.get(&asset).copied()
                } {
                    stages.push(FnosStage {
                        title,
                        stage,
                        memory_wait: app.resources.stages.memory_wait(owner, &asset),
                    });
                }
            }
        }
        tasks.push(FnosTask {
            stages,
            id,
            title: row.get("title"),
            cause: cause(&state, error.as_deref()),
            state,
            error,
            created: row.get("created"),
            expires: row.get("expires"),
            total,
            submitted: archived.unwrap_or(submitted),
            copied: progress.copied + progress.prepared,
            failed: progress.failed,
            progress,
            batches,
        });
    }
    Ok(tasks)
}

#[test]
fn legacy_waiting_does_not_override_a_known_error() {
    assert_eq!(cause("waiting", None), Some(FnosCause::Authorization));
    for (msg, reason) in [
        (BUSY.1, FnosCause::DatabaseBusy),
        (DATABASE.1, FnosCause::Database),
        (FULL.1, FnosCause::StorageFull),
        ("源目录不可访问", FnosCause::Source),
        ("输出验证失败", FnosCause::Other),
    ] {
        assert_eq!(cause("waiting", Some(msg)), Some(reason));
    }
    assert_eq!(cause("paused", None), None);
}
