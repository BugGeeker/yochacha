# 部署与升级

[返回项目首页](../README.md) · [首次设置](usage.md) · [备份与恢复](backup.md)

首次安装推荐通过 [Docker Hub](https://hub.docker.com/r/kcilnk/yochacha) 部署，参见[快速开始](../README.md#快速开始)。预构建镜像、原生包与 FPK 的安装步骤适用于已有对应制品的用户。可用版本以 [GitHub Releases](https://github.com/kci-lnk/yochacha/releases) 为准。

## 选择安装方式

> **首次启动前请限制访问。** 从 v0.1.3 开始，任何能访问空实例的人都可以创建首位管理员或发起备份恢复。请在可信网络中完成初始化，再开放公网访问。旧版未初始化实例升级后同样适用。已有图库继续使用原账号登录。

| 环境 | 交付方式 | 媒体工具 |
| --- | --- | --- |
| Linux、NAS | Docker，amd64 / arm64 | 主镜像自带 |
| Windows amd64 | Docker Desktop，Linux 容器模式 | 主镜像自带 |
| Linux、macOS | amd64 / arm64 原生包 | 内置精简版 FFmpeg 和 FFprobe |
| 飞牛 fnOS ≥ 1.2.1200 | amd64 / arm64 原生签名 FPK | 安装和配置向导可选端口，内置媒体工具，无需 Docker |

### Docker Hub 镜像

主服务与可选的[独立回源](cdn/README.md)共用 `kcilnk/yochacha`，提供 amd64 与 arm64。推荐固定数字版本，例如 `docker pull kcilnk/yochacha:0.1.8`。需要跟随最新正式版时使用 `latest`。

v0.1.0 的原始附件仍指向 GHCR。已有 Compose 用户可以将镜像前缀 `ghcr.io/kci-lnk/` 改为 `kcilnk/`，保留项目名、挂载、端口和环境变量，再执行 `docker compose pull` 与 `docker compose up -d --wait`。同一版本在两个仓库的镜像摘要一致。

### 从源码构建 Docker 镜像

在源码根目录执行。首次构建会下载依赖。下列命令用于本机访问，默认只监听回环地址。

```sh
YOCHACHA_SECURE=0 docker compose up -d --build --wait
```

Windows 用户在 Docker Desktop 启用 Linux 容器后，在源码目录打开 PowerShell。

```powershell
$env:YOCHACHA_SECURE = "0"
docker compose up -d --build --wait
```

打开 [本机私匣](http://127.0.0.1:4380)。使用已发布镜像时，将两条 Compose 命令中的 `docker compose` 换成 `docker compose -f compose.release.yaml`，去掉 `--build`，并将 `YOCHACHA_VERSION` 设置为目标版本号（不含 v）。拉取新版前执行完整备份，保持项目名和卷名一致。重建容器后核对数据，不要使用 `down -v` 删除数据卷。

远程访问需配置 HTTPS 反向代理并保持 `YOCHACHA_SECURE=1`。数据存在命名卷 `library` 的 `/data`。

### Linux 与 macOS 原生包

下载对应架构的 `tar.gz`，完整解压并运行 `./start.sh`。启动脚本优先使用随包提供的 `bin/ffmpeg` 和 `bin/ffprobe`，无需另外安装媒体工具。保留 bin 和 web 目录。Linux 版按 Debian 12 环境构建，依赖系统 glibc、libm 和 zlib。macOS 版使用系统库和框架。首次启动后在网页创建管理员。默认数据目录为 `$HOME/.yochacha`，可通过 `YOCHACHA_DATA` 覆盖。升级时先停止旧进程并沿用数据目录。

精简工具用于画廊的 MP4、MOV、WebM 和 AVIF 处理，支持 AV1、H.264、AAC 转码与 PNG 封面提取。部分容器里的罕见编码可能无法生成预览。各组件的许可和构建参数见 `licenses/media/`，同版本 `media-sources.tar.gz` 提供对应的第三方源码，仅重新编译时需要。源码开发仍需安装完整 FFmpeg 和 FFprobe 7.1 或更新版本，包含 `-/headers`、`libsvtav1`、`libx264`、`aac` 和 `png`。

### 飞牛 fnOS

v0.1.5 起需要 **fnOS 1.2.1200 或更高版本**。在应用中心手动安装与 CPU 匹配的签名 FPK。安装和升级向导可填写 HTTP 服务端口，默认为 4380，请选择 1024–65535 内未占用的端口。应用以专用用户运行，内置 FFmpeg 和 FFprobe，无需 Docker 或联网拉取镜像。安装后点击飞牛桌面上的 **Yochacha 私匣**，浏览器将打开所选端口，例如 `http://NAS主机地址:4380/`。在首次访问页面创建管理员。升级前停服备份应用数据目录 `/var/apps/yochacha/var/data`。原生 FPK 覆盖升级并保留此目录后，服务首次启动时会在事务中依次执行缺失的数据库迁移。例如 v0.1.7 的数据库从 v8 依次升级到 v9、v10、v11、v12、v13，无需手动运行 SQL。迁移失败会回滚该事务并阻止启动，请保留数据和日志排查。升级成功后如需回退旧程序，请使用升级前的备份。

安装后可在应用中心的私匣配置向导修改端口。请先完成上传，记录原端口。修改后运行中的服务会重启，已停止的服务保持停止。请从桌面重新打开应用，同步更新浏览器书签、反向代理和防火墙规则。若提示端口占用，重新配置为空闲端口或改回原值。升级时请确认向导内的端口。

服务将在所有 IPv4 网卡上监听所选端口，支持双栈的 Linux 系统还会监听 IPv6。应用不限制客户端来源网段。本机反向代理请指向 `127.0.0.1:所选端口`。升级前请检查防火墙规则，尤其是直连公网的 IPv6 地址。

**公网访问** 请配置 HTTPS 反向代理并限制后端端口的直接访问。应用不会自动开放防火墙或配置端口映射。默认 HTTP 直连模式下 Cookie 不带 Secure。使用 HTTPS 站点时，可在 NAS 上执行 `touch /var/apps/yochacha/var/https-only` 并重启应用，启用 Secure Cookie。此时请使用 HTTPS 站点地址登录，桌面图标的 HTTP 直连无法保持会话。CDN 与浏览器备份完整性校验也需要安全上下文。

**从 v0.1.0 Docker 型 FPK 迁移** 请先导出完整加密备份并妥善保管恢复密钥，停止旧应用并卸载，保留原数据卷 `yochacha-fnos-library`。安装原生版后恢复备份并验证图库。原生版不会自动接管旧卷，切勿直接覆盖升级。

## 备份、升级与回滚

升级时请同时更新服务端与随包提供的网页，保留原数据目录和媒体目录。数据库会在启动时按版本依次迁移。升级完成后请刷新已打开的页面，再继续导入或编辑。旧页面调用的部分接口已变更。对于升级前尚未传完的批次，在「处理任务」里继续补传。没有保存处理选项的旧批次会保留原文件。

在「设置 → 备份与恢复」创建完整备份，离线保存备份密码和恢复密钥。当前数据库 v13 可恢复 v4 至 v13 的 YCB1 归档。请先在空实例验证恢复结果，回滚时用旧程序与升级前备份恢复到新卷。参阅[备份和恢复](backup.md)。

## 可选的加密媒体 CDN

默认直连。加密库管理员可以在「设置 → CDN 加速」填写加速域名与回源域名，首次保存时自动生成密钥。内置回源复用主服务端口，另有独立回源模式。请按[部署说明](cdn/README.md)配置 HTTPS、反向代理及边缘鉴权，测试通过后再启用。主站保持独立 HTTPS，不将登录和管理请求转发给媒体 CDN。
