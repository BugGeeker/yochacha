# 私匣摄影棚 · 柚匣

把私匣的折页、封面和橙色太阳做成一只可以摆拍的拾光狐。独立 Vite 应用，操作在本机浏览器内完成。无需启动图库、数据库或 Docker。

[概念图、上版和本版](docs/figures/refine/concept-final.webp) · [口腔特写](docs/figures/refine/oral-final.webp) · [脸型对比](docs/figures/refine/shape-final.webp) · [口腔修订](docs/mouth.md) · [手部简化对比](docs/figures/refine/hand-final.webp) · [手部实渲和检查](docs/paws.md)

![摄影棚](docs/figures/studio.webp)

[云端相册登录动画](login-demo/README.md)使用同一角色离线渲染。正式登录页只引用成片和封面。

## 启动

在仓库根目录执行以下命令。使用 Node 22.22.3 和 npm 10 测试。

```sh
cd character-studio
npm ci
npm run dev
```

打开 [本机摄影棚](http://127.0.0.1:5198/)。已有 GLB 可直接拍摄，只有重建角色需要 Blender。建议使用带硬件加速的 Chrome。首次安装依赖后，模型、着色器和缩略图均从本地载入。

## 拍第一张照片

1. 左侧选「姿势 → 挥手招呼」，再选「表情 → 左眨眼」。右边可以调强度，使用下方单独的眉、眼、嘴滑块进一步组合。
2. 在画面空白处拖动旋转，滚轮或触控板缩放，右键或按住 Shift 拖动平移。底部切正面、侧面等视角。画面上方可以选比例，也可以隐藏左右栏。竖图或跳跃时按「适配画幅」后微调。
3. 点击部位显示关节，拖旋转环做 FK。打开「骨骼」后，拖黄色的腕部、脚踝控制点做 IK。彩色轴拖深度，切换本地与世界改变操作轴方向。数字框始终表示相对绑定姿势的角度。点紫色控制点切回其它关节。Esc 隐藏辅助工具。
4. 调整灯光、背景和描边。需要单独的贴纸时，关闭「背景 → 地面阴影」。选择右上「导出」，设为「透明 PNG」和 4096×4096，点「拍照」。透明格式会移除背景，保留启用的柔影。顶部「拍照」直接使用上次设定。
5. 「导出 → 批量拍照」勾选内置姿势、表情和镜头，按笛卡尔积导出 ZIP。以当前材质、光和背景拍摄。预览动画在批量拍照时停止。
6. 顶栏保存或打开场景 JSON，⌘Z 和 ⇧⌘Z 撤销或重做。姿势面板另有独立导入导出。「收藏」可存入姿态、表情、灯光和镜头，保存在当前浏览器的当前站点。大尺寸本地背景可能超过自动保存额度，出现提示时请另存 JSON。

「动画」提供可循环的动作预览，默认关闭，停止后回到编辑姿势。场景保存静态参数，不记录播放进度或辅助工具。编辑时可选自动眨眼和跟随指针。

## 文件与命令

|入口|内容|
|---|---|
|[Blender 工程](blender/output/character.blend) · [脚本](blender/scripts)|原始分层、形态键、FK 与 IK、动作和渲染节点|
|[运行模型](public/models/character.glb) · [配置](public/models/character.json)|骨骼、限制、预设、材质映射|
|[概念板](blender/assets/concept.png) · [分色图](blender/assets/dye.png)|制作参考和二次上色|
|[实拍目录](docs/photos) · [透明挥手](docs/photos/greeting-4k.png)|六张网页离屏样片|
|[设计依据](docs/character-design.md) · [重建和换模](docs/character-development.md) · [接口](docs/character-api.md)|美术与代码说明|
|[验证报告](docs/verification.md) · [进展](PROGRESS.md)|检查证据及限制|

```sh
npm run model:build
npm run model:proof
npm run build
npm test
npm run test:browser
```

`docs/photos` 保留六张原始 PNG 样片，`docs/figures` 保存报告插图和检查数据。临时渲染及测试输出写入 `previews/`，不纳入版本控制。

模型命令会重写输出目录中的同名模型与预览，手工修改请先另存。浏览器测试需要 5198 端口的开发服务和本机 Chrome，会重新拍摄样片。生产静态目录是 dist，按站点根目录提供。原图库的 pnpm 工作区与生产部署无需修改。
