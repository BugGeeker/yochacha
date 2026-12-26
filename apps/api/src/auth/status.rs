use crate::auth::lookup;
use crate::backup::Task;
use crate::http::error::Result;
use crate::imports::settings::Processing;
use crate::state::App;
use axum::Json;
use axum::extract::State;
use axum::http::HeaderMap;
use sqlx::Row;

#[derive(utoipa::ToSchema, serde::Serialize)]
pub(crate) struct RecoveryKey {
    pub(super) recovery: String,
}

#[derive(utoipa::ToSchema, serde::Serialize)]
pub(crate) struct Account {
    pub(super) id: String,
    pub(super) username: String,
    pub(super) admin: bool,
    pub(super) step: Step,
    #[serde(rename = "rememberMe")]
    pub(super) remember_me: bool,
    #[serde(rename = "expiresAt")]
    pub(super) expires_at: i64,
    #[serde(rename = "sessionId")]
    pub(super) session_id: String,
}

#[derive(utoipa::ToSchema, serde::Serialize)]
#[serde(rename_all = "snake_case")]
#[derive(Copy, Clone, PartialEq, Eq)]
pub(crate) enum Step {
    Ready,
    SetupKey,
    VerifyRecovery,
    ChangePassword,
}

#[derive(utoipa::ToSchema, serde::Serialize)]
#[serde(rename_all = "lowercase")]
#[derive(sqlx::Type)]
#[sqlx(type_name = "TEXT", rename_all = "lowercase")]
enum VideoPosition {
    First,
    Last,
}

#[derive(utoipa::ToSchema, serde::Serialize, serde::Deserialize, sqlx::Type)]
#[serde(rename_all = "lowercase")]
#[sqlx(type_name = "TEXT", rename_all = "lowercase")]
pub(super) enum PrivacyAction {
    Hide,
    Blur,
}

#[derive(utoipa::ToSchema, serde::Serialize, serde::Deserialize, sqlx::Type)]
#[serde(rename_all = "lowercase")]
#[sqlx(type_name = "TEXT", rename_all = "lowercase")]
enum SkinTone {
    Off,
    Natural,
    Peach,
    Sakura,
}

#[derive(utoipa::ToSchema, serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct SkinTonePreference {
    skin_tone: SkinTone,
}

#[utoipa::path(patch,path="/me/skin-tone",operation_id="setSkinTone",request_body=SkinTonePreference,responses((status=200,body=crate::http::error::Success)))]
pub(super) async fn skin_tone(
    State(app): State<App>,
    u: super::User,
    Json(req): Json<SkinTonePreference>,
) -> crate::http::error::Reply {
    u.check()?;
    let mut tx = app.transaction().await?;
    sqlx::query("UPDATE users SET skin_tone=? WHERE id=?")
        .bind(req.skin_tone)
        .bind(&u.id)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    crate::http::error::ok()
}

#[derive(utoipa::ToSchema, serde::Serialize)]
#[serde(rename_all = "camelCase")]
#[derive(Default)]
pub(crate) struct Status {
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    version: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    update_tag: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    performance: Option<crate::jobs::Performance>,
    #[serde(skip_serializing_if = "Option::is_none")]
    workers: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    parallelism: Option<usize>,
    processing: Option<Processing>,
    #[serde(skip_serializing_if = "Option::is_none")]
    cdn: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    cdn_revision: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    fnos_import: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    fpk_ipv6_requested: Option<bool>,
    setup: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    site_locale: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    skin_tone: Option<SkinTone>,
    #[serde(skip_serializing_if = "Option::is_none")]
    locale: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    missing_tools: Option<Vec<String>>,
    #[schema(required)]
    user: Option<Account>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    maintenance: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    reset_failed: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    restore: Option<Option<Task>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    encrypted: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    fixed: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    has_profile_images: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    hours: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    video_position: Option<VideoPosition>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    clean_import_titles: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    auto_hide_gallery: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    privacy_action: Option<PrivacyAction>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    backup_retention_days: Option<i64>,
}

#[utoipa::path(
    get,
    path = "/status",
    operation_id = "getStatus",
    responses((status = 200, body = Status))
)]
pub(super) async fn status(
    State(app): State<App>,
    axum::Extension(updates): axum::Extension<crate::updates::Updates>,
    h: HeaderMap,
) -> Result<Json<Status>> {
    let row =
        sqlx::query("SELECT *,EXISTS(SELECT 1 FROM directory_images) has_images FROM settings")
            .fetch_optional(&app.db)
            .await?;
    let Some(row) = row else {
        return Ok(Json(Status {
            setup: true,
            missing_tools: Some(
                yo_media::missing_tools()
                    .await
                    .into_iter()
                    .map(String::from)
                    .collect(),
            ),
            ..Default::default()
        }));
    };
    let current = lookup(&app, &h).await?;
    let preferences = if let Some(u) = current.as_ref() {
        sqlx::query("SELECT locale, skin_tone, fnos_import FROM users WHERE id=?")
            .bind(&u.id)
            .fetch_optional(&app.db)
            .await?
    } else {
        None
    };
    let ready = current.as_ref().filter(|u| u.step == Step::Ready);
    let processing = match ready {
        Some(u) => Some(Processing::profile(&app.db, &u.id).await?),
        _ => None,
    };
    let admin = ready.is_some_and(|u| u.admin);
    let member = ready.is_some();
    Ok(Json(Status {
        fpk_ipv6_requested: (admin && std::env::var("YOCHACHA_FPK").as_deref() == Ok("1"))
            .then(|| std::env::var("YOCHACHA_FPK_IPV6").as_deref() == Ok("1")),
        fnos_import: (member && crate::imports::fnos::enabled())
            .then(|| admin || preferences.as_ref().is_some_and(|r| r.get("fnos_import"))),
        performance: admin.then(|| row.get("performance")),
        workers: admin.then(|| row.get("workers")),
        parallelism: admin.then(|| app.resources.cores),
        version: current.as_ref().map(|_| env!("CARGO_PKG_VERSION")),
        update_tag: if admin { updates.available() } else { None },
        processing,
        locale: preferences.as_ref().and_then(|p| p.get("locale")),
        skin_tone: preferences.filter(|_| member).map(|p| p.get("skin_tone")),
        site_locale: Some(row.get("locale")),
        cdn_revision: ready.and_then(|_| app.cdn.worker_revision()),
        cdn: (member && app.cdn.enabled() && row.get::<bool, _>("encrypted"))
            .then(|| app.cdn.fallback()),
        user: current.map(|u| u.describe()),
        encrypted: Some(row.get("encrypted")),
        fixed: admin.then(|| row.get("fixed")),
        has_profile_images: admin.then(|| row.get("has_images")),
        hours: member.then(|| row.get("hours")),
        video_position: member.then(|| row.get("video_position")),
        clean_import_titles: member.then(|| row.get("clean_import_titles")),
        auto_hide_gallery: member.then(|| row.get("auto_hide_gallery")),
        privacy_action: member.then(|| row.get("privacy_action")),
        backup_retention_days: admin.then(|| row.get("backup_retention_days")),
        ..Default::default()
    }))
}

impl Status {
    pub(crate) fn maintenance(restore: Option<Task>, reset_failed: bool) -> Self {
        Self {
            maintenance: Some(true),
            reset_failed: reset_failed.then_some(true),
            restore: Some(restore),
            ..Default::default()
        }
    }
}

#[derive(serde::Deserialize, utoipa::ToSchema)]
pub(super) struct Language {
    locale: String,
}
pub(super) fn validate_locale(value: &str) -> Result<()> {
    if matches!(value, "zh-CN" | "zh-TW" | "ja-JP" | "ko-KR" | "en-US") {
        Ok(())
    } else {
        Err(crate::http::error::bad("不支持的语言"))
    }
}
#[utoipa::path(patch,path="/me/language",operation_id="setLanguage",request_body=Language,responses((status=200,body=crate::http::error::Success)))]
pub(super) async fn language(
    State(app): State<App>,
    u: super::User,
    Json(req): Json<Language>,
) -> crate::http::error::Reply {
    validate_locale(&req.locale)?;
    u.check()?;
    let mut tx = app.transaction().await?;
    sqlx::query("UPDATE users SET locale=? WHERE id=?")
        .bind(&req.locale)
        .bind(&u.id)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    for user in app
        .sessions
        .write()
        .await
        .values_mut()
        .filter(|user| user.id == u.id)
    {
        user.locale = Some(req.locale.clone());
    }
    crate::http::error::ok()
}
