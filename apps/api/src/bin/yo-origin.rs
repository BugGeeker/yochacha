// 独立二进制。没有 App、SQLite、会话、媒体密钥或解密路径。
#[cfg(unix)]
#[path = "../origin.rs"]
mod origin;
#[cfg(unix)]
use std::{env, path::PathBuf};
#[cfg(unix)]
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpListener, UnixStream},
};
#[cfg(windows)]
fn main() -> std::process::ExitCode {
    eprintln!("Windows 仅支持内置回源");
    std::process::ExitCode::FAILURE
}
#[cfg(unix)]
#[tokio::main]
async fn main() -> std::io::Result<()> {
    let dir = PathBuf::from(env::var_os("YOCHACHA_MEDIA").expect("缺少媒体目录"));
    let socket = PathBuf::from(env::var_os("YOCHACHA_CDN_SOCKET").expect("缺少发布套接字"));
    let router = origin::router(dir, move |data| {
        let socket = socket.clone();
        Box::pin(async move {
            let mut socket = UnixStream::connect(socket).await.ok()?;
            socket.write_all(&data).await.ok()?;
            socket.shutdown().await.ok()?;
            let mut data = Vec::new();
            socket.take(8192).read_to_end(&mut data).await.ok()?;
            Some(data)
        })
    });
    let listener = TcpListener::bind(
        env::var("YOCHACHA_CDN_BIND").unwrap_or_else(|_| "127.0.0.1:4381".into()),
    )
    .await?;
    axum::serve(listener, router).await
}
