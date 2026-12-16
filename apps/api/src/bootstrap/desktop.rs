// Private inherited stdin/stdout only. Request guards survive until the last
// download byte (or disconnect). Re-read the active generation after a restore.
use crate::state::{App, Inner};
use axum::{
    body::Body,
    extract::Request,
    http::StatusCode,
    middleware::Next,
    response::{IntoResponse, Response},
};
use futures_util::StreamExt;
use std::{
    io::{self, BufRead, Write},
    sync::{Arc, Mutex, Weak},
    time::Duration,
};
use tokio::net::TcpListener;

pub(super) async fn bind(address: &str) -> io::Result<TcpListener> {
    if address.starts_with("[::]:") {
        use socket2::{Domain, Socket, Type};
        let addr = address
            .parse::<std::net::SocketAddr>()
            .map_err(io::Error::other)?;
        let socket = Socket::new(Domain::IPV6, Type::STREAM, None)?;
        // Without exclusive binding Windows can admit the wildcard listener
        // but route 127.0.0.1 (the tray URL) to an existing listener.
        socket.set_exclusive_address(true)?;
        socket.set_only_v6(false)?;
        socket.set_nonblocking(true)?;
        socket.bind(&addr.into())?;
        socket.listen(256)?;
        TcpListener::from_std(socket.into())
    } else {
        TcpListener::bind(address).await
    }
}

#[derive(Default)]
struct State {
    current: Weak<Inner>,
    draining: bool,
    critical: usize,
    transfers: usize,
}
static STATE: std::sync::LazyLock<Mutex<State>> = std::sync::LazyLock::new(Default::default);
pub(super) fn activate(app: &App) {
    STATE.lock().unwrap().current = Arc::downgrade(&app.0)
}
pub(crate) fn stopping() -> bool {
    STATE.lock().unwrap().draining
}
pub(crate) struct Activity<'a> {
    state: &'a Mutex<State>,
    critical: bool,
}
impl Drop for Activity<'_> {
    fn drop(&mut self) {
        let mut s = self.state.lock().unwrap();
        if self.critical {
            s.critical -= 1
        } else {
            s.transfers -= 1
        }
    }
}
fn enter(state: &Mutex<State>, critical: bool) -> Option<Activity<'_>> {
    let mut s = state.lock().unwrap();
    if s.draining {
        return None;
    }
    if critical {
        s.critical += 1
    } else {
        s.transfers += 1
    }
    Some(Activity { state, critical })
}
pub(crate) fn batch() -> Option<Activity<'static>> {
    enter(&STATE, true)
}

pub(super) async fn track(req: Request, next: Next) -> Response {
    let path = req.uri().path();
    let admin = path.starts_with("/api/admin/");
    let critical = admin
        && (path.contains("/backups")
            || path.contains("/restores")
            || path.contains("/libraries/"));
    let transfer = path.starts_with("/api/imports")
        || path.contains("/backup-uploads")
        || path.contains("/downloads/")
        || path.ends_with("/download");
    if !critical && !transfer {
        if stopping() {
            return StatusCode::SERVICE_UNAVAILABLE.into_response();
        }
        return next.run(req).await;
    }
    let Some(mut guard) = enter(&STATE, critical) else {
        return StatusCode::SERVICE_UNAVAILABLE.into_response();
    };
    let response = next.run(req).await;
    if !transfer {
        return response;
    }
    // Background backup downloads may be interrupted. A live export still
    // owns the shared operation lock while it is producing its archive.
    if critical {
        let mut s = guard.state.lock().unwrap();
        s.critical -= 1;
        s.transfers += 1;
        guard.critical = false;
    }
    let (parts, body) = response.into_parts();
    let stream = body.into_data_stream().map(move |chunk| {
        let _hold = &guard;
        chunk
    });
    Response::from_parts(parts, Body::from_stream(stream))
}

async fn status(state: &Mutex<State>) -> &'static str {
    let app = {
        let mut s = state.lock().unwrap();
        s.draining = true;
        if s.critical > 0 {
            return "WAIT";
        }
        let Some(app) = s.current.upgrade() else {
            return "IDLE";
        };
        App(app)
    };
    let Ok(_operation) = app.backup.operation.try_lock() else {
        return "WAIT";
    };
    let _gate = app.gate.lock().await;
    let jobs = if app.db.is_closed() {
        false
    } else {
        sqlx::query_scalar::<_, bool>(
            "SELECT EXISTS(SELECT 1 FROM jobs WHERE state IN ('running','pending'))",
        )
        .fetch_one(&app.db)
        .await
        .unwrap_or(true)
    };
    let s = state.lock().unwrap();
    if !Weak::ptr_eq(&s.current, &Arc::downgrade(&app.0)) || s.critical > 0 {
        return "WAIT";
    }
    if jobs || s.transfers > 0 || !app.readers.lock().unwrap().is_empty() {
        "CONFIRM"
    } else {
        "IDLE"
    }
}

pub(super) async fn commands() {
    let (tx, mut rx) = tokio::sync::mpsc::channel(4);
    std::thread::spawn(move || {
        for line in io::stdin().lock().lines().map_while(Result::ok) {
            if tx.blocking_send(line).is_err() {
                break;
            }
        }
    });
    let reply = |s: &str| writeln!(io::stdout().lock(), "{s}");
    if reply("READY").is_ok() {
        while let Some(line) = rx.recv().await {
            let message = match line.trim_start_matches('\u{feff}') {
                "PREPARE" => status(&STATE).await,
                "CANCEL" => {
                    STATE.lock().unwrap().draining = false;
                    "RESUMED"
                }
                "STOP" if stopping() => break,
                _ => "ERROR",
            };
            if reply(message).is_err() {
                break;
            }
        }
    }
    // An orphan must not keep serving. Let a committed restore or batch finish.
    while status(&STATE).await == "WAIT" {
        tokio::time::sleep(Duration::from_millis(250)).await
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn wildcard_requires_both_loopbacks_and_recovers_after_release() {
        use std::io::ErrorKind;
        for endpoint in ["127.0.0.1:0", "[::1]:0", "[::]:0"] {
            let occupied = TcpListener::bind(endpoint).await.unwrap();
            let port = occupied.local_addr().unwrap().port();
            let address = format!("[::]:{port}");
            let err = bind(&address).await.unwrap_err();
            assert!(
                matches!(
                    err.kind(),
                    ErrorKind::AddrInUse | ErrorKind::PermissionDenied
                ),
                "{err}"
            );
            drop(occupied);
            let recovered = bind(&address).await.unwrap();
            for host in ["127.0.0.1", "[::1]"] {
                let endpoint = format!("{host}:{port}");
                assert!(TcpListener::bind(&endpoint).await.is_err());
                let client = tokio::net::TcpStream::connect(&endpoint).await.unwrap();
                drop(client);
            }
            drop(recovered);
        }
    }

    #[tokio::test]
    async fn drain_waits_for_batches_and_cancel_reopens_admission() {
        // Concurrent layout tests run real migration batches on the process state.
        let state = Mutex::new(State::default());
        let batch = enter(&state, true).unwrap();
        assert_eq!(status(&state).await, "WAIT");
        assert!(enter(&state, false).is_none());
        drop(batch);
        assert_eq!(status(&state).await, "IDLE");
        state.lock().unwrap().draining = false;
        let upload = enter(&state, false).unwrap();
        assert_eq!(state.lock().unwrap().transfers, 1);
        drop(upload);
        assert_eq!(state.lock().unwrap().transfers, 0);
    }
}
