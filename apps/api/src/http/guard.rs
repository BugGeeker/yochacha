use crate::http::error::denied;
use axum::http::header;
use axum::response::{IntoResponse, Response};

pub(super) async fn guard(
    axum::extract::State(app): axum::extract::State<crate::state::App>,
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
    // 仅对 Vite 带内容指纹的静态文件启用长期缓存。
    let worker = req.uri().path() == "/media-worker.js";
    let bundle = req
        .uri()
        .path()
        .strip_prefix("/assets/")
        .is_some_and(|file| {
            let Some(stem) = file
                .strip_suffix(".js")
                .or_else(|| file.strip_suffix(".css"))
            else {
                return false;
            };
            let bytes = stem.as_bytes();
            !stem.contains('/')
                && bytes.len() > 9
                && bytes[bytes.len() - 9] == b'-'
                && bytes[bytes.len() - 8..]
                    .iter()
                    .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
        });
    let mut r = next.run(req).await;
    let cacheable = bundle
        && r.status().is_success()
        && r.headers()
            .get(header::CONTENT_TYPE)
            .and_then(|h| h.to_str().ok())
            .is_some_and(|t| {
                matches!(t, "text/javascript" | "application/javascript" | "text/css")
            });
    let preview = r
        .extensions()
        .get::<crate::media::PrivatePreview>()
        .is_some();
    let h = r.headers_mut();
    if preview {
        h.insert(header::VARY, "Cookie".parse().unwrap());
        h.insert(
            header::CACHE_CONTROL,
            "private, no-cache, must-revalidate".parse().unwrap(),
        );
    } else if cacheable {
        h.insert(header::VARY, "Accept-Encoding".parse().unwrap());
        h.insert(
            header::CACHE_CONTROL,
            "public, max-age=31536000, immutable".parse().unwrap(),
        );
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
