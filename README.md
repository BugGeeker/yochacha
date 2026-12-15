<p align="center">
  <img src="https://raw.githubusercontent.com/kci-lnk/yochacha/main/apps/web/public/favicon.svg?v=2" width="80" height="80" alt="">
</p>

<h1 align="center">Yochacha 私匣</h1>

<p align="center">
  把照片和视频按创作者与作品集整理，随时从上次读到的地方继续。
  <br>
  <em>A self-hosted photo and video library with private collections and continuous scrolling.</em>
</p>

<p align="center">
  <a href="https://github.com/kci-lnk/yochacha/actions/workflows/ci.yml"><img src="https://github.com/kci-lnk/yochacha/actions/workflows/ci.yml/badge.svg?branch=main" alt="CI"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-AGPL--3.0-635d9d" alt="AGPL-3.0"></a>
  <a href="https://hub.docker.com/r/kcilnk/yochacha"><img src="https://img.shields.io/docker/pulls/kcilnk/yochacha?label=Docker%20Hub" alt="Docker amd64 / arm64"></a>
</p>

<p align="center">
  <a href="#快速开始">快速开始</a> ·
  <a href="deploy/install.md">部署与升级</a> ·
  <a href="deploy/usage.md">使用指南</a> ·
  <a href="deploy/backup.md">备份与恢复</a> ·
  <a href="#从源码开发">参与开发</a>
</p>

[![Yochacha 私匣作品集视图，按创作者与期号展示绘画和摄影作品](deploy/images/yochacha-collections.webp)](deploy/images/yochacha-collections.webp)

私匣运行在自己的电脑、服务器或 NAS 上。把「创作者 / 作品集 / 文件」这样的目录拖入浏览器，确认分组后，就能在手机上连续浏览整期作品。每个成员有自己的图库，也可以把某一期只读分享给指定成员。

| 功能 | 使用体验 |
| :--- | :--- |
| **整理收藏** | 按创作者、期号和标签筛选。批量调整顺序，自动挑选封面或手动指定一张。 |
| **连续阅读** | 图片无缝衔接，视频原位播放。移动端下滑时，顶部收起为阅读进度线。 |
| **导入设置** | 图片可保留原格式或转为 AVIF、WebP，视频可保留原文件或转为 H.264、AV1。按账号记住两类设置。 |
| **管理访问** | 可启用媒体加密，按账号保存恢复密钥，按作品集授权共享。支持撤销本人全部设备的会话。 |
| **本地处理** | 每项保留一个主文件，另存缩略图、可选的阅读图或视频封面。默认主站直连，加密库可选配 [CDN](deploy/cdn/README.md)。 |

界面支持 **简体中文 · 繁體中文 · 日本語 · 한국어 · English**，语言偏好随账号同步。

> [!IMPORTANT]
> **请保留设备上的原件和独立备份。** 首次导入默认保持原件。选择转换后，库里只保留处理结果。无法安全转换时会保留原文件，并沿用作品集共享权限。升级前请先阅读[单文件迁移及回滚说明](deploy/backup.md#单文件迁移)。

## 快速开始

> **首次启动前请限制访问。** 从 v0.1.3 开始，任何能访问空实例的人都可以创建首位管理员或发起备份恢复。请在可信网络中完成初始化，再开放公网访问。旧版未初始化实例升级后同样适用。已有图库继续使用原账号登录。

从 [Docker Hub](https://hub.docker.com/r/kcilnk/yochacha) 拉取预构建镜像。一个镜像包含主服务、媒体工具和回源程序。默认运行一个容器，需要[独立回源](deploy/cdn/README.md)时可用同一镜像启动第二个容器。

在空目录运行以下命令，仅供本机访问。需要 Docker 和 Compose，Windows 请使用 Docker Desktop 的 Linux 容器。

**Linux / macOS**

```sh
curl -fsSL https://raw.githubusercontent.com/kci-lnk/yochacha/main/compose.release.yaml -o compose.yaml
printf 'YOCHACHA_VERSION=0.1.7\nYOCHACHA_SECURE=0\n' > .env
docker compose up -d --wait
```

<details>
<summary><strong>Windows PowerShell</strong></summary>

```powershell
Invoke-WebRequest https://raw.githubusercontent.com/kci-lnk/yochacha/main/compose.release.yaml -OutFile compose.yaml
@("YOCHACHA_VERSION=0.1.7", "YOCHACHA_SECURE=0") | Set-Content -Encoding ascii .env
docker compose up -d --wait
```

</details>

1. 打开 [本机私匣](http://127.0.0.1:4380)，直接创建管理员账号。
2. 确认是否启用媒体加密。默认关闭，云服务器等环境建议开启。首次成功入库后存储模式固定。启用后请离线保存并回填验证恢复密钥。
3. 打开「导入」，用一小组文件检查分组和处理结果，再导入其余收藏。

> [!TIP]
> 数据保存在 Docker 命名卷 `library` 中。日常停止服务用 `docker compose stop`，请勿用 `docker compose down -v` 删除数据卷。远程访问请先配置 HTTPS 反向代理，并保持 `YOCHACHA_SECURE=1`。

## 选择安装方式

| 环境 | 交付方式 | 媒体工具 |
| --- | --- | --- |
| Linux、NAS | Docker，amd64 / arm64 | 主镜像自带 |
| Windows amd64 | Docker Desktop，Linux 容器模式 | 主镜像自带 |
| Linux、macOS | amd64 / arm64 原生包 | 内置精简版 FFmpeg 和 FFprobe |
| 飞牛 fnOS ≥ 1.2.1200 | amd64 / arm64 原生签名 FPK | 安装和配置向导可选端口，内置媒体工具，无需 Docker |

首次使用推荐上方的 Docker Hub 镜像。预构建制品以 [Releases](https://github.com/kci-lnk/yochacha/releases) 中已发布的版本为准。查看[安装步骤、数据目录与升级说明](deploy/install.md)。

## 常用操作

- [整理作品集、调整封面与恢复阅读位置](deploy/usage.md#创作者与各期作品)
- [更改用户名、登录密码与恢复密钥](deploy/usage.md#登录与账号安全)
- [了解浏览器缓存和预加载范围](deploy/usage.md#阅读缓存与预加载)
- [迁移图库或从备份恢复](deploy/backup.md)
- [配置内置回源与加密媒体 CDN](deploy/cdn/README.md)

## 从源码开发

使用 Node.js 22.22.3、pnpm 10.28.2、Rust 1.96.0、系统编译工具和完整的 FFmpeg / FFprobe 7.1 或更新版本。需要支持 `-/headers`、`libsvtav1`、`libx264`、`aac` 和 `png`。

```sh
corepack enable
pnpm install --frozen-lockfile
cargo fetch --locked
pnpm dev
```

打开[本地开发页面](http://127.0.0.1:5173)，直接创建管理员。本机 [Swagger UI](http://127.0.0.1:5173/docs) 仅在开发环境提供。接口变更时同步[操作清单](packages/api-client/scripts/operations.json)，运行 `pnpm api:generate` 并提交生成结果。

```sh
pnpm check
pnpm test:integration
pnpm test:e2e
pnpm test:cdn
pnpm test:dev
pnpm test:restore
```

浏览器测试使用 Chrome，容器测试需要 Docker Compose。构建流程、验收清单与签名要求见[发布说明](deploy/release.md)。

欢迎通过 [Issues](https://github.com/kci-lnk/yochacha/issues) 反馈问题，或提交 Pull Request。请附上系统、浏览器、部署方式和复现步骤。请勿上传私人媒体、恢复密钥或含登录凭据的日志。

## 许可证

Yochacha 私匣采用 [GNU AGPL-3.0](LICENSE)。[shadcn-vue](packages/ui/src/shadcn-vue/LICENSE) 保留上游许可，原生包内的媒体组件许可与构建参数见包内的 `licenses/media/`。
