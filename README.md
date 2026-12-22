<h1 align="center">
  <img src="https://raw.githubusercontent.com/kci-lnk/yochacha/main/apps/web/public/favicon.svg?v=2" width="64" height="64" alt="">
  <br>
  Yochacha 私匣
</h1>

<p align="center">
  <strong>把私藏的图包按老师整理好，<br>想看哪套看哪套。</strong>
  <br>
  <em>Organize your private collection by creator. Browse any set, anytime.</em>
</p>

<p align="center">
  <a href="https://github.com/kci-lnk/yochacha/actions/workflows/ci.yml"><img src="https://github.com/kci-lnk/yochacha/actions/workflows/ci.yml/badge.svg?branch=main" alt="CI"></a>
  <a href="https://hub.docker.com/r/kcilnk/yochacha"><img src="https://img.shields.io/docker/pulls/kcilnk/yochacha?label=Docker%20Hub" alt="Docker Hub 拉取次数"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-AGPL--3.0-635d9d" alt="AGPL-3.0"></a>
</p>

<p align="center">
  <a href="#快速开始">快速开始</a> ·
  <a href="deploy/install.md">部署升级</a> ·
  <a href="deploy/usage.md">使用指南</a> ·
  <a href="#让-ai-给创作者和厂牌配图">AI 配图</a> ·
  <a href="#交流与反馈">交流反馈</a>
</p>

[![私匣的作品集页面，按封面、创作者和期号展示收藏](deploy/images/yochacha-collections.webp)](deploy/images/yochacha-collections.webp)

**私匣是一款自托管的私人图库。** 装在自己的电脑、NAS 或服务器上，用浏览器就能整理和浏览图包。

- **批量导入**　拖入一批文件夹，私匣会根据目录结构填好创作者和作品集名称。
- **[PDF 藏品](deploy/pdf.md)**　按作品整理分卷，单页、双页或连续阅读，换设备也能接着看。
- **整理图包**　拖动缩略图调整顺序，封面可以自己挑，也可以让私匣自动选。
- **查找作品**　点开老师的名字就能看到往期作品，也可以按厂牌、期号和标签筛选。
- **连续浏览**　在手机上往下滑就能看完整套图。视频点开就播，滑走自动暂停。
- **按套分享**　每个成员都有独立图库。分享给指定成员后，对方能查看和下载，不能修改。

界面支持简体中文、繁體中文、日本語、한국어 和 English，语言偏好随账号同步。

## 快速开始

推荐用 Docker Compose 在本机启动。也可以从 [Releases](https://github.com/kci-lnk/yochacha/releases) 下载 [Windows x64 安装包](deploy/windows/README.md)、[Linux / macOS 原生包](deploy/install.md#linux-与-macos-原生包)或[飞牛 fnOS 安装包](deploy/install.md#飞牛-fnos)。

> [!WARNING]
> **请在可信网络中完成初始化。** 创建首位管理员之前，任何能访问空实例的人都可以创建管理员或发起备份恢复。旧版未初始化的实例升级后也一样。

### 启动服务

安装 Docker 和 Compose 后，在**空目录**中运行以下命令。默认只允许本机访问。已有图库请按[升级步骤](deploy/install.md#备份升级与回滚)操作。

以下命令从 [GitHub 最新正式版](https://github.com/kci-lnk/yochacha/releases/latest)下载 Compose 文件，并拉取 [Docker Hub](https://hub.docker.com/r/kcilnk/yochacha/tags) 上的 `kcilnk/yochacha:latest`。

**Linux / macOS**

```sh
curl -fsSL "https://github.com/kci-lnk/yochacha/releases/latest/download/compose.release.yaml" -o compose.yaml
printf 'YOCHACHA_VERSION=latest\nYOCHACHA_SECURE=0\n' > .env
docker compose up -d --wait --pull always
```

<details>
<summary><strong>Windows PowerShell</strong></summary>

请先在 Docker Desktop 中启用 Linux 容器。

```powershell
Invoke-WebRequest "https://github.com/kci-lnk/yochacha/releases/latest/download/compose.release.yaml" -OutFile compose.yaml
@("YOCHACHA_VERSION=latest", "YOCHACHA_SECURE=0") | Set-Content -Encoding ascii .env
docker compose up -d --wait --pull always
```

</details>

### 导入第一套图包

1. 打开 [http://127.0.0.1:4380](http://127.0.0.1:4380)，创建管理员账号。已有图库请用原账号登录。
2. **选择是否加密媒体。** 默认关闭，云服务器上建议开启。首次成功导入后无法切换。开启后，请离线保存恢复密钥并按提示回填验证。
3. 点击「导入」，拖入一个文件夹，核对创作者和作品集名称。导入完成后，在「作品集」里点开封面就能看。

> [!IMPORTANT]
> **请在图库外保留原件和独立备份。** 首次导入默认保留原文件。若选择[转换格式](deploy/usage.md#选择导入格式)，转换成功后库中只保留转换结果。无法安全转换时会保留原文件，共享成员也能下载该文件。

## 常用操作

- **停止服务**　运行 `docker compose stop`。图库保存在 `library` 数据卷中，**请勿执行 `docker compose down -v`**，这会删除数据卷。
- **远程访问**　先配置 HTTPS 反向代理，将 `.env` 中的 `YOCHACHA_SECURE` 改为 `1`，再运行 `docker compose up -d --wait`。
- **升级迁移**　先做[完整备份](deploy/backup.md)，再按[部署与升级](deploy/install.md#备份升级与回滚)操作。需要回退时请看[离线恢复](deploy/backup.md#恢复及升级回滚)。

| 分类 | 使用指南 |
| --- | --- |
| 图包 | [我的收藏](deploy/usage.md#我的收藏) · [分组标签](deploy/usage.md#创作者与各期作品) · [阅读与封面](deploy/usage.md#阅读与封面) · [打包下载](deploy/usage.md#下载作品集与所选作品) |
| 媒体 | [导入格式](deploy/usage.md#选择导入格式) · [转码性能](deploy/usage.md#调整转码性能) · [缓存预加载](deploy/usage.md#阅读缓存与预加载) |
| 管理 | [账号安全](deploy/usage.md#登录与账号安全) · [备份与恢复](deploy/backup.md) · [CDN 加速](deploy/cdn/README.md) |

## 让 AI 给创作者和厂牌配图

把 [配图技能（SKILL.md）](skills/yochacha-creator-photos/SKILL.md) 发给 AI，按提示提供登录信息，它会自动登录并补齐头像和背景图。

## 从源码开发

准备 Node.js 22.22.3、pnpm 10.28.2、Rust 1.96.0 和系统编译工具。开发环境需要完整版 FFmpeg 和 FFprobe 7.1 或更高版本，支持 `-/headers`、`libsvtav1`、`libx264`、`aac` 和 `png`。

```sh
corepack enable
pnpm install --frozen-lockfile
cargo fetch --locked
pnpm dev
```

启动后打开[本地开发页面](http://127.0.0.1:5173)创建管理员。[Swagger UI](http://127.0.0.1:5173/docs) 仅在开发环境提供。

<details>
<summary><strong>接口变更、测试与发布</strong></summary>

修改接口时，请同步更新[操作清单](packages/api-client/scripts/operations.json)，运行 `pnpm api:generate` 并提交生成结果。

浏览器测试需要 Chrome，容器测试需要 Docker Compose。

```sh
pnpm check
pnpm test:integration
pnpm test:e2e
pnpm test:cdn
pnpm test:dev
pnpm test:restore
```

构建流程、验收清单与签名要求见[发布手册](deploy/release.md)。各版本变化见[更新日志](CHANGELOG.md)。

</details>

## 许可证

Yochacha 私匣采用 [GNU AGPL-3.0](LICENSE)。[shadcn-vue](packages/ui/src/shadcn-vue/LICENSE) 保留上游许可。Linux 和 macOS 原生包内媒体组件的许可和构建参数见 `licenses/media/`。Windows 安装目录下的 `licenses` 收录媒体依赖清单和许可文件。

## 交流与反馈

**Yochacha私匣 产品开发群**<br>
QQ 群号 `1140483874`

欢迎提交 [Issue](https://github.com/kci-lnk/yochacha/issues) 或 Pull Request。反馈问题时，请附上系统、浏览器、部署方式和复现步骤。

**请勿在群聊或公开反馈中上传私人媒体、恢复密钥或含登录凭据的日志。**
