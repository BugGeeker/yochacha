# 原分辨率 AV1 入库对照测试

在同一台机器上使用相同的 Rust 工具链和依赖，分别构建待比较版本的 release 可执行文件。使用同一套 FFmpeg、FFprobe 和网页构建产物。需要 Node.js 22.12 以上、带有 libsvtav1 的 FFmpeg，以及支持 `ps -axo ppid=,rss=` 的系统。

在仓库根目录执行以下命令，将三个路径换成本机路径。

```sh
pnpm --filter @yochacha/web build
YO_BENCH_TRACE=1 node tests/e2e/performance/video-av1.mjs /path/to/input.mp4 /path/to/before /path/to/after
```

选择一段偶数宽高、恒定帧率、单视频轨、可选一条单声道或双声道音轨的普通 SDR H.264 MP4。脚本将原件复制到隔离的临时目录。每轮新建仅监听回环地址的加密库，使用高性能模式，模拟 fnOS 导入，输出原分辨率 AV1，使用默认画质。预留足够的磁盘空间供输入副本、库内原件和转码产物使用。正常退出时会清理临时目录。

- 每行结果对应一个可执行文件，顺序与命令行一致。`ms` 从扫描完成后提交导入起算，到已验证的主文件入库为止，包含复制和源文件校验。模拟导入不包含实际 NAS 的网络和授权网关延迟。
- `stages` 记录首次观测到各阶段的时间，单位为毫秒。每约 250 毫秒采样一次，较短阶段可能被跳过。用 `verifying` 减去 `encoding` 可估算编码耗时，其中包含读取、写入及可能同时进行的解码校验。用 `ms` 减去 `verifying` 估算剩余验证和收尾耗时。
- `peakChildMiB` 为服务直接子进程的常驻内存合计峰值，约每秒采样一次，可能低于瞬时峰值。`reservedMiB` 为服务预留额度峰值。`YO_BENCH_TRACE=1` 会将采样记录写入标准错误。
- 计时结束后通过播放接口读取完整主文件，流式核对 SHA-256、AV1 编码、画面尺寸和音轨。源文件记录帧数时，另核对输出 MP4 的视频包数。出现回退、丢失音轨或不同版本的主文件字节不一致时，测试失败。摘要只用于本机比对。

长视频宜单独运行，避免其他构建和负载影响。重复或颠倒版本顺序时，留意处理器温度、容器限额和系统可用内存。SVT-AV1 3.0 起 `lp` 表示并行级别，旧版以逻辑处理器数解释同一参数，实际资源占用可能不同。详见 [SVT-AV1 线程管理参数](https://gitlab.com/AOMediaCodec/SVT-AV1/-/blob/master/Docs/Parameters.md#1-thread-management-parameters)。
