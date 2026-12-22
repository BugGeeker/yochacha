use crate::http::error::{Result, bad, missing};
use crate::jobs::Grant;
use crate::state::now;
use axum::Router;
use axum::body::{Body, Bytes};
use axum::extract::State;
use axum::http::{HeaderMap, header};
use axum::response::Response;
use axum::routing::get;
use std::ops::Deref;
use tokio_util::sync::CancellationToken;
use yo_crypto as crypto;
use yo_crypto::Key;
use yo_domain::Span;
use yo_media::Source;
use yo_storage::Store;

/// 每个转码输入仅暴露一个不可变对象，监听回环地址，授权经 stdin 送入子进程。
pub struct Input {
    source: Source,
    stop: CancellationToken,
}

impl Deref for Input {
    type Target = Source;
    fn deref(&self) -> &Source {
        &self.source
    }
}

impl Drop for Input {
    fn drop(&mut self) {
        self.stop.cancel()
    }
}

#[derive(Clone)]
enum Content {
    Library {
        store: Store,
        v: String,
        key: Option<Key>,
    },
    Memory(Bytes),
}

#[derive(Clone)]
struct Handle {
    content: Content,
    size: u64,
    token: String,
    stop: CancellationToken,
    end: i64,
}

impl Input {
    pub async fn start(
        store: Store,
        v: &str,
        key: Option<Key>,
        size: u64,
        format: &'static str,
        g: &Grant,
    ) -> Result<Self> {
        Self::serve(
            Content::Library {
                store,
                v: v.to_owned(),
                key,
            },
            size,
            format,
            g,
        )
        .await
    }
    pub(super) async fn memory(bytes: Bytes, g: &Grant) -> Result<Self> {
        let size = bytes.len() as u64;
        Self::serve(Content::Memory(bytes), size, "mov", g).await
    }
    async fn serve(content: Content, size: u64, format: &'static str, g: &Grant) -> Result<Self> {
        let stop = g.cancel.child_token();
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
            .await
            .map_err(|_| bad("无法初始化转码流"))?;
        let url = format!(
            "http://{}/source",
            listener.local_addr().map_err(|_| bad("转码地址无效"))?
        );
        let authorization = crypto::encode(&crypto::random());
        let state = Handle {
            content,
            size,
            token: authorization.clone(),
            stop: stop.clone(),
            end: g.end,
        };
        let router = Router::new().route("/source", get(read)).with_state(state);
        let done = stop.clone();
        tokio::spawn(async move {
            let _ = axum::serve(listener, router)
                .with_graceful_shutdown(done.cancelled_owned())
                .await;
        });
        Ok(Self {
            source: Source {
                url,
                authorization,
                format,
            },
            stop,
        })
    }
}

async fn read(State(s): State<Handle>, h: HeaderMap) -> Result<Response> {
    if s.stop.is_cancelled()
        || s.end <= now()
        || h.get("x-task").and_then(|v| v.to_str().ok()) != Some(&s.token)
    {
        return Err(missing());
    }
    let range = h.get(header::RANGE).and_then(|v| v.to_str().ok());
    let Some(span) = Span::parse(range, s.size) else {
        return Ok(crate::http::range::unsatisfied(s.size));
    };
    let response = crate::http::range::headers(span, s.size, range.is_some())
        .header(header::CACHE_CONTROL, "no-store");
    let mut r = match s.content {
        Content::Memory(bytes) => {
            // Serve zero-copy ranges from this asset only. No filesystem
            // path or library key is available to the AVIF decoder.
            let stream = async_stream::stream! {
                let mut pos=span.start;
                while pos<=span.end && !s.stop.is_cancelled() && s.end>now(){
                    let next=(pos+256*1024).min(span.end+1);
                    yield Ok::<_,std::io::Error>(bytes.slice(pos as usize..next as usize));
                    pos=next;
                }
            };
            return Ok(response.body(Body::from_stream(stream)).unwrap());
        }
        Content::Library { store, v, key } => store.read(&v, key, s.size).await?,
    };
    let stream = chunks(span, s.stop, s.end, now, async move |pos, end| {
        r.part(pos, end).await
    });
    Ok(response.body(Body::from_stream(stream)).unwrap())
}

// 授权在开始读取每块时判定。取消仍在输出前复查。
fn chunks(
    span: Span,
    stop: CancellationToken,
    end: i64,
    clock: impl Fn() -> i64,
    mut part: impl AsyncFnMut(u64, u64) -> yo_storage::Result<Vec<u8>>,
) -> impl futures_util::Stream<Item = std::io::Result<Bytes>> {
    async_stream::stream! {
        let mut pos=span.start;
        while pos<=span.end && !stop.is_cancelled() && end>clock(){
            let Ok(data)=part(pos,span.end).await else{break};
            if stop.is_cancelled(){break}
            pos+=data.len() as u64;
            yield Ok(Bytes::from(data));
        }
    }
}

#[tokio::test]
async fn deadline_during_read_preserves_in_flight_part_only() {
    use futures_util::StreamExt;
    let clock = std::cell::Cell::new(9);
    let mut stream = Box::pin(chunks(
        Span { start: 0, end: 1 },
        CancellationToken::new(),
        10,
        || clock.get(),
        async |_, _| {
            clock.set(10);
            Ok(vec![1])
        },
    ));
    assert_eq!(stream.next().await.unwrap().unwrap().len(), 1);
    assert!(stream.next().await.is_none());
}
