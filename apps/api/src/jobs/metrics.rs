use crate::{
    http::error::Result,
    state::{Tx, now},
};

#[derive(serde::Serialize, utoipa::ToSchema)]
#[serde(rename_all = "camelCase")]
pub(super) struct Activity {
    running: i64,
    queued: i64,
    encoding: i64,
    waiting_resources: i64,
    ready: i64,
    per_minute: Option<f64>,
    minutes: Option<i64>,
}

pub(super) async fn snapshot(
    tx: &mut Tx<'_>,
    owner: &str,
    active: &[String],
    tasks: &[String],
    resources: &super::Resources,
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
    let (direct,processing,ready,other):(i64,i64,i64,i64) = sqlx::query_as(
        "SELECT count(*) FILTER(WHERE a.kind='image' AND a.original_size IS NULL),
        count(*) FILTER(WHERE a.kind='image' AND a.original_size IS NULL AND f.asset IN (SELECT value FROM json_each(?1))),
        count(*) FILTER(WHERE a.kind='image' AND a.original_size IS NOT NULL AND EXISTS(SELECT 1 FROM fnos_ready WHERE asset=f.asset)),
        count(*) FILTER(WHERE a.kind!='image')
        FROM fnos_tasks t JOIN fnos_items f ON f.task=t.id
        JOIN assets a ON a.id=f.asset WHERE t.owner=?2 AND t.state='running'
        AND t.id IN (SELECT value FROM json_each(?3)) AND f.submitted=0 AND f.reason IS NULL",
    )
    .bind(serde_json::json!(active).to_string()).bind(owner).bind(serde_json::json!(tasks).to_string())
    .fetch_one(&mut **tx)
    .await?;
    let stages = resources.stages.member(owner);
    let running = running + processing;
    let queued = queued + direct - processing;
    let count = |stage| stages.values().filter(|s| **s == stage).count() as i64;
    let encoding = count(super::JobStage::Encoding).min(running);
    let waiting_resources = count(super::JobStage::WaitingResources).min(running - encoding);
    let remaining = running + queued + ready;
    let kind = if remaining == images + direct + ready && other == 0 {
        Some("image")
    } else if remaining == videos && other == 0 {
        Some("video")
    } else {
        None
    };
    let (per_minute, minutes) = if running > 0 {
        resources.rates.estimate(owner, remaining, kind)
    } else {
        (None, None)
    };
    Ok(Activity {
        running,
        queued,
        encoding,
        waiting_resources,
        ready,
        per_minute,
        minutes,
    })
}

// Keep at most one bucket per second per active member. Record only after the
// publication transaction commits, including an entire direct segment at once.
use std::{
    collections::{HashMap, VecDeque},
    sync::Mutex,
};
#[derive(Default)]
pub(crate) struct Rates(Mutex<HashMap<String, Window>>);
struct Window {
    start: i64,
    last: i64,
    samples: VecDeque<(i64, usize, String)>,
}
impl Rates {
    pub(super) fn started(&self, owner: &str) {
        let mut windows = self.0.lock().unwrap();
        let time = now();
        windows.retain(|_, w| time >= w.last && time - w.last <= 300);
        windows
            .entry(owner.to_owned())
            .or_insert_with(|| Window {
                start: time,
                last: time,
                samples: VecDeque::new(),
            })
            .last = time;
    }
    pub(crate) fn published(&self, owner: &str, n: usize, kind: &str) {
        let mut windows = self.0.lock().unwrap();
        if let Some(w) = windows.get_mut(owner) {
            w.record(now(), n, kind);
        }
    }
    fn estimate(
        &self,
        owner: &str,
        remaining: i64,
        kind: Option<&str>,
    ) -> (Option<f64>, Option<i64>) {
        self.0
            .lock()
            .unwrap()
            .get(owner)
            .map_or((None, None), |w| w.estimate(now(), remaining, kind))
    }
}
impl Window {
    fn record(&mut self, time: i64, n: usize, kind: &str) {
        self.last = time;
        while self.samples.front().is_some_and(|v| v.0 <= time - 300) {
            self.samples.pop_front();
        }
        if let Some((t, count, k)) = self.samples.back_mut()
            && *t == time
        {
            *count += n;
            if k != kind {
                k.clear();
            }
        } else {
            self.samples.push_back((time, n, kind.to_owned()));
        }
    }
    fn estimate(
        &self,
        time: i64,
        remaining: i64,
        kind: Option<&str>,
    ) -> (Option<f64>, Option<i64>) {
        let span = (time - self.start).min(300);
        let mut total = 0;
        let mut uniform = true;
        for (t, n, k) in &self.samples {
            if *t > time - 300 && *t <= time {
                total += n;
                uniform &= Some(k.as_str()) == kind;
            }
        }
        if span < 5 || total < 3 {
            return (None, None);
        }
        let rate = total as f64 * 60. / span as f64;
        (
            Some(rate),
            uniform.then(|| (remaining as f64 / rate).ceil() as i64),
        )
    }
}
#[test]
fn committed_samples_only() {
    let mut w = Window {
        start: 10,
        last: 10,
        samples: Default::default(),
    };
    w.record(12, 1, "image");
    assert_eq!(w.estimate(35, 20, Some("image")), (None, None));
    w.record(40, 32, "image");
    assert_eq!(w.estimate(40, 80, Some("image")), (Some(66.), Some(2)));
    assert_eq!(w.estimate(40, 80, None).1, None);
    w.record(40, 1, "video");
    assert_eq!(w.estimate(40, 80, Some("image")).1, None);
    assert_eq!(w.estimate(345, 80, None), (None, None));
}
