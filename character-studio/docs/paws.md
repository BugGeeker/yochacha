# 柚匣手部简化 · 第 30 至 34 轮

上排为第 29 轮，下排为第 34 轮。依次为自然站立时的手背、挥手、掌心。掌心镜头转到指尖朝上，便于和设定稿核对。

![手部对比](figures/refine/hand-final.webp)

### 造型与绑定

手腕、掌背、指尖和掌心共用一张闭合网格。拇指收进掌缘，指尖顺着掌心弯曲，手背只留两道渐细的短线。掌面的四个小垫和一枚主垫沿掌面法线嵌入，保留浅粉色和主垫底部的小凹口。沿用 Hand.L、Hand.R 和现有 IK。手指随手掌整体转动，不能单独屈伸。

每侧从 3,892 个三角面降至 2,598 个，其中掌腕 1,882 个，肉垫 716 个。全身为 157,268 个三角面。可查看[全身与收手动作](figures/refine/pose-hand-final.webp)以及[Blender 和 GLB 对比](figures/refine/hands-web.webp)。

|轮次|观察与改动|
|---|---|
|30|[重画手背轮廓](figures/refine/lobes30.webp)，去掉独立凸起。腕部连接有接缝。|
|31|[掌腕合并](figures/refine/shape31.webp)，四个姿势出现袖内相交。|
|32|[缩短袖内的腕段](figures/refine/refhands32.webp)，调整前臂权重，复查[举手和收手](figures/refine/movement32.webp)。|
|33|[细化爪印](figures/refine/refhands33.webp)。手背沟槽和爪垫反光偏重。|
|34|[简化版与概念图](figures/refine/refhands34.webp)。减小手掌，去掉分指凹槽与爪垫亮斑，复查[挥手、指尖和收手](figures/refine/shapes34.webp)。|

### 预设对齐

[修正前](figures/refine/wrist-before.webp)的网页预设中，挥手偏低，收手时挡住胸针。导出 character.json 时把 Blender 的旋转换算成网页读取的欧拉角次序，模型与编辑器骨骼接口不变。16 个内置姿势左右手腕的 GLB 世界坐标与 [Blender 参考坐标](../tests/fixtures/wrists.json)差异均小于 0.0001 个场景单位。旧场景存储的自定义旋转不会被自动改写。

### 检查

- [网格检查](figures/refine/34/paws.json)覆盖双手和爪垫的非流形边、零面积面和自相交。五枚爪垫根部分别与掌面接合。
- [16 个姿势](figures/refine/34/contacts.json)和 [14 段动作共 654 帧](figures/refine/34/clips.json)中，指定的袖口、衣身及发束组合未检出相交。未穷举所有手调关节组合。
- 在 character-studio 下执行以下两条命令可检查本机模型。第三条命令使用已启动的本地开发服务和 Chrome 实测 GLB。

```sh
bash blender/build.sh --review local check backhand cuffside print wavehand pairhands clips
node tests/portrait-proof.cjs local-hands 340 local backhand cuffside print
node tests/portrait-glb.mjs
```
