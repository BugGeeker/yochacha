mod broker;
mod managed;
pub(crate) use managed::with_origin;
use managed::{editable, managed};
mod signing;
mod tickets;
use crate::{
    auth::User,
    backup,
    http::error::{Reply, Result, bad, conflict, denied},
    state::{App, id, now},
};
use axum::{Json, extract::State, http::HeaderMap};
pub(crate) use broker::{activate, listen};
use serde::{Deserialize, Serialize};
use std::{
    env,
    path::{Path, PathBuf},
    sync::{Arc, RwLock},
};
use tokio::sync::Semaphore;
use utoipa::ToSchema;
use utoipa_axum::{router::OpenApiRouter, routes};
use yo_crypto as crypto;

pub fn routes() -> OpenApiRouter<App> {
    OpenApiRouter::new()
        .routes(routes!(settings, save))
        .routes(routes!(tickets::issue))
        .routes(routes!(tickets::probe))
        .layer(axum::extract::DefaultBodyLimit::max(16384))
}

#[derive(Clone, Serialize, Deserialize, ToSchema, PartialEq)]
#[serde(rename_all = "lowercase")]
enum Provider {
    Hmac,
    Cloudflare,
    Cloudfront,
    Aliyun,
    Tencent,
}

#[derive(Clone, Serialize, Deserialize, ToSchema, PartialEq)]
pub(super) struct Distribution {
    enabled: bool,
    provider: Provider,
    edge: String,
    origin: String,
    header: String,
    images: bool,
    videos: bool,
    thumbs: bool,
    fallback: bool,
    blocks: u64,
    ttl: i64,
    days: i64,
    #[serde(default = "parallel_default")]
    parallel: u8,
    #[serde(default = "prefetch_default")]
    prefetch: u8,
    #[serde(default = "timeout_default")]
    timeout: u8,
}
fn parallel_default() -> u8 {
    3
}
fn prefetch_default() -> u8 {
    2
}
fn timeout_default() -> u8 {
    15
}
impl Default for Distribution {
    fn default() -> Self {
        Self {
            enabled: false,
            provider: Provider::Hmac,
            edge: String::new(),
            origin: String::new(),
            header: "Yochacha-Origin-Auth".into(),
            images: true,
            videos: true,
            thumbs: true,
            fallback: false,
            blocks: 4,
            ttl: 600,
            days: 30,
            parallel: parallel_default(),
            prefetch: prefetch_default(),
            timeout: timeout_default(),
        }
    }
}
fn trusted_site(url: &str) -> bool {
    if env::var("YOCHACHA_CDN_LOCAL").as_deref() == Ok("1")
        && url
            .strip_prefix("http://127.0.0.1:")
            .is_some_and(|p| p.parse::<u16>().is_ok())
    {
        return true;
    }
    let Some(host) = url.strip_prefix("https://") else {
        return false;
    };
    host.len() <= 253
        && host.contains('.')
        && host.split('.').all(|part| {
            !part.is_empty()
                && part.len() <= 63
                && !part.starts_with('-')
                && !part.ends_with('-')
                && part
                    .bytes()
                    .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
        })
        && host
            .rsplit('.')
            .next()
            .unwrap()
            .bytes()
            .all(|b| b.is_ascii_lowercase())
}
pub(crate) fn sites() -> Vec<String> {
    env::var("YOCHACHA_CDN_SITES")
        .unwrap_or_default()
        .split(',')
        .map(str::trim)
        .filter(|s| trusted_site(s))
        .map(String::from)
        .collect()
}
impl Distribution {
    fn valid(&self) -> bool {
        let allowed = sites();
        (self.provider != Provider::Cloudfront || signing::cloudfront().is_some())
            && [&self.edge, &self.origin].iter().all(|url| {
                if editable() {
                    trusted_site(url) && !url.ends_with(".localhost") && !url.ends_with(".local")
                } else {
                    allowed.contains(url)
                }
            })
            && self.edge != self.origin
            && matches!(self.blocks, 1 | 2 | 4 | 8 | 16)
            && (60..=3600).contains(&self.ttl)
            && (1..=4).contains(&self.parallel)
            && (1..=4).contains(&self.prefetch)
            && (5..=60).contains(&self.timeout)
            && (1..=365).contains(&self.days)
            && (self.images || self.videos || self.thumbs)
            && (self.header.to_lowercase().starts_with("yochacha-")
                || self.header.to_lowercase().starts_with("x-cdn-"))
            && self.header.len() <= 64
            && !self.header.ends_with('-')
            && self
                .header
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'-')
    }
    fn selected(&self, purpose: &str, mime: &str) -> bool {
        if purpose == "thumb" {
            self.thumbs
        } else if mime == "application/pdf" {
            false
        } else if mime.starts_with("video/") {
            self.videos
        } else {
            self.images
        }
    }
}

#[derive(Clone, Serialize, Deserialize, Default)]
struct Config {
    #[serde(skip)]
    blocked: bool,
    public: Distribution,
    namespace: String,
    #[serde(default)]
    revision: String,
    auth: String,
    previous: Option<(String, i64)>,
    signer: String,
}
#[derive(Serialize, ToSchema)]
struct CdnSettings {
    revision: String,
    config: Distribution,
    configured: bool,
    available: bool,
    managed: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    managed_port: Option<u16>,
    editable: bool,
    invalid: bool,
    sites: Vec<String>,
    cloudfront_id: Option<String>,
    origin_key: Option<String>,
    signing_key: Option<String>,
}
#[derive(Deserialize, ToSchema)]
struct CdnChange {
    revision: String,
    proof: Option<Vec<u8>>,
    config: Distribution,
    password: String,
    rotate_origin: bool,
    rotate_signing: bool,
}
struct Probe {
    scope: String,
    path: String,
    expires: i64,
    cipher: Vec<u8>,
}
pub(crate) struct Service {
    file: PathBuf,
    key: Option<crypto::Key>,
    config: RwLock<Arc<Config>>,
    limit: Semaphore,
    reading: std::sync::Mutex<std::collections::HashMap<String, i64>>,

    probe: RwLock<Option<Probe>>,
}
impl Service {
    pub(crate) fn load(data: &Path, secure: bool) -> Self {
        let file = data.join("distribution.sealed");
        let key = if managed() {
            managed::load(&file)
        } else {
            match env::var_os("YOCHACHA_CDN_KEY_FILE") {
                Some(path) => std::fs::read_to_string(path).ok(),
                None => env::var("YOCHACHA_CDN_KEY").ok(),
            }
            .and_then(|s| crypto::decode(&s).ok())
            .filter(|_| env::var_os("YOCHACHA_CDN_SOCKET").is_some())
            .filter(|_| {
                secure
                    || (env::var("YOCHACHA_CDN_LOCAL").as_deref() == Ok("1")
                        && env::var("YOCHACHA_BIND").is_ok_and(|v| v.starts_with("127.0.0.1:")))
            })
        };
        let mut cfg = Config::default();
        if file.try_exists().unwrap_or(true) {
            let loaded = key
                .as_ref()
                .and_then(|k| crypto::open(k, "distribution/v1", &std::fs::read(&file).ok()?).ok())
                .and_then(|v| serde_json::from_slice::<Config>(&v).ok());
            if let Some(c) = loaded {
                cfg = c;
            } else {
                tracing::warn!("CDN 配置无法解密，请检查密钥，暂停分发");
                return Self::new(file, None, cfg, true);
            }
        }
        let blocked = cfg.public.enabled && !cfg.public.valid();
        if blocked {
            cfg.public.enabled = false
        }
        Self::new(file, key, cfg, blocked)
    }
    fn new(file: PathBuf, key: Option<crypto::Key>, cfg: Config, blocked: bool) -> Self {
        Self {
            file,
            key,

            config: RwLock::new(Arc::new(Config { blocked, ..cfg })),
            limit: Semaphore::new(8),
            reading: Default::default(),
            probe: Default::default(),
        }
    }
    // 仅延后自动回收，不能阻止用户删除、撤权或锁定。
    fn hold(&self, v: &str) -> bool {
        let mut active = self.reading.lock().unwrap();
        let time = now();
        if active.len() >= 4096 {
            active.retain(|_, until| *until > time);
            if active.len() >= 4096 && !active.contains_key(v) {
                return false;
            }
        }
        active.insert(v.to_owned(), time + 120);
        true
    }
    pub(crate) fn reading(&self, v: &str) -> bool {
        self.reading
            .lock()
            .unwrap()
            .get(v)
            .is_some_and(|end| *end > now())
    }
    fn current(&self) -> Arc<Config> {
        self.config.read().unwrap().clone()
    }
    fn blocked(&self) -> bool {
        self.current().blocked
    }
    pub fn enabled(&self) -> bool {
        self.blocked() || self.current().public.enabled
    }
    pub fn fallback(&self) -> bool {
        !self.blocked() && self.current().public.fallback
    }
    pub(crate) fn sources(&self) -> String {
        if !editable() {
            return sites().join(" ");
        }
        let c = self.current();
        let d = &c.public;
        if d.valid() {
            format!("{} {}", d.edge, d.origin)
        } else {
            String::new()
        }
    }
    pub(crate) fn worker_revision(&self) -> Option<String> {
        let c = self.current();
        (editable() && c.public.enabled).then(|| c.revision.clone())
    }
    fn view(&self) -> CdnSettings {
        let c = self.current();
        CdnSettings {
            config: c.public.clone(),
            revision: c.revision.clone(),
            configured: !c.auth.is_empty(),
            available: self.key.is_some(),
            managed: managed(),
            managed_port: env::var("YOCHACHA_BIND")
                .ok()
                .and_then(|addr| addr.parse::<std::net::SocketAddr>().ok())
                .map(|addr| addr.port())
                .filter(|port| managed() && *port != 0),
            editable: editable(),
            invalid: self.blocked(),
            sites: sites(),
            cloudfront_id: signing::cloudfront().map(|(id, _)| id.clone()),
            origin_key: None,
            signing_key: None,
        }
    }
}
#[utoipa::path(get,path="/admin/cdn",operation_id="cdnSettings",responses((status=200,body=CdnSettings)))]
async fn settings(State(app): State<App>, u: User) -> Reply<CdnSettings> {
    u.admin()?;
    Ok(Json(app.cdn.view()))
}
#[utoipa::path(post,path="/admin/cdn",operation_id="saveCdn",request_body=CdnChange,responses((status=200,body=CdnSettings)))]
async fn save(
    State(app): State<App>,
    u: User,
    h: HeaderMap,
    Json(change): Json<CdnChange>,
) -> Reply<CdnSettings> {
    u.admin()?;
    let service = &app.cdn;
    let key = service
        .key
        .as_ref()
        .ok_or_else(|| bad("请检查部署密钥与本机套接字配置"))?;
    backup::verify(&app, &h, change.password).await?;
    let _gate = app.gate.lock().await;
    u.check()?;
    let mut cfg = (*service.current()).clone();
    if change.revision != cfg.revision {
        return Err(conflict("设置已由其他页面修改，请重新打开设置"));
    }
    let d = change.config;
    if !u.encrypted
        || !d.valid()
        || managed::gallery_site(&h, &d.edge)
        || managed::gallery_site(&h, &d.origin)
    {
        return Err(bad(
            "需要加密库、两个不同的许可地址和有效的分片、期限及回源头",
        ));
    }
    if d.enabled
        && (cfg.auth.is_empty()
            || (change.rotate_origin && (!cfg.public.enabled || d != cfg.public))
            || change.rotate_signing
            || cfg.public.origin != d.origin
            || cfg.public.header != d.header
            || (matches!(d.provider, Provider::Aliyun | Provider::Tencent)
                && d.ttl != cfg.public.ttl)
            || cfg.public.edge != d.edge
            || cfg.public.provider != d.provider)
    {
        return Err(conflict("请先停用并保存配置，完成边缘配置后再启用"));
    }
    if d.enabled && !cfg.public.enabled {
        let mut expected = cfg.public.clone();
        expected.enabled = true;
        if d != expected
            || !service.probe.read().unwrap().as_ref().is_some_and(|p| {
                p.scope == u.probe_scope()
                    && p.expires > now()
                    && change.proof.as_ref() == Some(&p.cipher)
            })
        {
            return Err(conflict("请先使用当前会话测试已保存的配置，两分钟内启用"));
        }
    }
    cfg.blocked = false;
    cfg.revision = id();
    let changed = cfg.public.provider != d.provider
        || cfg.public.edge != d.edge
        || cfg.public.origin != d.origin;
    let origin = change.rotate_origin || cfg.auth.is_empty() || changed;
    let signing = d.provider != Provider::Cloudfront
        && (change.rotate_signing || cfg.signer.is_empty() || changed);
    if origin {
        cfg.previous = (!changed && !cfg.auth.is_empty()).then(|| (cfg.auth.clone(), now() + 600));
        cfg.auth = crypto::encode(&crypto::random());
    }
    if signing {
        cfg.signer = signing::secret()
    }
    if d.provider == Provider::Cloudfront {
        cfg.signer.clear()
    }
    if cfg.namespace.is_empty() || changed || signing {
        cfg.namespace = id()
    }
    cfg.public = d;
    let bytes = zeroize::Zeroizing::new(serde_json::to_vec(&cfg).map_err(|_| denied())?);
    if managed() {
        managed::persist(&service.file, key)?;
    }
    let mut tmp = tempfile::NamedTempFile::new_in(service.file.parent().unwrap())?;
    use std::io::Write;
    tmp.write_all(&crypto::seal(key, "distribution/v1", &bytes)?)?;
    tmp.as_file().sync_all()?;
    tmp.persist(&service.file).map_err(|e| e.error)?;
    #[cfg(unix)]
    if std::fs::File::open(service.file.parent().unwrap())
        .and_then(|dir| dir.sync_all())
        .is_err()
    {
        tracing::warn!("CDN 设置已替换，目录同步失败，请检查卷的持久性")
    }
    *service.config.write().unwrap() = Arc::new(cfg.clone());
    *service.probe.write().unwrap() = None;
    Ok(Json(CdnSettings {
        origin_key: origin.then_some(cfg.auth),
        signing_key: signing.then_some(cfg.signer),
        ..service.view()
    }))
}
