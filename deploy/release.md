# 统一发布

版本号取自根目录 Cargo.toml。四个精简包、两种 FPK、主镜像与可选的回源镜像使用同一源码提交和版本。Windows 使用 Docker Desktop 的 Linux 容器。

## 本地候选构建

先按 README 安装依赖并完成全部检查。每次打包前重新构建前端。以下示例在 Apple Silicon 上执行，要求 Docker Buildx 能运行两种 Linux 架构。

```sh
pnpm --filter @yochacha/web build
cargo build --release --locked --bins
scripts/pack-native.sh macos-arm64
rustup target add x86_64-apple-darwin
cargo build --release --locked --bins --target x86_64-apple-darwin
scripts/pack-native.sh macos-amd64 target/x86_64-apple-darwin/release
docker buildx build --target binaries --platform linux/amd64,linux/arm64 --output type=local,dest=target/linux .
for arch in amd64 arm64; do
  scripts/pack-native.sh linux-$arch target/linux/linux_$arch
done
version=$(awk -F'"' '/^version = /{print $2;exit}' Cargo.toml)
scripts/pack-fpk.sh "$version" --nosign
```

无签名 FPK 仅供调试。安装前将候选主镜像预载到飞牛主机，镜像标签须与包内 Compose 完全一致。正式包使用已配置开发者证书的 fnpack，或将私钥和证书的绝对路径作为第二、第三个参数。请勿将密钥放入工作区。文件输出到 dist。

## 验收

1. 在同一提交运行 CI 和 Release candidate，首次保持 draft 关闭。检查四个原生包的架构、解压、启动、缺少媒体工具时的阻断、初始化、导入、阅读、视频播放、升级、备份和空目录恢复。
2. 在 Linux amd64、arm64 与 Windows Docker Desktop 上分别验证 Compose 的启动、健康检查、重建保留卷、升级及恢复。有 CDN 时同时验证回源和直连回退。
3. 在两种飞牛实机验证 FPK 安装、启动、停止、重启、升级、卸载保留数据与重装。检查反向代理、令牌读取及卷权限。记录系统版本和验收结果。
4. 检查五种语言、账号隔离、登录与密钥恢复、无缝阅读、灯箱切换、弱网重试、移动端进度条和缩略图。确认源码、镜像和归档均无私人媒体、令牌、旧开发历史和测试数据。

## 发布操作

在 GitHub 的 release 环境配置审核人。变量 FNPACK_URL 指向受信的 Linux amd64 fnpack 可执行文件，FNPACK_SHA256 为独立核对的 SHA-256。密钥 FNPACK_KEY_B64 和 FNPACK_CERT_B64 为对应文件的 Base64。确认 Actions 有 GHCR 写入权限、两项镜像均保持私有，且目标版本未占用。

全部平台验收后，在 main 对同一提交手动运行 Release candidate 并开启 draft。通过环境审核后，工作流生成签名 FPK 和 SHA256SUMS、创建发行草稿并上传版本镜像。失败后检查草稿和镜像，避免覆盖已发布的版本。下载附件并运行 `shasum -a 256 -c SHA256SUMS`。复验签名安装、镜像双架构清单与安装文档。确认全部通过后统一开放源码、镜像和发行版，再从未登录环境验证下载。发布后回滚使用先前版本与升级前备份。
