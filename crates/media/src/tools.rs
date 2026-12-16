use tokio::process::Command;
#[cfg(unix)]
pub(crate) const HEADERS: &str = "/dev/stdin";
#[cfg(windows)]
pub(crate) const HEADERS: &str = "pipe:0";

#[cfg(unix)]
pub fn command(tool: &str) -> Command {
    Command::new(tool)
}
#[cfg(windows)]
pub fn command(tool: &str) -> Command {
    // Resolve packaged binaries relative to the service, never the library or current directory.
    let mut path = std::env::current_exe().expect("无法获取服务目录");
    path.pop();
    let mut cmd = Command::new(path.join("bin").join(format!("{tool}.exe")));
    cmd.creation_flags(0x08000000); // CREATE_NO_WINDOW
    cmd
}

pub(crate) fn ff_command(tool: &str) -> Command {
    let mut cmd = command(tool);
    cmd.env_clear();
    #[cfg(unix)]
    cmd.env("PATH", std::env::var_os("PATH").unwrap_or_default());
    // Winsock needs the Windows system directory to resolve its providers.
    // Do not pass on any proxy settings or service credentials.
    #[cfg(windows)]
    if let Some(root) = std::env::var_os("SystemRoot") {
        cmd.env("SystemRoot", root);
    }
    cmd
}

/// 检查本机工具实际列出的编码器。缺少依赖时仍保留原始文件读取能力。
pub async fn missing_tools() -> Vec<&'static str> {
    let mut missing = vec![];
    // FFprobe 需要从标准输入读取任务头，避免凭据出现在进程参数中。
    for (tool, args) in [
        ("ffprobe", &["-/headers", HEADERS, "-version"][..]),
        ("ffmpeg", &["-encoders"][..]),
    ] {
        let result = tokio::time::timeout(
            std::time::Duration::from_secs(5),
            ff_command(tool)
                .arg("-hide_banner")
                .args(args)
                .stdin(std::process::Stdio::null())
                .kill_on_drop(true)
                .output(),
        )
        .await;
        let Ok(Ok(output)) = result else {
            missing.push(tool);
            continue;
        };
        if !output.status.success() {
            missing.push(if tool == "ffprobe" {
                "ffprobe (-/headers)"
            } else {
                tool
            });
            continue;
        }
        if tool == "ffmpeg" {
            let all = String::from_utf8_lossy(&output.stdout);
            for codec in ["libsvtav1", "libx264", "aac", "png"] {
                if !all
                    .lines()
                    .any(|s| s.split_whitespace().nth(1) == Some(codec))
                {
                    missing.push(codec)
                }
            }
        }
    }
    missing
}
