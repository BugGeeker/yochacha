use crate::http::error::denied;
use axum::http::header;
use axum::response::{IntoResponse, Response};

fn fingerprinted(path: &str) -> bool {
    let Some((stem, ext)) = path
        .strip_prefix("/assets/")
        .and_then(|f| f.rsplit_once('.'))
    else {
        return false;
    };
    let bytes = stem.as_bytes();
    matches!(
        ext,
        "js" | "css" | "woff2" | "woff" | "svg" | "png" | "jpg" | "webp" | "avif" | "mp4" | "wasm"
    ) && !stem.contains('/')
        && bytes.len() > 9
        && bytes[bytes.len() - 9] == b'-'
        && bytes[bytes.len() - 8..]
            .iter()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
}

pub(super) async fn guard(
    axum::extract::State(app): axum::extract::State<crate::state::App>,
    req: axum::extract::Request,
    next: axum::middleware::Next,
) -> Response {
    if !req.uri().path().starts_with("/api/") {
        return respond(app, req, next).await;
    }
    let user = crate::auth::cached(&app, req.headers()).await;
    let language = super::language::choose(
        user.as_ref().and_then(|u| u.locale.as_deref()),
        req.headers(),
    );
    let mut response = super::language::LANGUAGE
        .scope(language, respond(app, req, next))
        .await;
    if response
        .headers()
        .get(header::CONTENT_TYPE)
        .is_some_and(|v| v.as_bytes().starts_with(b"application/json"))
    {
        response.headers_mut().insert(
            header::CONTENT_LANGUAGE,
            header::HeaderValue::from_static(language),
        );
    }
    response
}

async fn respond(
    app: crate::state::App,
    req: axum::extract::Request,
    next: axum::middleware::Next,
) -> Response {
    if !matches!(
        *req.method(),
        axum::http::Method::GET | axum::http::Method::HEAD
    ) && req.headers().get("x-yochacha").is_none_or(|v| v != "1")
    {
        return denied().into_response();
    }
    let path = req.uri().path();
    let api = path.starts_with("/api/");

    let worker = path == "/media-worker.js";
    let icon = matches!(
        path,
        "/favicon.svg" | "/favicon.ico" | "/apple-touch-icon.png"
    );
    let bundle = fingerprinted(path);
    let page = !path.starts_with("/assets/") && !path.starts_with("/api/") && !worker && !icon;
    let mut r = if let Some(rejection) =
        app.login_limits
            .throttle(req.method(), path, req.headers(), app.secure)
    {
        rejection
    } else {
        next.run(req).await
    };
    // Axum extractor rejections otherwise expose English diagnostics, sometimes
    // including the submitted value. Preserve the status and protocol headers.
    if api
        && r.status().is_client_error()
        && r.headers()
            .get(header::CONTENT_TYPE)
            .is_some_and(|v| v.as_bytes().starts_with(b"text/plain"))
    {
        let status = r.status();
        let key = match status {
            axum::http::StatusCode::PAYLOAD_TOO_LARGE => "请求内容过大",
            axum::http::StatusCode::UNSUPPORTED_MEDIA_TYPE => "不支持的请求格式",
            _ => "请求参数无效",
        };
        let mut localized = super::error::Error(status, key).into_response();
        if let Some(allow) = r.headers().get(header::ALLOW) {
            localized.headers_mut().insert(header::ALLOW, allow.clone());
        }
        r = localized;
    }
    let mime = r
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|h| h.to_str().ok())
        .and_then(|s| s.split(';').next())
        .unwrap_or("");
    // Missing assets can return the SPA shell. Never mark that fallback immutable.
    let static_cache = if !r.status().is_success() {
        None
    } else if bundle
        && matches!(
            mime,
            "text/javascript"
                | "application/javascript"
                | "text/css"
                | "font/woff2"
                | "font/woff"
                | "image/svg+xml"
                | "image/png"
                | "image/jpeg"
                | "image/webp"
                | "image/avif"
                | "video/mp4"
                | "application/wasm"
        )
    {
        Some("public, max-age=31536000, immutable")
    } else if icon
        && matches!(
            mime,
            "image/svg+xml" | "image/png" | "image/x-icon" | "image/vnd.microsoft.icon"
        )
    {
        Some("public, max-age=86400")
    } else if page && mime == "text/html" {
        Some("private, max-age=60, must-revalidate")
    } else {
        None
    };
    let preview = r
        .extensions()
        .get::<crate::media::PrivatePreview>()
        .is_some();
    let r_status = r.status();
    let h = r.headers_mut();
    if preview {
        h.insert(header::VARY, "Cookie".parse().unwrap());
        h.insert(
            header::CACHE_CONTROL,
            "private, no-cache, must-revalidate".parse().unwrap(),
        );
    } else if let Some(policy) = static_cache {
        h.insert(header::VARY, "Accept-Encoding".parse().unwrap());
        h.insert(
            header::CACHE_CONTROL,
            header::HeaderValue::from_static(policy),
        );
    } else if r_status == axum::http::StatusCode::NOT_MODIFIED && (page || icon || bundle) {
        // Keep the policy of the cached representation on Last-Modified validation.
        h.insert(header::VARY, "Accept-Encoding".parse().unwrap());
    } else {
        h.insert(header::CACHE_CONTROL, "no-store".parse().unwrap());
    }
    h.insert(header::X_CONTENT_TYPE_OPTIONS, "nosniff".parse().unwrap());
    h.insert(header::CONTENT_SECURITY_POLICY, "default-src 'self'; img-src 'self' data: blob:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; style-src 'self' 'unsafe-inline'; form-action 'self'".parse().unwrap());
    if worker {
        let sources = app.cdn.sources();
        if let Ok(csp) = format!(
            "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; connect-src 'self' {sources}"
        )
        .parse()
        {
            h.insert(header::CONTENT_SECURITY_POLICY, csp);
        }
    }
    h.insert(header::X_FRAME_OPTIONS, "DENY".parse().unwrap());
    h.insert(header::REFERRER_POLICY, "no-referrer".parse().unwrap());
    h.insert(
        "cross-origin-resource-policy",
        "same-origin".parse().unwrap(),
    );
    r
}
