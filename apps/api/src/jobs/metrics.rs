use crate::{
    http::error::Result,
    state::{Tx, now},
};

#[derive(serde::Serialize, utoipa::ToSchema)]
#[serde(rename_all = "camelCase")]
pub(super) struct Activity {
    running: i64,
    queued: i64,
    per_minute: Option<f64>,
    minutes: Option<i64>,
}

pub(super) async fn snapshot(
    tx: &mut Tx<'_>,
    owner: &str,
    active: &[String],
    tasks: &[String],
) -> Result<Activity> {
    let (running, queued, images, videos): (i64, i64, i64, i64) = sqlx::query_as(
        "SELECT count(*) FILTER(WHERE j.state='running'),count(*) FILTER(WHERE j.state='pending'),
                count(*) FILTER(WHERE a.kind='image'),count(*) FILTER(WHERE a.kind='video')
         FROM jobs j CROSS JOIN assets a ON a.id=j.asset
         WHERE j.state!='done' AND j.state IN ('running','pending') AND a.owner=?",
    )
    .bind(owner)
    .fetch_one(&mut **tx)
    .await?;
    // Open fnOS images are not ordinary jobs. Count each once until its
    // transaction atomically replaces it with a completed job. Require a
    // live worker too, in case persisting an interruption failed.
    let (direct,processing):(i64,i64) = sqlx::query_as(
        "SELECT count(*), count(*) FILTER(WHERE f.asset IN (SELECT value FROM json_each(?1))) FROM fnos_tasks t JOIN fnos_items f ON f.task=t.id
        JOIN assets a ON a.id=f.asset WHERE t.owner=?2 AND t.state='running'
        AND t.id IN (SELECT value FROM json_each(?3)) AND f.submitted=0 AND f.reason IS NULL AND a.kind='image' AND a.original_size IS NULL",
    )
    .bind(serde_json::json!(active).to_string()).bind(owner).bind(serde_json::json!(tasks).to_string())
    .fetch_one(&mut **tx)
    .await?;
    let mut result = Activity {
        running,
        queued,
        per_minute: None,
        minutes: None,
    };
    if running > 0 {
        let time = now();
        // Include only this member's batches that still have runnable work.
        let samples: Vec<(String, i64)> = sqlx::query_as(
            "WITH batches AS MATERIALIZED (
                SELECT DISTINCT a.batch FROM jobs j CROSS JOIN assets a ON a.id=j.asset
                WHERE j.state!='done' AND j.state IN ('pending','running') AND a.owner=?)
            SELECT a.kind,j.updated FROM jobs j CROSS JOIN assets a ON a.id=j.asset
            WHERE j.state='done' AND j.updated BETWEEN ? AND ? AND a.batch IN (SELECT batch FROM batches)
            ORDER BY j.updated DESC LIMIT 128",
        )
        .bind(owner)
        .bind(time - 300)
        .bind(time)
        .fetch_all(&mut **tx)
        .await?;
        result.estimate(time, images, videos, &samples);
        if running + queued > images + videos {
            result.minutes = None;
        }
    }
    if direct > 0 {
        result.running += processing;
        result.queued += direct - processing;
        result.minutes = None;
    }
    Ok(result)
}
impl Activity {
    fn estimate(&mut self, time: i64, images: i64, videos: i64, samples: &[(String, i64)]) {
        let Some((_, first)) = samples.last() else {
            return;
        };
        let span = time - first;
        if span < 5 || samples.len() < 3 {
            return;
        }
        let rate = (samples.len() - 1) as f64 * 60. / span as f64;
        self.per_minute = Some(rate);
        // A fast stream of images should not determine the ETA for queued videos.
        let mut eta = 0.;
        for (kind, remaining) in [("image", images), ("video", videos)] {
            if remaining == 0 {
                continue;
            }
            let mut completed = samples.iter().rev().filter(|(k, _)| k == kind);
            let Some((_, start)) = completed.next() else {
                return;
            };
            let intervals = completed.count();
            if intervals < 2 || time - start < 5 {
                return;
            }
            let minutes = remaining as f64 * (time - start) as f64 / (60. * intervals as f64);
            eta = f64::max(eta, minutes);
        }
        self.minutes = Some(eta.ceil() as i64);
    }
}
#[test]
fn estimate_waits_for_video_samples() {
    let mut stats = Activity {
        running: 2,
        queued: 10,
        per_minute: None,
        minutes: None,
    };
    let images = vec![
        ("image".into(), 60),
        ("image".into(), 55),
        ("image".into(), 50),
    ];
    stats.estimate(60, 11, 1, &images);
    assert_eq!(stats.minutes, None);
    stats.estimate(60, 12, 0, &images);
    assert_eq!(stats.minutes, Some(1));
    assert_eq!(stats.per_minute, Some(12.));
    let mut mixed = images;
    mixed.extend([49, 25, 0].map(|t| ("video".into(), t)));
    stats.estimate(60, 2, 10, &mixed);
    assert_eq!(stats.minutes, Some(5));
}
