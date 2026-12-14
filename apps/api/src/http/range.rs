use axum::{
    http::{StatusCode, header, response::Builder},
    response::{IntoResponse, Response},
};
use yo_domain::Span;

pub(crate) fn unsatisfied(length: u64) -> Response {
    (
        StatusCode::RANGE_NOT_SATISFIABLE,
        [(header::CONTENT_RANGE, format!("bytes */{length}"))],
    )
        .into_response()
}

pub(crate) fn headers(span: Span, length: u64, partial: bool) -> Builder {
    let mut response = Response::builder()
        .header(header::CONTENT_LENGTH, span.length())
        .header(header::ACCEPT_RANGES, "bytes");
    if partial {
        response = response.status(206).header(
            header::CONTENT_RANGE,
            format!("bytes {}-{}/{length}", span.start, span.end),
        )
    }
    response
}
