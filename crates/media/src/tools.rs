use tokio::process::Command;
/// 检查本机工具实际列出的编码器。缺少依赖时仍保留原始文件读取能力。
pub async fn missing_tools() -> Vec<&'static str> {
    let mut missing = vec![];
    // FFprobe 需要从标准输入读取任务头，避免凭据出现在进程参数中。
    for (tool, args) in [
        ("ffprobe", &["-/headers", "/dev/stdin", "-version"][..]),
        ("ffmpeg", &["-encoders"][..]),
    ] {
        let result = tokio::time::timeout(
            std::time::Duration::from_secs(5),
            Command::new(tool)
                .env_clear()
                .env("PATH", std::env::var_os("PATH").unwrap_or_default())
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
