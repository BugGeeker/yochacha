# 原尺寸 JPEG 转 WebP 对照测试

在同一台机器上以相同的 Rust 工具链分别构建两个版本的 release 二进制文件。需要 Node.js 22.12 以上、FFmpeg、FFprobe、ps 和当前版本的网页构建产物。在仓库根目录执行以下命令，将三个路径换成本机路径。

```sh
pnpm --filter @yochacha/web build
YO_BENCH_DIRECT_ONLY=1 YO_BENCH_ENCRYPTED_ONLY=1 YO_BENCH_TRACE=1 node tests/e2e/performance/webp-batch.mjs /path/to/jpeg-folder /path/to/before /path/to/after
YO_BENCH_ALL_LARGE=1 YO_BENCH_ENCRYPTED_ONLY=1 node tests/e2e/performance/webp-batch.mjs /path/to/test.jpg /path/to/before /path/to/after
YO_BENCH_SIZE=6 node tests/e2e/performance/webp-batch.mjs /path/to/test.jpg /path/to/before /path/to/after
node tests/e2e/performance/webp-batch.mjs /path/to/test.jpg /path/to/before /path/to/after
```

- 第一条测试命令使用指定目录顶层的所有 JPG 和 JPEG 普通文件，按文件名排序后复制到临时目录，跳过子目录和符号链接。选择可正常转为 WebP 的素材。目录模式按实际文件数执行，不使用 `YO_BENCH_SIZE` 或 `YO_BENCH_ALL_LARGE`。
- `YO_BENCH_DIRECT_ONLY=1` 只测 fnOS 路径，`YO_BENCH_ENCRYPTED_ONLY=1` 只测加密库。`YO_BENCH_TRACE=1` 将每秒采集的系统资源与阶段计数写入标准错误，CPU 和内存占用值约每 3 秒更新。
- 也可以指定单张基线 JPEG。第二条测试命令在加密库连续处理 36 个大图副本，第三条只处理 6 张大图。最后一条默认测试前六项使用大图副本，随后再加入 30 张带有不同噪声的 1280×960 和 2048×1536 图片，跨越 fnOS 纯图片批次的 32 项提交边界。可重复测试或交换版本顺序，控制缓存和后台负载的影响。
- 每组使用全新的本机临时库、高性能模式、原尺寸和默认画质。普通队列从上传完成后提交批次开始计时。fnOS 从扫描完成后开始导入计时，读取本机临时目录中的文件。两者均在全部主文件入库后停止计时。此测试无法衡量实际 NAS 磁盘、网络或授权网关的延迟。
- 只有全部作品可见、主图为已验证的 WebP 且无回退才通过。计时结束后按作品集顺序逐项对比图片尺寸、解密后主文件的 SHA-256、缩略图和阅读副本的完整性摘要。每组仅输出聚合数据，请勿提交输入图片或私有样本的摘要。
- `scanMs` 单列 fnOS 扫描时间，`ms` 是提交到全部入库的耗时，`perMinute` 为整组实际吞吐量。`encoding` 是采样时同时编码的峰值，`averageEncoding` 是将整批起止时的编码数视为零，按相邻采样值和时间间隔估算的平均编码数，包含整批任务的读取、校验和收尾时间。`peakMiB` 是约每 150 毫秒采样一次的主进程常驻内存峰值估计。`galleryP95` 是同一时间访问图库列表 API 的第 95 百分位延迟（毫秒）。支持监控的版本另记录采样期间最高编码数、最高资源等待数和主进程 CPU 占比。这些峰值可以发生在不同时间。
- 在目标 NAS 上请另行记录可用内存、容器配额、交换空间及其他服务负载。临时库仅监听回环地址，正常退出会自动清理。测试期间需要足够的临时磁盘空间。
