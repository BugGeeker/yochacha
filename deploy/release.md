# 统一发布

版本号取自根目录 Cargo.toml。四个内置媒体工具的原生包、一个媒体源码包、两种 FPK、一个多架构镜像使用同一源码提交和版本。Windows 使用 Docker Desktop 的 Linux 容器。

## 改版本后先同步接口

准备 v0.1.1 时，Cargo.toml 和 Cargo.lock 已更新，OpenAPI 的 info.version 仍为 0.1.0，导致 CI 失败。即使没有改接口，每次修改根目录的 workspace.package.version 后也要执行以下步骤。

```sh
cargo metadata --format-version=1 >/dev/null
pnpm api:generate
node scripts/check-release-version.mjs
pnpm api:check
git diff -- Cargo.toml Cargo.lock packages/api-client
```

将版本号、锁文件和生成文件一起提交。常规 CI 和发布候选的 web 任务会在安装依赖前核对三个版本。检查失败会阻止后续多平台构建。修复后从新提交重新发起候选流程，确认草稿、标签和镜像来自同一个提交。

## 本地候选构建

先按 README 安装依赖并完成全部检查。每次打包前重新构建前端。以下示例在 Apple Silicon 上执行，要求 Docker Buildx 能运行两种 Linux 架构。macOS 编译还需 Xcode 命令行工具、CMake、Meson、Ninja、NASM 和 pkg-config。宿主机完整 FFmpeg 仅用于生成测试素材和独立验证输出。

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
```

媒体工具从 `scripts/media/sources.lock` 指定的源码构建，逐一校验 SHA-256。x264、SVT-AV1 和 dav1d 静态链接到 FFmpeg 和 FFprobe。每个原生包随附组件许可证。发布时同时上传同版本的 `media-sources.tar.gz`。可将其解压目录作为 `YO_MEDIA_SOURCES` 重用，避免重复下载。修改版本或编译选项后重新构建全部平台的工具并验证。CI 在目标平台运行 `scripts/media/test-native.sh <平台>`，用故意失败的系统工具替身验证启动脚本的路径优先级，并测试加密导入与转码。

无签名 FPK 仅供调试。打包前需将对应版本的两份 Linux 原生归档放入 dist。正式包使用已配置开发者证书的 fnpack，或将私钥和证书的绝对路径作为第二、第三个参数。请勿将密钥放入工作区。文件输出到 dist。

## 验收

1. 在同一提交运行 CI 和 Release candidate，首次保持 draft 关闭。检查四个原生包的架构、解压、启动、缺少媒体工具时的阻断、初始化、导入、阅读、视频播放、升级、备份和空目录恢复。
2. 在 Linux amd64、arm64 与 Windows Docker Desktop 上分别验证 Compose 的启动、健康检查、重建保留卷、升级及恢复。有 CDN 时同时验证回源和直连回退。
3. 在两种飞牛实机验证 FPK 安装、启动、停止、重启、升级、卸载保留数据与重装。检查反向代理、首次创建管理员及数据目录权限。记录系统版本和验收结果。
4. 检查五种语言、账号隔离、登录与密钥恢复、无缝阅读、灯箱切换、弱网重试、移动端进度条和缩略图。确认源码、镜像和归档均无私人媒体、令牌、旧开发历史和测试数据。

## 发布操作

在 GitHub 创建 `release` 环境，仅允许 `main` 分支部署。将飞牛开发者私钥和证书分别编码为单行 Base64，保存为该环境的 Secrets `FNPACK_KEY_B64` 和 `FNPACK_CERT_B64`。计算证书 DER 格式的 SHA-256，将小写十六进制指纹存入环境变量 `FPK_SIGNER_SHA256`。私钥不进仓库。签名任务校验 fnpack 及证书指纹，逐包验证签名、完整文件清单、应用名、架构和版本，仅上传签名后的 FPK。

从 main 运行 Release candidate 并开启 draft 时自动签名。普通 CI、外部 PR 和不生成草稿的候选构建不读取签名凭据。已有标签的补包可从 main 运行 Sign fnOS packages，输入 `vX.Y.Z`。工作流仅使用标签中的飞牛模板和许可证，打包及验签脚本来自 main。补包后重新计算发行附件的 SHA256SUMS。独立发布版本镜像可使用 Publish tagged containers，发布前确认版本未占用，避免与草稿流程重复执行。

全部平台验收后，在 main 对同一提交手动运行 Release candidate 并开启 draft。通过环境审核后，工作流生成签名 FPK 和 SHA256SUMS、创建发行草稿并上传版本镜像。失败后检查草稿和镜像，避免覆盖已发布的版本。下载附件并运行 `shasum -a 256 -c SHA256SUMS`。复验签名安装、镜像双架构清单与安装文档。确认全部通过后统一开放源码、镜像和发行版，再从未登录环境验证下载。发布后回滚使用先前版本与升级前备份。

## Docker Hub 自动发布

在仅允许 main 分支的 `release` 环境中保存 `DOCKERHUB_TOKEN`，使用 kcilnk 的读写令牌，禁止删除权限。常规检查和 PR 不需要令牌。

发布 GitHub 正式版后，Sync published release to Docker Hub 会从 main 调度 Publish Docker Hub。工作流检查版本、源码提交、amd64 与 arm64 平台，将 GHCR 版本镜像按摘要复制到 `kcilnk/yochacha`，再匿名核对摘要。仅当前最新正式版更新 `latest`。遇到已有但内容不同的版本会停止。

补发时从 main 运行 `gh workflow run dockerhub.yml -r main -f tag=v0.1.5`，替换为对应的已发布标签。若通过工作流自己的 GITHUB_TOKEN 发布正式版，需在同一流程里显式调用 dockerhub.yml，避免依赖二次事件触发。

### 签名预检

v0.1.1 候选曾在复用工作流签名时读到空的 KEY 和 CERT。候选流程和手动补签都由主分支上的任务直接绑定 release 环境，共用签名步骤。构建候选前检查密钥是否存在并核对证书指纹。若失败，先检查运行分支和环境中的 Secret 名称，切勿将私钥写入仓库、日志或普通变量。签名通过后还要检查包内 ELF 架构、启动器、前端和媒体工具，并确认没有 Docker 项目依赖。

### 飞牛桌面验收

v0.1.2 起，签名验证同时核对桌面入口、64 和 256 像素图标、服务端口及专用用户配置。实机安装后从另一台局域网设备访问首页和 /api/status，核对实际监听地址及进程 UID。桌面入口使用 url，避免应用的防嵌入响应头阻止加载。核实应用中心实际版本与二进制摘要，命令行提示已安装不代表升级成功。

### Linux 图片内存回归

候选流程在 amd64、arm64 原生运行器执行 `node tests/e2e/performance/image-memory.mjs /path/to/start.sh`。使用系统 FFmpeg 生成 4096×3072 JPEG 和 2800×2000 RGBA PNG，在临时加密图库连续导入两轮。每轮队列完成 4.2 秒后检查主进程 RSS 低于 128 MiB，并记录进程峰值和交换空间。该阈值仅用于固定样本的回归检查，不代表任意图库、并发负载或 FFmpeg 子进程的内存上限。

Linux glibc 版默认将大块映射和堆回收阈值设为 256 KiB。已显式配置 `MALLOC_MMAP_THRESHOLD_`、`MALLOC_TRIM_THRESHOLD_` 或 `GLIBC_TUNABLES` 中的 `glibc.malloc.*` 时保留部署方配置。

### 飞牛端口向导

依据[飞牛开发文档](https://developer.fnnas.com/llms-full.txt)，安装、升级、配置向导统一使用 `wizard_port`。最低系统版本为 1.2.1200。签名验收同时检查三个向导、manifest 和桌面入口。实机测试请分别验证默认端口、自定义端口、配置变更后重新打开、占用冲突和已停止时改端口。CLI 安装可用 `appcenter-cli install-fpk 应用包.fpk --env config.env`，环境文件写入 `wizard_port=4380` 或目标端口。
