# 部署与升级

[项目首页](../README.md) · [使用指南](usage.md) · [备份与恢复](backup.md) · [CDN 加速](cdn/README.md) · [PDF 藏品](pdf.md)

首次安装建议用 **[Docker Compose 快速开始](../README.md#快速开始)**。已有图库请直接看[备份、升级与回滚](#备份升级与回滚)。

> [!WARNING]
> 空实例允许任何能打开页面的人创建首位管理员或发起恢复。请先限制访问，在可信网络中完成初始化。**已有图库却出现安装向导时，立即停服检查挂载，切勿重新初始化。**

## 选择安装方式

| 设备 | 安装方式 | 默认数据位置 |
| --- | --- | --- |
| Linux、NAS、Docker Desktop（Linux 容器） | [Docker Hub 镜像](#docker-hub-镜像) | Compose 卷 `library`，挂载到 `/data` |
| Windows 10 / 11 x64 | [当前用户安装程序与托盘](windows/README.md) | 首次启动选择本地固定 NTFS 目录，默认 `%LOCALAPPDATA%\Yochacha\Library` |
| Linux、macOS | [原生包](#linux-与-macos-原生包) | 运行用户的 `$HOME/.yochacha` |
| 飞牛 fnOS ≥ 1.2.1200 | [签名 FPK](#飞牛-fnos) | `/var/apps/yochacha/var/data` |
| 本地开发或试用源码 | [从源码构建 Docker 镜像](#从源码构建-docker-镜像) | Compose 卷 `library` |

Docker 镜像、原生包和飞牛 FPK 均自带 [PDF 藏品](pdf.md) 处理工具。安装后即可导入和阅读，无需另装 Poppler。Linux 和 macOS 原生包请完整解压，保留同级的 `bin/` 和 `share/`，用 `./start.sh` 启动。

发行包和镜像均自带 FFmpeg 与 FFprobe。Intel / AMD 64 位选 `amd64`，Apple 芯片或 64 位 ARM 选 `arm64`。原生包和 FPK 从 [GitHub Releases](https://github.com/kci-lnk/yochacha/releases) 下载，核对同一版本的 `SHA256SUMS`。

## 日志轮转

fnOS 和项目提供的 Docker Compose 配置按服务轮转日志。单份达到 10 MiB 时切换，保留当前文件及最近两份旧日志。启用 CDN 时，图库和回源容器分别计算，每个容器约 30 MiB。使用已有 Compose 部署时请同步更新配置并重新创建对应容器。Windows 托盘仍保留约 4 MiB × 2 份。

fnOS 的日志按从新到旧依次为 `service.log`、`service.log.old` 和 `service.log.old.1`，位于 `/var/apps/yochacha/var/`。运行期间按大小轮转，服务重启时也会切换。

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
3. 修改端口或 IPv6 监听设置前先完成上传。在应用中心打开配置向导，保存后运行中的服务会重启，已停止的服务保持停止。重新打开桌面入口并更新书签、代理和防火墙。启动失败可查看 `/var/apps/yochacha/var/service.log`。

**备份中断后重启**　启动脚本最多等待约 240 秒，确认本次启动的进程已完成必要恢复并通过健康检查。端口会提前绑定。大型图库或慢盘上的暂存回收可能持续数十秒，日志每约 10 秒提示当前阶段。`processed` 为已处理的暂存记录数，`sync_ms` 为累计磁盘同步耗时，`conflicts` 为保留的路径冲突数。

如果启动超时，先查看当前日志和上次的 `service.log.old`，检查挂载、权限、磁盘状态和剩余空间后再重试。已同步并销账的批次无需重做。不要手动删除暂存记录、冲突文件或归档。中断的备份需重新发起。图库可用后，后台会分批查找缺失的缩略图。

> [!IMPORTANT]
> 安装和升级时默认仅监听 IPv4。建议勾选「监听 IPv6 网络」，否则升级后将无法通过 IPv6 直连私匣。也可在飞牛应用中心 → Yochacha 私匣 → 应用设置中开启。勾选后若系统不支持双栈，私匣仍通过 IPv4 提供服务。请同时检查两类防火墙规则。应用不会自动配置端口映射。

使用 HTTPS 反代时，在 NAS 上创建标记文件 `touch /var/apps/yochacha/var/https-only` 并重启应用。之后从 HTTPS 地址登录，桌面图标的 HTTP 直连无法维持安全会话。

### 指定媒体存储目录

原生 FPK 的安装、升级和配置向导都提供「媒体存储目录」。留空会沿用当前设置。新装默认把媒体放在 `/var/apps/yochacha/var/data/objects`。数据库和默认备份仍在应用数据盘。

例如要将媒体放在第二块盘，先创建专用目录 `/vol2/私匣`，让应用账号 `yochacha` 能读写并进入该目录。向导填写 `/vol2/私匣`，应用使用其 `objects` 子目录。请使用真实路径，不要使用符号链接、公开共享目录或导入源目录。仅授予源目录读取权限不足以写入媒体。

**迁移已有图库**

1. 完成备份，停止私匣。确认原盘和目标盘都已挂载。自定义路径可在 `/var/apps/yochacha/var/media.path` 核对，该文件记录的路径包含 `objects`。
2. 把当前整个 `objects` 目录复制到目标目录下，保留属主和权限。保留原件，避免在两份副本上交替写入。切回默认位置时也要先复制最新的完整目录。
3. 在配置向导填写目标父目录，切回应用数据盘则填 `default`。切换时会逐文件比较内容，大图库可能耗时较长。内容不一致时会拒绝切换。
4. 启动后核对已有图片和视频，试导入一个小文件，确认写入目标盘。旧目录不会被自动删除。请保留自定义目录中的 `.yochacha-id` 和应用目录中的 `media.id`、`media.path`。挂载丢失或标记不匹配时，先恢复原挂载和权限再启动。

### 允许私匣读取 NAS 目录

在 fnOS 应用中心打开「Yochacha 私匣」的应用设置，**添加允许访问的路径**，只选需要导入的目录。回到私匣「导入 → 从 fnOS 导入」，刷新已授权目录。应用以专用账号 `yochacha` 读取文件，无需 root，也无需开放整个存储空间。

FPK 通过 [fnOS 共享授权接口](https://developer.fnnas.com/api/authorization/shared-access) 查询应用获准访问的目录。查询失败时暂停读取，请检查授权后重试。如果系统只在应用启动时提供路径，新增或移除目录后都要重启私匣。重启后请在「处理任务」中重新授权未完成的任务。

默认仅私匣管理员可以使用此功能。管理员给成员开启权限后，该成员可以浏览和导入应用获准访问的**全部目录**，包括以后新增的目录。详见[从 fnOS 导入](usage.md#从-fnos-导入)。

**旧 Docker 型 FPK 迁移**　先导出完整加密备份，离线保存并试恢复。停止旧应用，确认卸载时保留 `yochacha-fnos-library` 卷。安装原生 FPK 后从备份恢复，核对数据再处理旧卷。原生版不会自动接管 Docker 卷。

### fnOS 导入排障

若导入中断，请从 `/var/apps/yochacha/var/service.log` 提取首次报错前后约 30 秒的相关行。若刚重启，检查 `service.log.old`。只需提供以下信息。

- 应用版本、带时区的时间、当时的总数、已提交数和待提交数。
- 「数据库操作失败」的 `kind` 原值和 `sqlite_code`（若有），保留 `None`。仅凭这条提示无法判断数据库是否被锁。
- 同一任务相邻的 `fnOS input failed`、`fnOS commit failed`、进度保存失败或重启事件。保留阶段、序号、批量、`wait_ms` 和 `elapsed_ms`（若有）。前者包含等待连接和获取写事务的时间，后者记录事务开始至提交返回的耗时。

将任务、批次和请求 ID 分别替换为一致的代号。去掉路径、文件名、账号、地址、令牌和密钥，无需上传完整日志或数据库。

## 从源码构建 Docker 镜像

在源码根目录的 `.env` 中为本机 HTTP 设置 `YOCHACHA_SECURE=0`，再运行以下命令。请为测试实例选用独立的项目名和端口。

```sh
docker compose config --quiet
docker compose up -d --build --wait
```

## 远程访问

1. 在可信主机上配置 HTTPS 反向代理，转发到 `127.0.0.1:4380` 或实际端口。容器中的回环地址指向容器自身，分容器部署请使用私有网络。
2. 保留 Host、Cookie、Range 和流式响应，允许大文件上传，关闭代理缓存与请求、响应落盘缓冲。限制后端端口直连。
3. Compose 在 `.env` 中设 `YOCHACHA_SECURE=1` 并运行 `docker compose up -d --wait`。Linux 和 macOS 原生包用 `YOCHACHA_SECURE=1 ./start.sh` 启动。该选项控制 Cookie，TLS 证书仍需由代理提供。
4. 从 HTTPS 地址验证登录、上传和视频拖动。仅当加密库需要分发媒体时再配置 [CDN](cdn/README.md)，登录和管理请求始终走主站。

## 备份、升级与回滚

**转码性能变化。** 升级后沿用已保存的档位。高性能模式会直接使用新预算，最多预留服务可见总内存的 80%，可能影响同机其他服务。需要限制占用时可选择均衡或节能，详见[调整转码性能](usage.md#调整转码性能)。重启后在「处理任务」分别恢复 fnOS 导入和已提交批次的授权。直读尚未提交时，请保留源文件与访问权限。

1. **保留退路。** 记下当前程序版本、部署目录、项目名、卷和外部挂载。先做[完整备份](backup.md)，需要原样回滚时再做[停机备份](backup.md#停机备份)。保留旧镜像或安装包，给数据库迁移预留空间。
2. **更新程序和网页。** 按下表选择原来的安装方式。一个数据目录只能由一个主服务进程使用。
3. **验证后再开放访问。** 启动时自动迁移数据库，无需手动运行 SQL。刷新网页，用原账号登录，检查作品数量、共享、封面和视频。在「处理任务」补传或重新授权未完成的导入。

| 安装方式 | 如何更新 |
| --- | --- |
| 发行镜像 | 比对目标版 Compose 附件，保留本地配置。已使用 `latest` 时直接运行下方命令。原来使用数字标签的实例可先在 `.env` 中改为 `YOCHACHA_VERSION=latest` 或指定目标标签 |
| 源码 Compose | 切到目标源码，重新执行 `docker compose up -d --build --wait` |
| Windows | 备份后以原 Windows 用户运行新版安装程序，保留图库和配置，详见[升级与卸载](windows/README.md#升级与卸载) |
| Linux、macOS 原生包 | 停止旧进程，将新包解压到独立目录，用原用户、数据目录和媒体路径启动 |
| 原生 FPK | 停服备份应用数据，在应用中心覆盖升级，确认端口和数据目录 |

```sh
docker compose config --images
docker compose up -d --wait --pull always
docker compose ps
```

使用[独立回源](cdn/README.md#独立回源)时，主站与回源必须使用同一镜像版本，每次操作都要加载两个 Compose 文件。首次升级到分目录存储时，先停止旧回源，再一起更新两个服务。旧版回源找不到已迁移的文件，更新后要验证一次未命中缓存的媒体请求。

### 旧图库自动迁移

默认媒体根为 `objects/`，自定义路径沿用 `YOCHACHA_MEDIA`。恢复或清盘后的图库还会有一层 `library-<UUID>/`。新媒体按文件名前三位放入子目录，例如 `objects/abc/abcdef01234546789abcdef012345678`。目录按需创建，最多 4,096 个。请让外部备份工具递归包含整个媒体根。

首次升级到支持持久登录的 v19 数据库后，旧版内存会话需要重新登录一次。此后同一数据目录、同一访问地址和 Cookie 配置下，常规重启和升级会保留有效登录。切换 HTTP 和 HTTPS 部署配置后请重新登录。

升级前请先做[停机备份](backup.md#停机备份)。服务启动时先把当前图库的数据库版本升级到 v29，再按登记的对象分批迁移。浏览、下载和导入可以继续。前台繁忙时降低迁移频率，备份快照、删除和切库与迁移协调执行。机械硬盘上的大库可能需要较长时间。重启后自动继续，保留的旧库不会被主动搬动。

- **查看进度。** 日志中的「正在分批迁移媒体布局」包含当前图库和已处理的 UUID。看到「媒体布局扫描完成」表示已遍历登记对象。个别异常文件会单独重试。
- **处理异常。** 出现「媒体布局迁移未完成」时按日志中的对象 ID 检查挂载、权限、磁盘空间、长度及新旧路径冲突。保留现场和备份，核实内容前不要删除、覆盖或手动合并文件。两处都存在时，程序会拒绝读取、删除或备份该对象。
- **文件系统限制。** 迁移需要同一文件系统内的无覆盖原子重命名和目录同步。遇到磁盘写满、只读或不支持安全重命名等情况，会暂停并从上次进度重试，不会改用复制后删除。网络挂载上的支持情况取决于客户端、服务端与挂载方式。
- **清理冲突。** 日志出现「待清理媒体的新旧路径冲突」时，两份文件和清理记录都会保留，其他对象仍可访问。核实并将冲突副本备份到媒体根以外后，再重启服务重试清理。待清理记录对应的剩余文件可能在重启时被删除。

**升级失败时**，保留数据与日志，检查挂载、权限和磁盘空间。需要回退时停止新版，用旧程序和升级前备份在[独立空卷恢复](backup.md#恢复及升级回滚)。旧程序不能直接打开已升级的数据库。
