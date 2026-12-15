# 部署与升级

[项目首页](../README.md) · [使用指南](usage.md) · [备份与恢复](backup.md) · [CDN 加速](cdn/README.md)

首次安装建议用 **[Docker Compose 快速开始](../README.md#快速开始)**。已有图库请直接看[备份、升级与回滚](#备份升级与回滚)。

> [!WARNING]
> 空实例允许任何能打开页面的人创建首位管理员或发起恢复。请先限制访问，在可信网络中完成初始化。**已有图库却出现安装向导时，立即停服检查挂载，切勿重新初始化。**

## 选择安装方式

| 设备 | 安装方式 | 默认数据位置 |
| --- | --- | --- |
| Linux、NAS、Docker Desktop（Linux 容器） | [Docker Hub 镜像](#docker-hub-镜像) | Compose 卷 `library`，挂载到 `/data` |
| Linux、macOS | [原生包](#linux-与-macos-原生包) | 运行用户的 `$HOME/.yochacha` |
| 飞牛 fnOS ≥ 1.2.1200 | [签名 FPK](#飞牛-fnos) | `/var/apps/yochacha/var/data` |
| 本地开发或试用源码 | [从源码构建 Docker 镜像](#从源码构建-docker-镜像) | Compose 卷 `library` |

发行包和镜像均自带 FFmpeg 与 FFprobe。Intel / AMD 64 位选 `amd64`，Apple 芯片或 64 位 ARM 选 `arm64`。原生包和 FPK 从 [GitHub Releases](https://github.com/kci-lnk/yochacha/releases) 下载，核对同一版本的 `SHA256SUMS`。

## Docker Hub 镜像

[快速开始](../README.md#启动服务)会把发行附件 `compose.release.yaml` 保存为 `compose.yaml`。以下命令均在这个目录执行。若保留了原文件名，请使用 `docker compose -f compose.release.yaml`。仓库根目录的 `compose.yaml` 用于构建源码。

| `.env` 变量 | 用途 |
| --- | --- |
| `YOCHACHA_VERSION` | 必填。快速开始使用 `latest` 跟随最新正式版。需要指定版本时，可填写 [Docker Hub 上的数字标签](https://hub.docker.com/r/kcilnk/yochacha/tags)，不带 `v` |
| `YOCHACHA_PORT` | 宿主机端口，默认 `4380`。容器内仍为 `4380`，宿主机仅绑定 `127.0.0.1` |
| `YOCHACHA_SECURE` | 模板默认 `1`，适用于 HTTPS。本机 HTTP 调试设为 `0` |

`latest` 不会自动替换运行中的容器。GitHub 正式版发布后，镜像同步到 Docker Hub 需要一点时间。遇到 `manifest unknown` 时核对公开标签和 `docker compose config --images` 的输出。请勿为了拉取成功而把已有图库切换到旧版。

```sh
docker compose ps
curl -fsS http://127.0.0.1:4380/api/health
```

看到 `healthy` 和 `{"status":"ok"}` 后，打开 [本机私匣](http://127.0.0.1:4380)完成[首次设置](usage.md#初始设置与使用)。改过端口时同步替换地址。启动异常可用 `docker compose logs --tail 100 gallery` 检查。

- 暂停与恢复使用 `docker compose stop` 和 `docker compose start`。**不要执行 `docker compose down -v`**，它会删除命名卷。
- [Compose 项目名](https://docs.docker.com/compose/how-tos/project-name/)默认取自目录名。迁移目录前记下项目名和实际卷名，启动时沿用原项目名，避免挂到空卷。
- 模板只传入已声明的环境变量。自定义媒体或备份路径时，还需在 `gallery.environment` 中声明对应变量，并挂载可写目录。容器服务用户为 `10001:10001`。

## Linux 与 macOS 原生包

1. 下载 `yochacha-版本-平台-架构.tar.gz`，完整解压。保留 `bin/`、`web/` 和启动脚本，进入解压后的目录。
2. 运行 `./start.sh`，打开 [http://127.0.0.1:4380](http://127.0.0.1:4380)。脚本在前台运行，优先使用包内媒体工具。
3. 如需自定义路径或端口，首次启动时即可使用下面的命令。以后每次启动都要沿用相同设置。

```sh
YOCHACHA_DATA="$HOME/yochacha-data" YOCHACHA_BIND=127.0.0.1:4480 ./start.sh
```

默认媒体目录为数据目录下的 `objects/`，可通过 `YOCHACHA_MEDIA` 指定其他位置。换运行用户时请核对 `$HOME`、实际路径和权限。Linux 包依赖 glibc 等系统库，macOS 包使用系统库和框架。媒体组件许可和构建参数在 `licenses/media/`，日常使用无需下载 `media-sources.tar.gz`。

## 飞牛 fnOS

1. 在应用中心手动安装与 CPU 匹配的 `yochacha-版本-fnos-架构.fpk`。向导中选择未占用的 HTTP 端口，范围为 `1024–65535`，默认 `4380`。
2. 从飞牛桌面打开「Yochacha 私匣」，或在浏览器访问 `http://NAS地址:所选端口/`。应用以专用用户运行，无需 Docker。
3. 修改端口前先完成上传。在应用中心打开配置向导，保存后运行中的服务会重启，已停止的服务保持停止。重新打开桌面入口并更新书签、代理和防火墙。启动失败可查看 `/var/apps/yochacha/var/service.log`。

> [!IMPORTANT]
> FPK 默认监听所有 IPv4 网卡，双栈环境还可能接受 IPv6 连接。请同时检查两类防火墙规则。应用不会自动配置端口映射。

使用 HTTPS 反代时，在 NAS 上创建标记文件 `touch /var/apps/yochacha/var/https-only` 并重启应用。之后从 HTTPS 地址登录，桌面图标的 HTTP 直连无法维持安全会话。

**旧 Docker 型 FPK 迁移**　先导出完整加密备份，离线保存并试恢复。停止旧应用，确认卸载时保留 `yochacha-fnos-library` 卷。安装原生 FPK 后从备份恢复，核对数据再处理旧卷。原生版不会自动接管 Docker 卷。

## 从源码构建 Docker 镜像

在源码根目录的 `.env` 中为本机 HTTP 设置 `YOCHACHA_SECURE=0`，再运行以下命令。请为测试实例选用独立的项目名和端口。

```sh
docker compose config --quiet
docker compose up -d --build --wait
```

## 远程访问

1. 在可信主机上配置 HTTPS 反向代理，转发到 `127.0.0.1:4380` 或实际端口。容器中的回环地址指向容器自身，分容器部署请使用私有网络。
2. 保留 Host、Cookie、Range 和流式响应，允许大文件上传，关闭代理缓存与请求、响应落盘缓冲。限制后端端口直连。
3. Compose 在 `.env` 中设 `YOCHACHA_SECURE=1` 并运行 `docker compose up -d --wait`。原生包用 `YOCHACHA_SECURE=1 ./start.sh` 启动。该选项控制 Cookie，TLS 证书仍需由代理提供。
4. 从 HTTPS 地址验证登录、上传和视频拖动。仅当加密库需要分发媒体时再配置 [CDN](cdn/README.md)，登录和管理请求始终走主站。

## 备份、升级与回滚

1. **保留退路。** 记下当前程序版本、部署目录、项目名、卷和外部挂载。先做[完整备份](backup.md)，需要原样回滚时再做[停机备份](backup.md#停机备份)。保留旧镜像或安装包，给数据库迁移预留空间。
2. **更新程序和网页。** 按下表选择原来的安装方式。一个数据目录只能由一个主服务进程使用。
3. **验证后再开放访问。** 启动时自动迁移数据库，无需手动运行 SQL。刷新网页，用原账号登录，检查作品数量、共享、封面和视频。在「处理任务」补传或重新授权未完成的导入。

| 安装方式 | 如何更新 |
| --- | --- |
| 发行镜像 | 比对目标版 Compose 附件，保留本地配置。已使用 `latest` 时直接运行下方命令。原来使用数字标签的实例可先在 `.env` 中改为 `YOCHACHA_VERSION=latest` 或指定目标标签 |
| 源码 Compose | 切到目标源码，重新执行 `docker compose up -d --build --wait` |
| 原生包 | 停止旧进程，将新包解压到独立目录，用原用户、数据目录和媒体路径启动 |
| 原生 FPK | 停服备份应用数据，在应用中心覆盖升级，确认端口和数据目录 |

```sh
docker compose config --images
docker compose up -d --wait --pull always
docker compose ps
```

使用[独立回源](cdn/README.md#独立回源)时，主站与回源必须使用同一镜像版本，每次操作都要加载两个 Compose 文件。

**升级失败时**，保留数据与日志，检查挂载、权限和磁盘空间。需要回退时停止新版，用旧程序和升级前备份在[独立空卷恢复](backup.md#恢复及升级回滚)。旧程序不能直接打开已升级的数据库。
