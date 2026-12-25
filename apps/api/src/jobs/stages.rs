use crate::state::App;
use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
    time::Instant,
};
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

#[derive(Clone, Copy, PartialEq, Debug, serde::Serialize, utoipa::ToSchema)]
#[serde(rename_all = "camelCase")]
pub(crate) enum JobStage {
    Reading,
    WaitingResources,
    Decoding,
    Previews,
    Encoding,
    Verifying,
    Writing,
    Ready,
}
impl From<yo_media::PictureStage> for JobStage {
    fn from(value: yo_media::PictureStage) -> Self {
        use yo_media::PictureStage::*;
        match value {
            Decoding => Self::Decoding,
            Previews => Self::Previews,
            Encoding => Self::Encoding,
            Verifying => Self::Verifying,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, serde::Serialize, utoipa::ToSchema)]
pub(crate) struct MemoryWait {
    /// Minimum reservation and currently usable allowance, in MiB.
    pub(super) required: u64,
    pub(super) available: u64,
}

struct Entry {
    memory_wait: Option<MemoryWait>,
    owner: String,
    asset: String,
    stage: JobStage,
    since: Instant,
    cancel: CancellationToken,
    visible: bool,
}
#[derive(Default)]
pub(crate) struct Stages(Mutex<HashMap<Uuid, Entry>>);
impl Stages {
    pub(crate) fn member(&self, owner: &str) -> HashMap<String, JobStage> {
        self.0
            .lock()
            .unwrap()
            .values()
            .filter(|e| e.owner == owner && e.visible && !e.cancel.is_cancelled())
            .map(|e| (e.asset.clone(), e.stage))
            .collect()
    }
    pub(crate) fn memory_wait(&self, owner: &str, asset: &str) -> Option<MemoryWait> {
        self.0
            .lock()
            .unwrap()
            .values()
            .find(|e| {
                e.owner == owner
                    && e.asset == asset
                    && e.visible
                    && !e.cancel.is_cancelled()
                    && e.stage == JobStage::WaitingResources
            })
            .and_then(|e| e.memory_wait)
    }
    pub(super) fn counts(&self) -> (usize, usize) {
        let entries = self.0.lock().unwrap();
        let count = |s| entries.values().filter(|e| e.stage == s).count();
        (count(JobStage::Encoding), count(JobStage::WaitingResources))
    }
}
// A detached blocking codec keeps its trace and reservation until it exits.
// Generation keys isolate retries of the same asset.
pub(crate) struct Trace {
    app: App,
    id: Uuid,
}
impl Trace {
    pub(crate) fn start(app: &App, g: &super::Grant, asset: &str) -> Arc<Self> {
        let id = Uuid::new_v4();
        app.resources.stages.0.lock().unwrap().insert(
            id,
            Entry {
                memory_wait: None,
                owner: g.owner.clone(),
                asset: asset.into(),
                stage: JobStage::Reading,
                since: Instant::now(),
                cancel: g.cancel.clone(),
                visible: true,
            },
        );
        super::changed(app, &g.owner);
        Arc::new(Self {
            app: app.clone(),
            id,
        })
    }
    pub(super) fn detach(&self) {
        // A backup can interrupt a task without cancelling its authorization.
        // Hide the old stage from members even if the blocking codec is still running.
        if let Some(e) = self
            .app
            .resources
            .stages
            .0
            .lock()
            .unwrap()
            .get_mut(&self.id)
        {
            e.visible = false;
        }
    }
    pub(super) fn memory_wait(&self, wait: Option<MemoryWait>) {
        let mut map = self.app.resources.stages.0.lock().unwrap();
        if let Some(e) = map.get_mut(&self.id)
            && e.memory_wait != wait
        {
            let changed = e.memory_wait.is_some() != wait.is_some()
                || e.memory_wait.zip(wait).is_some_and(|(old, new)| {
                    old.available.abs_diff(new.available) >= 16 || old.required != new.required
                });
            if changed {
                e.memory_wait = wait;
                super::changed(&self.app, &e.owner);
            }
        }
    }
    pub(crate) fn set(&self, stage: JobStage) {
        let mut map = self.app.resources.stages.0.lock().unwrap();
        if let Some(e) = map.get_mut(&self.id)
            && e.stage != stage
        {
            tracing::debug!(stage=?e.stage,ms=e.since.elapsed().as_millis() as u64,"media stage");
            e.memory_wait = None;
            e.stage = stage;
            e.since = Instant::now();
            super::changed(&self.app, &e.owner);
        }
    }
}
impl Drop for Trace {
    fn drop(&mut self) {
        if let Some(e) = self.app.resources.stages.0.lock().unwrap().remove(&self.id) {
            tracing::debug!(stage=?e.stage,ms=e.since.elapsed().as_millis() as u64,"media stage");
            super::changed(&self.app, &e.owner);
        }
    }
}

#[test]
fn detached_and_cancelled_stages_stay_out_of_member_views() {
    let stages = Stages::default();
    let visible = CancellationToken::new();
    let cancelled = CancellationToken::new();
    cancelled.cancel();
    for (owner, asset, cancel, active) in [
        ("owner", "a", visible.clone(), true),
        ("other", "b", visible.clone(), true),
        ("owner", "c", cancelled, true),
        ("owner", "d", visible, false),
    ] {
        stages.0.lock().unwrap().insert(
            Uuid::new_v4(),
            Entry {
                memory_wait: None,
                owner: owner.into(),
                asset: asset.into(),
                cancel,
                visible: active,
                stage: JobStage::Encoding,
                since: Instant::now(),
            },
        );
    }
    assert_eq!(
        stages.member("owner"),
        HashMap::from([("a".to_string(), JobStage::Encoding)])
    );
    assert_eq!(stages.counts(), (4, 0));
}
