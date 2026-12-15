# 从直连启用加密媒体 CDN

适用于加密实例。没有 CDN 时继续按 [README](../../README.md) 启动，保持原有单端口和直连 Range。已有加密库无需重传、重新加密、转码或迁移 SQLite。未加密且已固定的库无法就地切换，不要手改 settings。上线前先用合成数据验证。

## 默认使用内置回源

1. 启动主服务，在「设置 → CDN 加速」选择服务商，分别填写加速域名和回源域名，例如 `cdn.example.com` 和 `origin.example.com`。主站使用第三个域名。不要填写路径或端口。首次输入管理员密码并保存后，立即复制一次性显示的凭据。保存配置不会开启加速。
2. 按第 2 节设置 HTTPS。内置模式下，将 [Nginx 示例](nginx.conf) 中回源站点的 `proxy_pass` 从 4381 改到主服务端口（默认 4380），保留 `Host origin.example.com`。仅转发 `/media/v1/`，其他路径必须由代理返回 404。不要转发 Cookie 或 Authorization。生产主站应设置 `YOCHACHA_SECURE=1`。
3. 跳过第 3 节，按第 4 节在厂商或自托管边缘配置鉴权。回到页面「测试连接」，通过后在两分钟内输入密码启用。更换域名需先停用、保存、更新边缘凭据并重新测试。CloudFront 仍需预部署 RSA 密钥。

内置模式由主进程直接鉴权并读取密文，不启动额外进程。需要进程隔离和只读媒体挂载时，使用第 3 节的独立回源。配置了 `YOCHACHA_CDN_KEY_FILE`、`YOCHACHA_CDN_KEY` 或 `YOCHACHA_CDN_SOCKET` 任一项就会选择独立模式。设置 `YOCHACHA_CDN_SITES` 后，两种模式都只允许选择清单中的地址。

首次保存时在活动库的数据目录生成 `distribution.key`（权限 0600），用于保护同目录的 `distribution.sealed`。能读取两者的人可以解密分发配置，请限制目录权限。部署密钥不交给 CDN。迁移实例时安全保管配套文件，应用内整库备份不含这两个文件。密钥丢失、配对错误或权限过宽会暂停分发。

## 本机调试

1. 确认媒体库已加密。仅启动 `pnpm dev` 或 `./start.sh` 即可打开配置页面。首次开发调试前先构建前端，确保 Worker 文件存在。
2. 在服务器本机用 `http://127.0.0.1:5173` 调试。手机上的 127.0.0.1 指向手机自身。局域网 HTTP 地址无法运行解密所需的 Service Worker，请使用客户端信任的 HTTPS。访问主站和连接回源是两项独立检查。
3. 开发环境可执行 `pnpm test:cdn`，它使用临时加密库、临时密钥、本机回源与模拟边缘节点验证完整链路，不会开启现有图库的 CDN。需要完整开发依赖和 Chrome。请勿将仅供回环测试的配置暴露到局域网。

## 1. 部署画廊

安装 Git、Docker Engine 和带 Compose 的 Docker，确认支持命名卷 volume.subpath。进入仓库根目录。新库用下面的命令，已有库先核对项目名、挂载和备份，保留原有 .env，不执行初始化步骤。

```sh
docker compose version
docker compose config --quiet
docker compose up -d --build --wait
docker compose exec gallery cat /data/setup-token
```

只在可信本机终端查看初始化凭据。配置下一节的主站 HTTPS 后访问 gallery.example.com，设置管理员、勾选媒体加密，输入密码生成恢复密钥，离线保存并回填验证。首次入库后存储模式固定。请保留设备原件和独立备份。

## 2. 准备网络和证书

| 域名 | DNS | HTTPS 后端 |
| --- | --- | --- |
| gallery.example.com | A 指向可信主机 | 127.0.0.1:4380 |
| origin.example.com | A 指向源主机 | 内置 127.0.0.1:4380，独立 127.0.0.1:4381，仅 /media/v1/ |
| cdn.example.com | CNAME 指向厂商分配地址，或 A 指向自托管边缘 | 边缘鉴权后向 origin.example.com:443 拉取 |

三者可同机但必须隔离站点。主站、脚本、上传、认证、管理、授权与密钥流量禁止通过不可信 CDN 终止 TLS。启用 Secure 后登录使用 [__Host- 前缀](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Set-Cookie)的主机 Cookie，限制 Path=/、Secure、HttpOnly 和 SameSite=Strict，退出时按相同作用域删除。非安全本地开发仍使用 yo_session。升级请重新登录，不要设置父域登录 Cookie。DNS 中主站、源站用纯解析。按厂商要求完成域名验证，在鉴权与回源规则准备好后再切换加速域名。限制防火墙，公网仅开放必要的 443 和证书验证端口，管理端口只对运维网开放。4380、4381 和自托管 4382 只绑定回环。源站优先仅允许边缘出口 IP 或 mTLS，并保留回源头。

用 ACME 客户端分别签发主站和源站证书，如已安装 Certbot 可在运维终端执行下列交互式 DNS 验证。生产请换用域名商 DNS 插件自动续签并在更新后重载 Nginx。加速域名由边缘配置匹配证书。

```sh
sudo certbot certonly --manual --preferred-challenges dns -d gallery.example.com
sudo certbot certonly --manual --preferred-challenges dns -d origin.example.com
```

使用[完整 Nginx 示例](nginx.conf)替换域名和证书路径，放到 http 上下文。已有默认虚拟主机时合并拒绝未知 Host 的规则，避免重复 default_server。执行 `sudo nginx -t && sudo nginx -s reload`。禁止缓存主站正文、请求和响应落盘缓冲、记录 URL 参数和敏感请求头。示例关闭访问日志并丢弃虚拟主机错误日志，如需排障，使用仅包含状态码、延时和请求 ID 的脱敏指标。

1Panel、宝塔可分别建立两个反向代理网站，分别申请证书。主站代理 / 到 4380，设置 HTTP/1.1、关闭缓存、请求缓冲、响应缓冲及压缩改写，保留 SSE 长连接和 Range。源站只将 /media/v1/ 交给内置 4380 或独立 4381，其他路径返回 404，保留指定回源头，清空 Cookie 与 Authorization。检查面板附带的 WAF、静态缓存、日志和错误页。容器化 OpenResty 的 127.0.0.1 指向代理容器自身，需使用私有网络分别连接 gallery:4380 和 origin:4381，不能为图方便放开公网端口。Caddy 等代理同样要独立站点、限制路径、关闭正文缓存并验证流式上传。

## 3. 可选的独立只读回源

部署密钥单独生成一次，绝不交给边缘。以下示例适用于 Linux 上 UID 10001 直接映射的 Docker，rootless 部署按 UID 映射调整。已有文件时禁止覆盖。也可以在机密管理系统中提供同样的 32 随机字节、无填充 Base64URL 文本。

```sh
(umask 077; set -C; openssl rand -base64 32 | tr '+/' '-_' | tr -d '=' > distribution.key)
sudo chown 10001:10001 distribution.key
sudo chmod 400 distribution.key
```

在已有 .env 中合并这些非敏感参数，域名只能是小写 HTTPS 起源，不带路径、参数、尾斜杠或端口。仅允许自己控制的域名，避免通配域名、内网解析或用户可接管的 DNS。

```dotenv
YOCHACHA_SECURE=1
YOCHACHA_CDN_SITES=https://cdn.example.com,https://origin.example.com
YOCHACHA_CDN_ORIGIN_PORT=4381
YOCHACHA_CDN_SECRET_FILE=./distribution.key
```
使用发行镜像时，在 .env 同时指定 `YOCHACHA_VERSION=0.1.1` 和 `YOCHACHA_IMAGE=kcilnk/yochacha:0.1.1`，将下方的 compose.yaml 换成 compose.release.yaml 并移除 --build。主站和独立回源共用一个镜像。


```sh
docker compose -f compose.yaml -f compose.cdn.yaml config --quiet
docker compose -f compose.yaml -f compose.cdn.yaml up -d --build --wait
docker compose -f compose.yaml -f compose.cdn.yaml ps
docker compose -f compose.yaml -f compose.cdn.yaml exec gallery sh -c 'test -r /run/secrets/distribution && test -S /ipc/publish'
curl -i https://origin.example.com/api/status
```

最后一项应为 404 或防火墙拒绝，不能出现画廊页面。不要挂载整个 library 卷给 origin。若历史部署将媒体另挂 YOCHACHA_MEDIA，按实际目录只读挂载至 /objects，保持代次目录结构。仅当对象子目录存在时启动 origin，建议先按第一步启动主站。

非容器部署可用 `cargo build --release --locked --bins` 和 `pnpm --filter @yochacha/web build`，主站 YOCHACHA_WEB 指向构建后的 dist。给两个服务设置相同的 YOCHACHA_CDN_SOCKET 绝对路径，父目录 0700、同 UID。主站设置 YOCHACHA_CDN_SITES、YOCHACHA_SECURE=1 和 YOCHACHA_CDN_KEY_FILE。密钥文件优先于 YOCHACHA_CDN_KEY，文件无效时不会回退到环境变量。只给 yo-origin 传 YOCHACHA_MEDIA、套接字和可选 YOCHACHA_CDN_BIND（默认 127.0.0.1:4381）。不用时不启动该二进制，主站不配置套接字。YOCHACHA_CDN_LOCAL=1 仅供隔离回环测试。生产使用构建产物，Vite 开发时先执行 pnpm --filter @yochacha/web build，开发代理从本机 API 读取构建出的 Worker。

## 4. 配置管理员和边缘

1. 管理员重新登录后进入「设置 → CDN 加速」。选择适配器、加速和回源地址、图片、视频、缩略图与封面。默认不允许故障直连。高级参数为每片 1、2、4、8、16 个 1 MiB 块，签名 60–3600 秒，边缘缓存 1–365 天，默认 4、600、30。每路视频并行 1–4，预取窗口含当前片 1–4，单片超时 5–60 秒，默认分别为 3、2、15。慢网先缩小分片和窗口。边缘本身另有超时。
2. 输入当前管理员密码保存。在两分钟内分别复制一次性显示的回源密钥和边缘签名密钥，妥善保管。默认头名 Yochacha-Origin-Auth，自定义仅接受 Yochacha- 或 X-CDN- 前缀，名称须以字母或数字结尾。CloudFront 只使用独立部署的私钥。查看设置不会再次返回真实凭据。应用将配置原子密封至活动库目录 distribution.sealed。独立模式由部署环境指定许可地址、套接字及密钥来源。
3. 添加加速域名，源站选自有 HTTPS 域名，Host 和 SNI 都为 origin.example.com，443。强制覆盖同名回源头，禁止从用户请求透传该值。禁止源站跳转，禁止转发 Cookie、Authorization 和 Referer。不填写任何媒体解密密钥、用户密码或完整云 AccessKey。
4. 保护整个加速域名，包括别名、默认域名和 .bin。每次先校验签名与期限，再查缓存。缓存键包含主机和完整路径，去掉已验证的签名参数。仅对成功完整密文使用 s-maxage 或控制台强制边缘 TTL。不要让 max-age=0、浏览器 no-cache 或随机查询使每次都回源。浏览器返回 no-store 或立即重新验证。关闭错误缓存、Range 拆回源、自动压缩、图片优化、媒体转码、内容改写。边缘最多接收 16 MiB + 640 字节的逻辑对象。
5. CORS 只允许 https://gallery.example.com，允许 GET、HEAD，暴露 Content-Length、X-Cache 或 CF-Cache-Status，403 等错误响应也要携带 CORS。不要重复添加多个 Allow-Origin。不允许携带凭据。签名 URL 仅短时有效，仍不得记录查询串。按实际并发配置带宽、速率和预算告警。

### 通用或自托管 HMAC

参考实现使用 [edge.mjs](edge.mjs) 和 [local.mjs](local.mjs)。Node 22 以上，使用独立非特权用户和受限环境文件，例如 /etc/yo-edge.env（0600），替换占位符。不要提交凭据。

```dotenv
GALLERY=https://gallery.example.com
ORIGIN=https://origin.example.com
ORIGIN_HEADER=Yochacha-Origin-Auth
ORIGIN_KEY=<一次性回源密钥>
SIGNING_KEY=<一次性边缘签名密钥>
PORT=4382
```

在仓库根运行 `node --env-file=/etc/yo-edge.env deploy/cdn/local.mjs`，用系统进程管理器保持运行。配置[边缘 HTTPS 代理](self-hosted.conf)。此参考代理在 RAM 内按 LRU 留存最多 128 MiB、8192 项，同时最多 8 个请求，同一进程合并相同路径的并发冷请求，重启清空。无论命中与否均验证响应类型和限长，只输出允许的响应头。超限返回 503，外层代理应设置连接与请求频率限制。进程还需额外的传输缓冲内存。单机部署便于验证，不自动产生跨地域加速。接入其他边缘平台须实现相同的先验签规则。签名为 HMAC-SHA256，输入按顺序是路径、十进制到期秒、32 位随机十六进制串，中间以 LF 分隔，密钥为原样 ASCII，输出小写十六进制，参数依次为 e、n、s。禁用外层绕过函数的公开缓存。

### Cloudflare Workers

部署 edge.mjs 为模块 Worker，绑定专用加速域。上例前五个变量中两个 KEY 用 Worker Secrets，ORIGIN 指向不经过该 Worker 的源站。用 [Workers Cache API](https://developers.cloudflare.com/workers/runtime-apis/cache/) 在函数内按无查询路径缓存，不启用可跳过 Worker 的响应缓存。不同节点可能分别回源。核对响应长度、错误 CORS、Workers 资源限制、日志采集和套餐。按[服务条款](https://www.cloudflare.com/en-ca/service-specific-terms-application-services/)，非 Enterprise 客户分发视频或大文件需确认使用适用的付费服务，分片或加密不会豁免限制。不要因为配置了 Worker 就假设当前合同允许视频。

### 阿里云 CDN 与腾讯云 CDN

使用 CDN 自有源站产品，按用途选合适加速类型。不是对象存储签名、点播或 EdgeOne 配置。两者均用十进制 Unix 签发秒和控制台有效时长，必须和后台秒数一致。rand 使用无连字符 UUID，uid 固定 0，按厂商 Type A 规则计算 MD5。该算法只用于厂商访问控制。若组织不允许 MD5，请选 HMAC 或 CloudFront。

- [阿里云方式 A](https://help.aliyun.com/zh/cdn/user-guide/type-a-signing)用 auth_key，开启全部路径鉴权。按[缓存与回源规则](https://help.aliyun.com/zh/cdn/user-guide/configure-url-signing)验证后去除鉴权参数。在回源 HTTP 请求头配置中覆盖回源头，核对[产品限制](https://help.aliyun.com/zh/cdn/product-overview/limits)和大文件规则。
- [腾讯云 Type A](https://cloud.tencent.com/document/product/228/41623)用 sign，鉴权范围包含所有 .bin。验证后缓存键忽略该参数，回源仍可能带签名，禁止记录查询串。按[回源请求头](https://cloud.tencent.com/document/product/228/45078)选择设置或覆盖。旧版面板与新版策略不同，单文件上限以实际产品和地区为准，不套用旧控制台限制。

### AWS CloudFront

使用自定义 HTTPS Origin、[Origin Custom Headers](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/add-origin-custom-headers.html)、受信密钥组和[自定义策略签名 URL](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/private-content-creating-signed-url-custom-policy.html)。先在安全目录生成密钥，上传公钥，私钥仅挂到主站。私钥文件须由 UID 10001 可读。

```sh
umask 077
openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:2048 -out private.pem
openssl pkey -in private.pem -pubout -out public.pem
openssl pkcs8 -topk8 -nocrypt -in private.pem -outform DER -out cloudfront.key
```

在主站另加 Compose 覆盖文件，跟随 compose.cdn.yaml 加载。替换公钥 ID 和绝对路径。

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

限制查看器访问，选择上述密钥组。缓存策略排除查询、Cookie 和用户头，禁用压缩，错误 TTL 为零。使用响应头策略提供 CORS 并验证拒绝响应。签名覆盖版本目录下的 *.bin，RSA-2048 PKCS#1 v1.5、SHA256、Hash-Algorithm=SHA256。测试对象使用精确路径。大文件参见[配额](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/cloudfront-limits.html)。本实现未发放 Signed Cookie，不需要跨域共享父域 Cookie。

## 5. 验收、轮换与回滚

- 「测试连接」只让已登录管理员的 Worker 访问部署允许的地址。主站生成两分钟有效的合成 PNG 密文测试对象，不主动请求外部地址。检查合法签名、两次响应逐字节一致、跨域、认证解密、解码、不同凭证命中、缺失/错误/过期签名拒绝、未认证回源和主站路由隔离。HTTP 错误被 CORS 隐藏时显示无法确认。若 IP 白名单阻止直接探测，在受信主机手动确认。缓存头缺失不能证明命中。关键鉴权失败不可在界面启用。启用时服务端要求同一管理员会话在两分钟内交回最近一次探测的密文字节，主站只预告其 SHA-256 摘要。另一页面重新测试或保存会使旧测试失效。该校验只能证明取得了测试对象，拥有回源凭据的管理员可以直接取回，不能证明厂商安全策略全部正确。保存需提交设置查询返回的 revision，遇到 409 应重新打开面板核对配置并重测。
- 再次输入密码启用，刷新其他标签。用开发者工具查看图片、封面、视频和下载。/api/media/tickets 仅主站，响应 no-store。媒体域仅有 .bin、无 Cookie、无 Referer。切勿导出含凭据的 HAR。验证首个 MISS、另一授权账号 HIT、无签名仍 403、拉动进度条时 206 和回源出口流量。清缓存时按无签名完整路径或版本目录操作。
- 403 先检查时间同步、参数名、主备签名密钥、回源头覆盖和 URL 改写。422 表示参考边缘发现对象长度、类型、编码、响应头或读取异常，请核对缓存与盘上密文。502 检查源站证书、Host、IPC 权限、服务状态、文件长度和并发。一直 MISS 检查边缘是否尊重 s-maxage、缓存键和二进制规则。无图片时检查 Worker 是否由主站提供、证书和 CSP、CORS、版本是否已清理。完整性错误时停用受影响线路，核对磁盘、缓存字节和代理改写后清理受损缓存，勿跳过认证。
- 回源密钥可以在线轮换，保留上一把密钥 600 秒，期间更新所有边缘，再测试。再次轮换会挤掉上上一把。更换厂商、加速域、回源域、头名、签名密钥或方式 A 的签名有效期前先停用。更换回源域同样会重新生成凭据和命名空间。跨厂商或加速域更换不会保留旧回源头的授权。边缘签名轮换时将旧值放入 PREVIOUS_SIGNING_KEY 或厂商备用密钥，旧 URL 到期后删除。CloudFront 先加新公钥，再更新主站私钥及 ID 并重启，最后撤旧公钥。怀疑泄漏应立即撤旧值并封锁旧回源链路。切换加速域或厂商会生成新命名空间和凭据。新旧域过渡时先同时加入许可清单并重启，验证新域后移除旧域。改 IP 或聚合规格后检查命中。旧 TTL 不会因保存设置自动缩短。
- 删除、分享撤回或停用无法清除浏览器已取得的文件密钥和所有边缘副本。紧急情况在厂商禁用分发、撤销签名密钥并清缓存。服务端无云账号和自动清理权限。自托管边缘重启即可清空。
- 密封文件无法解密，或已启用配置不再符合部署许可时，暂停签发和分发，不自动切换直连。先检查原始密钥、权限、域名清单与签名配置，恢复后重启。原有受会话和媒体权限保护的主站下载接口仍可用。移除独立回源环境变量无法自动解密旧配置。
- 退回直连只需停用 CDN 并刷新页面。若要切换部署模式，请先停用 CDN，停止主服务并将旧密封文件及相应部署密钥安全移出活动目录，再按目标模式重新配置。从独立 Compose 切回内置时，用同项目名执行 `docker compose -f compose.yaml -f compose.cdn.yaml stop origin` 和 `docker compose -f compose.yaml up -d --wait`。保留卷、旧镜像及部署密钥。更换部署密钥时先停用、停主站并离线备份旧密封配置和密钥，移走旧配置，再用新密钥重新配置。数据库仍是 v5，回滚前检查版本兼容与备份。整库恢复默认停用 CDN，重新配置后再切换流量。
