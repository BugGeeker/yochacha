# 构建与发布手册

[项目首页](../README.md) · [部署与升级](install.md) · [GitHub Actions](https://github.com/kci-lnk/yochacha/actions) · [Docker Hub 标签](https://hub.docker.com/r/kcilnk/yochacha/tags)

本页供维护者使用。安装现成版本请看[部署指南](install.md)。下列命令在源码根目录执行。

## 发布顺序

| 阶段 | 操作 | 完成标志 |
| --- | --- | --- |
| 核对版本 | 同步 Cargo、锁文件和 OpenAPI | 版本检查和 CI 通过 |
| 构建候选 | 在 `main` 运行 `Release candidate`，保持 `draft=false` | Linux、macOS 四个原生包、Windows x64 安装程序和媒体源码包可从 Actions 下载，Linux 镜像通过启动测试 |
| 暂存制品 | 在同一提交运行 `Release candidate`，开启 `draft` | 生成签名 FPK、发布草稿及 GHCR 双架构版本镜像 |
| 正式发布 | 校验附件、完成实机验收，再发布 GitHub 正式版 | 未登录用户可下载完整附件 |
| 核对镜像 | 检查 `Sync published release to Docker Hub` 和 `Publish Docker Hub` | 版本标签匿名可读，两个 Linux 平台的启动测试通过 |

> [!IMPORTANT]
> 创建草稿只会把版本镜像推到 GHCR。Docker Hub 同步在正式发布后进行。GitHub 标签带 `v`，Docker Hub 的版本标签不带 `v`。发布最新正式版后，核对 `latest` 与对应版本标签的镜像摘要一致。

## 同步版本与接口

按[开发说明](../README.md#从源码开发)安装依赖。版本号来自根目录 `Cargo.toml` 的 `workspace.package.version`。即使接口没有变化，改版本也要重新生成 OpenAPI。

```sh
cargo metadata --format-version=1 >/dev/null
pnpm api:generate
node scripts/check-release-version.mjs
pnpm api:check
git diff -- Cargo.toml Cargo.lock packages/api-client
```

将版本号、锁文件和生成结果一起提交。对准备发布的提交运行 CI，确认接口、集成测试、浏览器测试、CDN 和恢复测试通过。

## 配置发布环境

在 GitHub 创建仅允许 `main` 部署的 `release` 环境。私钥和令牌不得进入仓库或构建日志。

| 类型 | 名称 | 内容 |
| --- | --- | --- |
| Secret | `FNPACK_KEY_B64` | 飞牛开发者私钥，单行 Base64 |
| Secret | `FNPACK_CERT_B64` | 开发者证书，单行 Base64 |
| Variable | `FPK_SIGNER_SHA256` | 证书 DER 数据的 SHA-256，小写十六进制 |
| Secret | `DOCKERHUB_TOKEN` | `kcilnk` 的 Docker Hub 读写令牌，无需删除权限 |

开启 `draft` 时会先检查签名凭据和证书指纹。签名任务校验 fnpack、证书、包内文件清单、架构、版本、端口向导、图标和桌面入口。常规 CI、外部 PR 和不生成草稿的候选构建不读取签名凭据。

## Windows 安装包

CI 在 Windows x64 上构建网页、Rust 服务和托盘，用 NSIS 生成未签名安装程序。通过静默安装、媒体和恢复测试后，Actions 的 `windows-amd64` 制品提供 EXE 和对应的 `.sha256` 文件。候选流程复用本次 CI 的安装包，验证 Linux → Windows → macOS 的普通和加密图库迁移。暂存发布前核对该 EXE 的摘要，再将其加入统一的 `SHA256SUMS`。

在 Windows 上本地构建需要 Node.js 22、pnpm、Rust MSVC x64 工具链、Python 3.12、7-Zip 和 NSIS 3。首次构建按锁定的 SHA-256 下载媒体依赖。

```powershell
corepack pnpm install --frozen-lockfile
corepack pnpm --filter @yochacha/web build
cargo build --release --locked --bin yochacha
python scripts/windows/package.py
```

## 发布前验收

下载草稿中的全部附件到独立目录，运行 `shasum -a 256 -c SHA256SUMS` 或 `sha256sum -c SHA256SUMS`。校验清单应覆盖 4 个原生压缩包、1 个 Windows EXE、1 个媒体源码包、2 个 FPK 和 `compose.release.yaml`。

- [ ] **Windows**　在 Windows 10 和 11 x64 上按[安装说明](windows/README.md)用普通用户确认安装、升级和托盘启动。复核 Windows 媒体二进制、依赖、许可和对应源码，单独核对发行附件。
- [ ] **原生包**　在 Linux 和 macOS 的 amd64、arm64 上解压启动，验证包内媒体工具、PDF 页数与封面、加密导入、转码、播放、升级和空目录恢复。
- [ ] **容器**　检查 GHCR 清单包含 `linux/amd64` 与 `linux/arm64`。在正式发布前用暂存镜像测试，发行模板默认指向 Docker Hub。验证健康检查、重建保留卷、恢复，以及 Windows Docker Desktop 的 Linux 容器模式。
- [ ] **飞牛**　在两种架构实机上验证签名安装、启停、端口变更与占用冲突、桌面入口、升级及卸载保留数据。验证从授权目录导入 PDF 后的封面、页数、打开和翻页。核对应用中心版本、进程用户和 `/api/health`，确认重新安装能读取原数据。
- [ ] **功能与隐私**　核对五种语言、账号隔离、恢复密钥、共享和下载、弱网浏览、移动端进度条。检查源码、镜像和附件中没有私人媒体、测试数据或凭据。

## Docker Hub 同步与补发

正式版发布后，`release-images.yml` 从 `main` 调度 `dockerhub.yml`。工作流检查正式发布状态、标签对应的提交、版本和双架构镜像的源码标签。`scripts/publish-dockerhub.sh` 按摘要复制镜像，拒绝覆盖内容不同的已有版本。只有 GitHub 当前最新正式版更新 `latest`。

同步完成后，两个原生 Linux 运行器分别匿名拉取并验证 `/api/status` 与 `/api/health`。如由自动化使用 `GITHUB_TOKEN` 发布正式版，应在同一流程显式调用同步工作流。

| 缺少的制品 | 从 `main` 运行 | 后续核对 |
| --- | --- | --- |
| Docker Hub 标签 | `Publish Docker Hub`，输入已发布正式版的 `vX.Y.Z` | 核对版本摘要和双架构启动测试 |
| GHCR 版本镜像 | `Publish tagged containers`，输入已有标签 | 确认版本未占用，避免与草稿流程重复推送。随后再同步 Docker Hub |
| 签名 FPK | `Sign fnOS packages`，输入已有发行标签 | 工作流校验已发布的 Linux 包并上传 `signed-fpk` 构件。下载复验后手动更新发行附件和 `SHA256SUMS` |

## 本地候选构建

<details>
<summary>在 Apple 芯片的 Mac 上构建四个平台和调试用 FPK</summary>

需要支持 C++23 的 Xcode 命令行工具、CMake 3.31 或更高版本、Meson、Ninja、NASM、pkg-config、完整 FFmpeg、fnpack 和能执行两种 Linux 架构的 Docker Buildx。可将 `NATIVE_DIST` 和 `FPK_DIST` 设为同一个独立目录，以隔离本地候选包。

```sh
pnpm --filter @yochacha/web build
cargo build --release --locked --bins
scripts/media/package-sources.sh
scripts/media/build.sh macos-arm64
scripts/pack-native.sh macos-arm64
scripts/media/test-native.sh macos-arm64
rustup target add x86_64-apple-darwin
cargo build --release --locked --bins --target x86_64-apple-darwin
scripts/media/build.sh macos-amd64
scripts/pack-native.sh macos-amd64 target/x86_64-apple-darwin/release
docker buildx build --target binaries --platform linux/amd64,linux/arm64 --output type=local,dest=target/linux .
for arch in amd64 arm64; do
  scripts/media/linux.sh "$arch"
  scripts/pack-native.sh linux-$arch target/linux/linux_$arch
done
version=$(awk -F'"' '/^version = /{print $2;exit}' Cargo.toml)
scripts/pack-fpk.sh "$version" --nosign
scripts/media/test-fpk.sh arm64
scripts/media/test-fpk.sh amd64
```

媒体组件来源和校验值见 `scripts/media/sources.lock` 和 `scripts/media/pdf.lock`。`scripts/media/pdf.sh` 从校验过的源码构建静态链接 Poppler 的命令行工具，附带字符映射、14 款基础字体和许可文件。可将同版本媒体源码包解压后的目录设为 `YO_MEDIA_SOURCES` 以复用源码。原生包包含 `licenses/media/`。

在对应平台运行 `scripts/media/test-native.sh 平台名`，测试会屏蔽系统同名命令，在含空格的路径启动安装包，验证普通库与加密库的 PDF 导入、封面、原文分段读取、阅读进度，以及加密转码。Linux 还会运行固定样本的图片内存测试，空闲时主进程 RSS 阈值为 128 MiB，实际部署需另外考虑并发和 FFmpeg 子进程。

`scripts/pack-fpk.sh` 从 `dist/` 读取两个 Linux 原生包。`--nosign` 仅用于调试，正式制品走签名工作流。`scripts/media/test-fpk.sh` 用断网容器模拟飞牛目录授权，按应用用户启动包内服务，检查 PDF 导入、页数、缩略图和原文。发布工作流会在两个架构的 Linux 运行器上分别测试签名包，再创建发行草稿。应用中心的签名安装、升级和权限仍需实机验证。

</details>
