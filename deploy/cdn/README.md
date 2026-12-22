# 加密媒体 CDN 部署

[项目首页](../../README.md) · [部署与升级](../install.md) · [备份与恢复](../backup.md) · [故障排查](#故障排查)

CDN 可选，默认由主站直连提供媒体。**仅加密库可以启用 CDN**。已有加密媒体无需重传或转码。普通库首次入库后不能就地切换加密模式。

1. 按[部署指南](../install.md)启动主站，完成管理员初始化、媒体加密和恢复密钥验证。确认直连时能浏览和播放。
2. [准备三个 HTTPS 域名](#域名与反向代理)，选择[内置回源](#内置回源)或[独立回源](#独立回源)。大多数实例用内置模式即可。
3. [保存配置](#保存配置)，在边缘设置鉴权、回源和缓存。使用 CloudFront 时要先[部署密钥对](#aws-cloudfront)。
4. [测试并启用](#测试并启用)，验证未签名的请求即使命中缓存也会被拒绝。

## 域名与反向代理

| 站点 | 示例域名 | 路由 |
| --- | --- | --- |
| 主站 | `gallery.example.com` | 直接解析到可信主机，代理至 `127.0.0.1:4380` |
| 回源站 | `origin.example.com` | 只代理 `/media/v1/`，内置模式用 `4380`，独立模式用 `4381` |
| 加速站 | `cdn.example.com` | 指向厂商分配地址或自托管边缘，鉴权通过后向回源站的 `443` 端口请求密文 |

**主站**　配置受客户端信任的 HTTPS 证书和 `YOCHACHA_SECURE=1`。网页、脚本、登录、上传、管理、授权和密钥流量都走主站。不要把主站交给媒体 CDN 代理，也不要设置父域登录 Cookie。局域网 HTTP 无法提供解密所需的 [Service Worker 安全上下文](https://developer.mozilla.org/en-US/docs/Web/Security/Defenses/Secure_Contexts)。

**回源站**　保留 `Host: origin.example.com`，只允许媒体路径的 GET 和 HEAD。其他路径返回 404。清空 Cookie、Authorization 和 Referer，保留配置的回源鉴权头。条件允许时限制为边缘出口 IP 或使用双向 TLS。

**代理配置**　参考 [Nginx 示例](https://github.com/kci-lnk/yochacha/blob/main/deploy/cdn/nginx.conf)，从与运行版本匹配的源码中取用。替换域名、端口和证书路径，放到 `http` 上下文。已有默认站点时合并拒绝未知 Host 的规则，避免重复 `default_server`。

- 示例中主站为 `4380`，回源站为 **`4381`**。使用内置模式时，把回源站的 `proxy_pass` 改为 `http://127.0.0.1:4380`。两站仍需分别配置。
- 关闭主站缓存与请求、响应落盘缓冲，保留 SSE 和 Range。避免记录签名参数、Cookie、密钥和敏感头。示例关闭了访问日志并丢弃站点错误日志。
- 1Panel、宝塔和 Caddy 也应分开配置主站和回源站。容器化代理需通过私有网络连接后端，容器内的 `127.0.0.1` 指向代理自身。不要公开后端端口。
- 配置好相应后端后，运行 `sudo nginx -t && sudo nginx -s reload`。访问 `https://origin.example.com/api/status` 应返回 404 或被防火墙拒绝，不能出现主站内容。

## 内置回源

沿用主站进程和端口，无需加载 `compose.cdn.yaml`。不要设置 `YOCHACHA_CDN_KEY_FILE`、`YOCHACHA_CDN_KEY` 或 `YOCHACHA_CDN_SOCKET`，任一变量存在都会选择独立模式。设置 `YOCHACHA_CDN_SITES` 后只能选择清单中的地址。

[Windows 托盘](../windows/README.md)支持主站直连和内置回源。Windows 版通过当前用户的 DPAPI 保护 `distribution.key`，不提供独立回源进程。换账号或跨设备恢复后重新配置。托盘修改端口后，请更新代理示例中的端口。

在 Linux 和 macOS 上首次保存时，主站在活动库数据目录写入 `distribution.key`（权限 `0600`）和 `distribution.sealed`。能同时读取两者的人可以解密配置。请限制目录权限，部署密钥只留在主站。接下来直接[保存配置](#保存配置)。

## 独立回源

需要隔离进程和只读媒体挂载时选用。先启动过一次主站，确认 `library` 卷内已存在 `objects/`。Docker 及 Compose 需支持 `volume.subpath`。已有 CDN 配置请先看[切换模式](#轮换密钥与切换模式)。

### Docker Compose

以下以[快速开始](../../README.md#启动服务)的发行版 `compose.yaml` 为基础。把同版本源码中的 [compose.cdn.yaml](https://github.com/kci-lnk/yochacha/blob/main/compose.cdn.yaml) 放在旁边。若基础文件仍叫 `compose.release.yaml`，请相应替换命令里的文件名。

**生成部署密钥**　以下命令适用于 Linux 且容器 UID 10001 直接映射到宿主机的环境。已有密钥直接复用，切勿覆盖。rootless 或启用用户映射时按实际映射调整属主。

```bash
(
  set -eCo pipefail
  umask 077
  openssl rand -base64 32 | tr '+/' '-_' | tr -d '=' > distribution.key
  sudo chmod 400 distribution.key
  sudo chown 10001:10001 distribution.key
)
```

**合并配置**　保留快速开始写入的 `YOCHACHA_VERSION=latest` 或现有的自选标签。将 `YOCHACHA_IMAGE` 放在 `YOCHACHA_VERSION` 后面，确保回源与主站使用同一标签。清单使用小写 HTTPS 地址，不带端口、路径或尾斜杠。

```dotenv
YOCHACHA_IMAGE=kcilnk/yochacha:${YOCHACHA_VERSION}
YOCHACHA_SECURE=1
YOCHACHA_CDN_SITES=https://cdn.example.com,https://origin.example.com
YOCHACHA_CDN_ORIGIN_PORT=4381
YOCHACHA_CDN_SECRET_FILE=./distribution.key
```

**启动并验证**　先看 `config --images` 输出，两行应指向同一发行镜像。以后拉取、升级和重建都要加载两个文件，并沿用同一项目名。

```sh
docker compose -f compose.yaml -f compose.cdn.yaml config --images
docker compose -f compose.yaml -f compose.cdn.yaml up -d --wait
docker compose -f compose.yaml -f compose.cdn.yaml ps
docker compose -f compose.yaml -f compose.cdn.yaml exec -T gallery sh -ec 'test -r /run/secrets/distribution && test -S /ipc/publish'
docker compose -f compose.yaml -f compose.cdn.yaml exec -T origin sh -ec 'test -S /ipc/publish && test ! -w /objects && test ! -e /run/secrets/distribution'
```

从源码构建时使用仓库根目录的 `compose.yaml`，省略 `YOCHACHA_IMAGE`，先用两个文件执行 `build gallery`，再启动两项服务。外置媒体目录请单独只读挂载到 `origin` 的 `/objects`，保留目录结构。不要把整个图库卷或部署密钥挂给回源进程。

### Linux 和 macOS 原生包

用相同 UID 运行 `./start.sh` 和 `./yo-origin`，两者设置相同的 `YOCHACHA_CDN_SOCKET` 绝对路径，父目录权限 `0700`。

| 进程 | 环境变量 |
| --- | --- |
| 主站 | `YOCHACHA_SECURE=1`、`YOCHACHA_CDN_SITES` 及 `YOCHACHA_CDN_KEY_FILE`。部署密钥为 32 字节随机数的无填充 Base64URL 文本。设置文件路径后读取失败不会回退到 `YOCHACHA_CDN_KEY` |
| 回源 | `YOCHACHA_MEDIA` 指向媒体根目录，`YOCHACHA_CDN_BIND` 默认 `127.0.0.1:4381`。只需媒体读取权限和套接字访问权限 |

## 保存配置

管理员进入「设置 → CDN 加速」，选择服务商和媒体类型，填写加速与回源域名或从清单中选择。输入当前管理员密码保存。**保存后仍为直连。立即复制一次性显示的凭据，页面会在两分钟后隐藏。**

| 凭据 | 放在哪里 |
| --- | --- |
| 部署密钥 | 只留在主站，保护本地密封配置 |
| 回源密钥 | 交给边缘节点，强制覆盖回源请求头 `Yochacha-Origin-Auth`，不能透传用户提供的值 |
| 边缘签名密钥 | 交给边缘验签。CloudFront 改用受信公钥，私钥只挂到主站 |

自定义回源头需以 `Yochacha-` 或 `X-CDN-` 开头，只用字母、数字和连字符，以字母或数字结尾，最长 64 个字符。不要向 CDN 提供用户密码、媒体解密密钥或部署密钥。

<details>
<summary>分片、缓存和视频并发参数</summary>

| 参数 | 默认 | 可选范围 |
| --- | --- | --- |
| 每片块数（每块 1 MiB） | 4 | 1、2、4、8、16 |
| 签名有效期 | 600 秒 | 60–3600 秒 |
| 边缘缓存 | 30 天 | 1–365 天 |
| 每路视频并行请求 | 3 | 1–4 |
| 预取窗口（含当前片） | 2 | 1–4 |
| 单片超时 | 15 秒 | 5–60 秒 |

默认关闭「网络故障时允许主站直连」。慢网可先缩小分片和预取窗口，再检查边缘本身的超时设置。

</details>

## 边缘配置

- **先验签，再查缓存。** 覆盖所有入口，包括别名、默认域名和全部 `.bin` 路径。缓存键包含主机和完整路径，排除已验证的签名参数。只缓存成功返回的完整密文，边缘按 `s-maxage` 缓存，浏览器使用 `no-store` 或立即重新验证。
- **按原样回源。** 使用 HTTPS，Host 和 SNI 都为 `origin.example.com`。禁止重定向、错误缓存、Range 拆分回源、自动压缩、图片优化和转码。最大分片为 16 MiB 加 640 字节。不要记录签名查询串。
- **配置 CORS。** 只允许主站 `https://gallery.example.com`，允许 GET、HEAD，暴露 `Content-Length` 和 `X-Cache` 或 `CF-Cache-Status`。错误响应也要带 CORS，避免重复添加 Allow-Origin，不允许携带凭据。

### 通用或自托管 HMAC

使用同版本源码中的 [edge.mjs](https://github.com/kci-lnk/yochacha/blob/main/deploy/cdn/edge.mjs) 和 [local.mjs](https://github.com/kci-lnk/yochacha/blob/main/deploy/cdn/local.mjs)，准备 Node.js 22 或更新版本。将下列内容保存到仅运行账号可读的 `/etc/yo-edge.env`（`0600`），替换域名和密钥。

```dotenv
GALLERY=https://gallery.example.com
ORIGIN=https://origin.example.com
ORIGIN_HEADER=Yochacha-Origin-Auth
ORIGIN_KEY=<一次性回源密钥>
SIGNING_KEY=<一次性边缘签名密钥>
PORT=4382
```

在源码根目录运行 `node --env-file=/etc/yo-edge.env deploy/cdn/local.mjs`，用独立非特权账号托管进程，配置[边缘 HTTPS 代理](https://github.com/kci-lnk/yochacha/blob/main/deploy/cdn/self-hosted.conf)。禁止在外层代理开启绕过验签的缓存。

参考进程使用内存缓存，最多 128 MiB、8192 项，重启清空。最多同时处理 8 个请求，同一路径的并发冷请求可共用一次回源。单机部署可验证链路，跨地域加速需要另外部署节点。

自定义边缘时用 HMAC-SHA256。输入依次为完整路径、十进制到期秒、32 个十六进制随机字符，以 LF 分隔。密钥用原样 ASCII，摘要输出小写十六进制，查询参数依次为 `e`、`n`、`s`。

### Cloudflare Workers

将 `edge.mjs` 作为模块 Worker 绑定到专用加速域名。设置上例除 `PORT` 之外的五项，两个密钥用 Worker Secrets 保存。`ORIGIN` 必须指向不经过该 Worker 的源站。

通过 [Workers Cache API](https://developers.cloudflare.com/workers/runtime-apis/cache/) 在函数内缓存，不同节点可能分别回源。上线前核对[服务条款](https://www.cloudflare.com/en-ca/service-specific-terms-application-services/)、视频及大文件分发权限、资源限制和日志采集。

### 阿里云 CDN 与腾讯云 CDN

两者均使用十进制 Unix **签发时间**、无连字符 UUID 和固定 `uid=0`，按厂商方式 A 计算 MD5。控制台有效期必须与私匣的签名有效期一致。

| 服务 | 签名参数 | 配置重点 |
| --- | --- | --- |
| [阿里云方式 A](https://help.aliyun.com/zh/cdn/user-guide/type-a-signing) | `auth_key` | 全路径鉴权，按[缓存与回源规则](https://help.aliyun.com/zh/cdn/user-guide/configure-url-signing)处理鉴权参数 |
| [腾讯云 Type A](https://cloud.tencent.com/document/product/228/41623) | `sign` | 验签后缓存键排除该参数，回源可能保留签名。配置[回源请求头](https://cloud.tencent.com/document/product/228/45078)覆盖同名值 |

### AWS CloudFront

使用自定义 HTTPS Origin、[Origin Custom Headers](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/add-origin-custom-headers.html)、受信密钥组和[自定义策略签名 URL](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/private-content-creating-signed-url-custom-policy.html)。先在空的受保护目录生成密钥，上传公钥，私钥仅挂到主站。私钥文件须由主站服务账号读取，Docker 镜像内的 UID 是 10001。

```sh
umask 077
openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:2048 -out private.pem
openssl pkey -in private.pem -pubout -out public.pem
openssl pkcs8 -topk8 -nocrypt -in private.pem -outform DER -out cloudfront.key
```

在主站另加 Compose 覆盖文件，在基础文件和可选的 `compose.cdn.yaml` 之后加载，每次运行 Compose 都要保留该覆盖文件。替换公钥 ID 和绝对路径。

```yaml
services:
  gallery:
    environment:
      YOCHACHA_CLOUDFRONT_ID: <公钥ID>
      YOCHACHA_CLOUDFRONT_KEY_FILE: /run/secrets/cloudfront
    secrets: [cloudfront]
secrets:
  cloudfront:
    file: /secure/cloudfront.key
```

限制查看器访问，选择上述密钥组。缓存键排除查询参数、Cookie 和用户请求头，禁用压缩，将错误缓存 TTL 设为零。用响应头策略提供 CORS 并验证拒绝响应。

主站使用 RSA-2048、PKCS#1 v1.5 和 SHA-256 签名，URL 带 `Hash-Algorithm=SHA256`。签名覆盖媒体版本目录下的 `*.bin`，测试对象用精确路径。无需跨域共享登录 Cookie。

## 测试并启用

1. 管理员点击「测试连接」。浏览器通过 Service Worker 获取临时合成测试对象，检查验签、解密、跨域、缓存和站点隔离。缓存头缺失时无法证明命中，源站白名单导致无法直接探测时还要从受信主机验证。
2. 测试通过后，在**两分钟内**用同一管理员会话输入密码并点击「启用 CDN」。重新保存或在其他页面发起测试会使旧结果失效。出现配置冲突时重新打开设置并重测。
3. 刷新其他页面。用测试媒体核对图片、封面、拖动播放和下载。`/api/media/tickets` 只走主站，边缘只接收签名的 `.bin` 请求，不携带 Cookie 或 Referer。确认首次 MISS、再次授权访问 HIT，缺签或过期仍被拒绝。勿分享含签名和凭据的网络记录。

## 故障排查

| 现象 | 优先检查 |
| --- | --- |
| 设置不可用 | 媒体加密、HTTPS、浏览器 Service Worker、部署密钥、许可域名和套接字 |
| 边缘返回 403 | 系统时间、签名参数顺序、密钥、有效期和 URL 改写。参考边缘也拒绝 Range 请求 |
| 参考边缘返回 422 | 密文长度、类型、编码、响应头和文件完整性。暂停受影响线路，核实源文件后清理损坏缓存 |
| 参考边缘返回 502 或 503 | 502 检查源站证书、Host、回源头和套接字。503 检查环境变量与并发上限 |
| 一直 MISS | 缓存键是否包含签名参数，是否采用边缘 TTL，是否反复切换节点 |
| 测试正常但无法显示 | 主站 Worker、CSP、错误响应的 CORS、媒体版本及缓存内容 |

## 轮换密钥与切换模式

**共享访问始终由主站提供。** 开启 CDN 后，本人浏览自己的媒体仍按配置加速。共享接收人的封面、预览、视频和下载由主站直接校验当前权限，包括从收藏夹打开的内容。主站不再向接收人签发 CDN 链接及解密密钥。这条路径独立于网络故障回退选项，请为共享访问预留主站带宽。

升级前已签发给接收人的链接可能在到期前有效。若要立即作废，请在服务商处撤销旧签名密钥并清除缓存，再使用新密钥启用分发。已经交付到设备的数据无法收回。

- **回源密钥**可在线轮换，上一把保留 600 秒。期间更新所有边缘再测试，连续轮换会提前淘汰更早的密钥。
- **签名密钥、服务商或域名**变更前先停用。更换服务商、加速域或回源域会生成新凭据和命名空间。更换回源头、调整方式 A 有效期也需先停用。按需将旧签名密钥暂存到 `PREVIOUS_SIGNING_KEY` 或厂商备用密钥，旧 URL 到期后删除。CloudFront 先添加新公钥，再替换主站私钥和 ID，重启验证后撤掉旧公钥。
- **退回直连**可在设置中停用 CDN 并刷新页面。停用、删除或撤销共享无法收回已交付的密钥和边缘副本。怀疑泄漏时立即在厂商处禁用分发、撤销旧密钥并清缓存。
- **切换回源模式**前先停用 CDN、停服，安全备份并移走活动库中的旧密封配置和配套密钥。保留卷及外部密钥。独立模式切回内置时，在同一项目用两个文件停止 `origin`，再只用基础文件重建主站，调整回源端口后重新配置并测试。只移除环境变量无法解密旧配置。

<details>
<summary>本机开发与自动化测试</summary>

在源码根目录运行 `pnpm --filter @yochacha/web build` 构建 Worker，再用 `pnpm dev` 启动。浏览器在本机访问 `http://127.0.0.1:5173`。手机上的回环地址指向手机自身。`YOCHACHA_CDN_LOCAL=1` 仅供隔离的回环测试。

`pnpm test:cdn` 使用临时加密库、临时密钥和模拟边缘，需开发依赖和 Chrome。另可运行 `node tests/e2e/integration/cdn-compose.mjs` 测试独立回源容器。

</details>
