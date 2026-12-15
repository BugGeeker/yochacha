# 多用户权限与安全审计

审计日期为 2026-12-15。范围为基于 `81cc0eb` 的本地工作树，包含尚未提交的 ZIP 下载功能。审计对照 [OWASP 对象级授权](https://owasp.org/API-Security/editions/2023/en/0xa1-broken-object-level-authorization/)和[功能级授权](https://owasp.org/API-Security/editions/2023/en/0xa5-broken-function-level-authorization/)，核对了 OpenAPI 中 65 条路径、77 个操作及相关服务端实现。测试使用本地临时数据库、合成媒体和独立会话，未访问生产数据，未检查实际服务器、反向代理、云 CDN 配置或历史访问记录。

**结论**　在普通库和加密库的已测场景中，未发现普通成员 A 能绕过共享授权读取或更改成员 B 的私有作品。所有 23 个管理操作均拒绝普通成员。此结果仅适用于所测版本和场景，无法判定线上是否曾发生越权。

## 权限验证

| 场景 | 实测结果 |
| --- | --- |
| 未登录、尚未改初始密码或尚未验证密钥 | 未登录请求私有媒体返回 401。未完成必要步骤的会话不能进入图库或使用管理功能 |
| A 持有 B 的私有资源 ID | 作品集、播放信息、原图、缩略图均返回 404。HEAD、Range 和条件请求也未取得内容。图库、创作者、历史任务及筛选记录未返回 B 的数据 |
| A 修改 B 的内容 | 标签、标题、排序、归组、解散、补传、提交、取消导入等请求被拒绝。A 也不能把 B 的作品挂入自己的作品集 |
| B 只读共享给 A | A 可看可下载。授权仅适用于指定接收者和作品集，不能跨集套用或转授。接口隐藏私有作者、标签、原文件名字段。公开标题初始值可能等于文件名，原件可能含位置等元数据 |
| B 撤销共享 | 旧授权无法重新读取作品集或媒体、续传共享 ZIP 或申请新 CDN 票据。已经下载的副本无法收回，已签发的 CDN 地址可能在有效期内继续使用，默认 600 秒。详见 [CDN 部署说明](cdn/README.md) |
| 管理员与普通成员 | 管理员通过常规图库接口也无法直接查看 B 的未共享作品。管理员有整库备份权限，可导出所有成员的元数据及媒体对象。未启用媒体加密时尤其要保护备份 |
| 会话及后台任务 | 锁定 A 后，A 的其他会话失效，B 仍可访问自身数据。A 不能查询 B 的待处理批次内容、重试或重新授权 B 的任务 |

## 本次修复

1. **同机文件访问风险，取决于上级目录和 ACL。** 在 Unix 系统以 `umask 022` 直接启动服务时，复测发现新建的 SQLite 主文件、WAL 及共享内存文件为 `0644`。若其他本机账号能进入目录，就可能读取账号哈希及图库元数据。[服务入口](../apps/api/src/main.rs)现在在创建工作线程前收紧文件创建权限，保留调用方更严格的限制。测试确认三种新文件均不允许组或其他用户访问。已有文件和外部挂载权限未改动。
2. **配置披露，低风险。** [状态接口](../apps/api/src/auth/status.rs)仅向完成登录流程的管理员返回备份保留天数和存储模式锁定状态。任务授权时长、视频顺序和 CDN 状态仅供已就绪的成员使用。登录页仍可读取站点语言和加密开关。
3. **恢复时的归属完整性。** 原有外键校验无法保证相互引用的记录属于同一人。[恢复校验](../apps/api/src/backup/restore/validation.rs)现在拒绝作品与导入批次、作品集与成员作品、封面或创作者跨账号关联的归档，允许显式共享。此项防护针对异常备份，未发现普通成员通过正常写入接口建立这些异常关联的途径。

## 仍需关注

- **公网开放前**，在受信网络完成首次初始化。空实例允许可访问者创建首位管理员或发起恢复。按[部署说明](install.md)启用 HTTPS、设置 `YOCHACHA_SECURE=1` 并限制后端端口直连。
- **账号安全**，当前[密码策略](../apps/api/src/auth/credentials.rs)允许单字符密码，现有产品测试明确保留这一行为。本次未更改登录兼容性。建议所有账号使用独立随机长密码，未启用多因素认证时至少 15 个字符，参见 [OWASP 身份验证指南](https://cheatsheetseries.owasp.org/cheatsheets/Authentication_Cheat_Sheet.html)。应用按账号限流，公网还应在可信入口限制认证请求频率和并发。多用户部署应对媒体盘设置容量告警，上传大小限制不等同于用户总配额。
- **已有安装**，核对数据、媒体、备份目录及 ACL。独占部署可采用服务账号专有目录 `0700`、数据库及附属文件 `0600`。不要对共享挂载点递归改权。启用媒体加密也要保护数据库和备份。

## 依赖安全复查

在 `bfc6839` 基础上更新了 [Cargo.lock](../Cargo.lock)。`cargo audit -D warnings` 扫描 312 项依赖，报告 0 项已知漏洞、0 项警告，忽略列表为空。此前前端 `pnpm audit` 扫描 329 项，未报告已知漏洞。

| 公告 | 处理结果 |
| --- | --- |
| [SQLite WAL 页大小问题](https://rustsec.org/advisories/RUSTSEC-2026-0459.html) | SQLx 升至 0.9.1，libsqlite3-sys 从 0.30.1 升至 0.40.0，内置 SQLite 3.54.1。[引擎版本测试](../apps/api/src/db/mod.rs)要求实际链接的 SQLite 至少为 3.54.0 |
| [curve25519-dalek 的 AVX-512 后端](https://rustsec.org/advisories/RUSTSEC-2026-0620.html) | 从 4.1.3 升至 5.1.0。原 crypto_box 0.9.1 仅支持 4.x，[共享密钥封装](../crates/crypto/src/lib.rs)改用 dryoc 2.1.1 的兼容接口，保留原密文格式 |
| [paste 停止维护](https://rustsec.org/advisories/RUSTSEC-2024-0436.html) | utoipa 升至 6.0.0，utoipa-axum 升至 0.3.0。AVIF 编码器固定到 [rav1e 官方迁移提交](https://github.com/xiph/rav1e/commit/c247d53ae43dd1312dbd90117c45e4c0ee6b06ce)。两条依赖链均已使用 pastey，锁文件中已移除 paste |

**AVIF 兼容性**　该提交仍标记为 0.8.0，ravif 要求至少 0.8.1，因此通过[本地转发包](../crates/media/compat/rav1e/Cargo.toml)接入。核对了该提交与 0.8.1 的编码源码，差异仅为宏引用路径。用同一张 PNG 测试图分别转码，新旧 AVIF 文件逐字节一致。没有缓存的构建环境需能从 GitHub 拉取固定提交。待 crates.io 发布满足 ravif 要求且已移除 paste 的版本后，可删除转发包和[根清单](../Cargo.toml)中的对应补丁，再更新锁文件并复查。

在临时加密库中先用升级前的程序创建共享，再用新版读取并追加作品，最后换回旧版读取两份作品。新旧版本读取的文件均与原始数据逐字节一致。另保留了旧版生成的固定密文作为单元测试，验证兼容性及篡改拒绝。此次依赖变更无需重新生成密钥或重新分享。

## 回归入口

新增的[权限集成测试](../tests/e2e/integration/permissions.mjs)已接入 `pnpm test:integration`。测试从 OpenAPI 读取管理操作清单，新增操作时需补全对应的拒绝用例。另见[多账号任务](../tests/e2e/integration/matrix.mjs)、[下载](../tests/e2e/integration/downloads.mjs)和 [CDN](../tests/e2e/integration/cdn.mjs) 测试。

```sh
cargo audit -D warnings
cargo test --workspace --locked
cargo build --locked && node tests/e2e/integration/permissions.mjs
pnpm test:integration
pnpm test:cdn
pnpm --filter @yochacha/e2e test:e2e access.spec members.spec downloads.spec backup.spec reset.spec
```
