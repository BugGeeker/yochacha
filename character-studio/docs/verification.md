# 验收记录

2026-12-16，在 macOS 27.2.1、Apple M5、Blender 4.5.9 LTS、Node 22.22.3 上运行。已在独立空目录用锁文件完成 npm ci。

## 美术检查

|阶段|证据|观察与修改|
|---|---|---|
|第一版|[正视](figures/draft0.webp) · [斜侧](figures/draft1.webp) · [侧面](figures/draft2.webp) · [背面](figures/draft3.webp)|发束和蓬尾的轮廓有转折，耳朵内衬占比太高。平滑截面半径，重排尾尖和耳窝，扩大照片露出面积|
|第二版|[正视](figures/pass20.webp) · [侧面](figures/pass22.webp) · [背面](figures/pass23.webp)|头发在亮底上丢失边界，侧脸眼片过厚，后发层次不清。加独立轮廓壳、降低眼片隆起、错开后发|
|第三版|[正视](figures/pass30.webp) · [首轮绑定](figures/rig1.webp) · [首轮表情](figures/faces1.webp)|挥手被头发遮住，闭眼时睫毛太细，坐姿露膝。重排肩肘角度，补闭眼睫毛和 Seated 修正形态|
|定稿|[正面](figures/front.webp) · [左](figures/left.webp) · [右](figures/right.webp) · [背](figures/back.webp) · [45°](figures/quarter.webp) · [拓扑](figures/wire.webp)|增加前胸双线、爪垫和脸部局部染色，去掉耳边悬空条。复查[姿态](figures/rig2.webp)及[近景表情](figures/faces2.webp)|

[角色精修记录](refinement.md) 包含同机位前后对照、口型检查和逐帧相交统计。发束、眼睑和口型的修改及复测见[面部精雕记录](portrait.md)。后续的脸型、下颌联动与舌体复查见[口腔精雕记录](mouth.md)。最新手部模型和碰撞检查见[手部简化记录](paws.md)。

## 自动化与实拍

- 重建和回读通过。源文件包含 31 根骨骼、14 个动作和打包的 dye.png。在内存中分别启用四条 IK，移动控制骨 0.13，手腕及脚踝实际位移约 0.130、0.130。GLB 内有 27 根变形骨、157,268 个三角面、19 个不同名称的形态通道（含裙摆修形）、14 种分区材质及 14 段动画。
- npm run build 完成 TypeScript 严格检查和生产构建。Vite 提示包含 Three.js 的主包超过默认 500 kB 警告值。npm test 三组用例通过，涉及镜像、四元数约束、序列化、眨眼组合、实际 GLB 骨架与 IK、动画采样、状态优先级和休息唤醒。
- npm run test:browser 通过。Chrome 实际点击头部、[拖动 FK 旋转环](figures/fk.webp)、[拖腕和脚踝](figures/drag.webp)，验证相机隔离、撤销重做、旋转相机、刷新恢复、场景导入，以及姿势、表情、灯光、背景、镜头和动画切换。[Chrome 界面](figures/studio.webp)与 [Playwright WebKit 界面](figures/webkit.webp)均可见完整模型。未在 Safari 应用内直接测试。
- [六张离屏实拍](figures/gallery.webp)包含一张 4096×4096 透明 PNG 和五张 2048×2048 PNG。开启辅助线与控制点后拍摄，透明图角点 Alpha 为 0，角色中心为 255，目检无控制器。[1920×1080 JPEG](figures/wide.jpg)使用 2× 超采样。批量 ZIP（本地生成的 `previews/batch.zip`）经解压断言包含两张图片。

## 已知边界

- 相比概念稿，头发仍以成束曲面概括，缺少部分手绘碎发和光泽变化。口腔有内壁和舌面，未建完整牙列。极近侧视可能看见眼睑和角膜之间的间距。爪子采用连指结构，不能单独摆每根手指。
- 预设已逐一渲染。任意手调姿势没有布料、毛发和尾巴的碰撞求解，极端角度下袖子、披领、侧发和尾巴仍可能相交。IK 无独立肘膝极向控制，超出可达范围时取受限近似解。脚底软影是可调椭圆衰减，不会逐物体投影。
- 流程使用普通 glTF 蒙皮并在网页重建着色，未提供 VRM。Blender 与网页的法线光照、暗部和轮廓略有区别，以网页拍照成片为准。
- 输出受设备纹理和渲染缓冲上限约束，含超采样的单次渲染另限 32 Mi 像素。4096 方图请选择 1×，仍有硬件支持的多重采样。ZIP 对输入照片累计设置 480 MB 内存保护。背景限 PNG、JPEG 和 WebP。
