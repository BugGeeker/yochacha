# 柚匣模型精修 · 第 01 至 12 轮

后续的角色版本、面数与检查范围见[第 13 至 21 轮](portrait.md)。

本次只调整角色资产、绑定、动作、建模脚本与验证。保留 yuzu-1 的关节和表情名称。由于肘腕位置及衣摆权重变化，旧存档里手调过的姿势可能需要微调。美术参考见[概念图](../blender/assets/concept.png)。

## 同机位对照

上排是上一版，下排是本次精修。图像来自 Blender Cycles 实际渲染，使用相同的正交相机、明暗和背景。以下面数为 GLB 三角面，不计动态描边副本。

![正面与侧脸](figures/refine/final.webp)

![卷边袖口、斜侧口腔和半闭眼](figures/refine/detail-final.webp)

|部位|上一版|精修版|
|---|---:|---:|
|整个角色|49,852|148,540|
|头面主网格 Porcelain|5,756|19,268|
|后发与侧面外层 Mantle|9,848|27,280|
|单侧鬓发 SideLock|616|2,988|
|单侧袖管 Bell|952|2,940|
|单侧手掌 Mochi|1,046|3,560|
|单只靴子 Gaiter|1,188|4,596|
|外套主体 Bookbinder|3,648|12,464|

## 逐轮修改

[文档样图](figures/refine)保留各轮选图，完整试渲仅在本机的 `previews/refine` 中，00 为起始版本，01 至 12 为各轮实渲。

|轮次|实渲与观察|
|---|---|
|01|[口腔](figures/refine/01/mouth.webp)与[侧脸](figures/refine/01/profile.webp)增加真实开口、口腔内壁与前伸的鼻口。原有虹膜下缘受新面型干扰。|
|02–03|[半闭眼](figures/refine/02/half.webp)暴露眼线问题。[修正后](figures/refine/03/half.webp)由眼睑遮挡保持高度的虹膜，眼部投影独立于口鼻。|
|04|[侧后方](figures/refine/04/locks.webp)重排后脑扇形发束、脸侧多层鬓发、额前分缝和反翘。查看[最终发型对比](figures/refine/hair-final.webp)。|
|05|[仰视袖口](figures/refine/05/sleeve.webp)从外侧沿卷边连续折回袖内，分离腕部。重塑拇指、掌沟和带底纹的鞋楦。|
|06–07|[坐姿](figures/refine/06/sit.webp)和[鞠躬](figures/refine/07/bow.webp)用于检查裙摆衬里、侧褶和腿部权重。调整放松手臂与衣身的距离。|
|08|[日轮发夹和领扣](figures/refine/detail08.webp)改成有包镶边的珐琅。调整跃起手臂和低头侧发，联动描边形态。逐帧检查发现袖口在动作过渡中擦入衣身。|
|09|[下颌修正](figures/refine/mouth_fix.webp)修掉大笑时翻折的四个四边面，增加下巴环线。用过渡关键帧让手臂绕开外套，复查[三处中间帧](figures/refine/motion09.webp)。|
|10|[掌垫、背匣与尾尖](figures/refine/visual10.webp)让掌垫沿爪面弯曲，调整搭扣、照片包边与尾巴分色。|
|11–12|[表情对比](figures/refine/affect.webp)加强难过和生气的眼睑方向。[闭眼对比](figures/refine/close-fix.webp)修正叠加眨眼时眼角的折点。|

## 交付检查

- [口型与下颌](figures/refine/mouth-final.webp)、[手脚](figures/refine/feet.webp)、[鞠躬、坐姿和迈步](figures/refine/cloth.webp)均使用 00 和 12 的实渲。另见[全部姿势](figures/rig2.webp)、[表情近景](figures/faces2.webp)和[网页成片](figures/gallery.webp)。
- [21 组表情和口型](figures/refine/12/muzzle.json)逐一检查口鼻正视投影，受检四边面未出现翻折。舌头和内壁是独立曲面，保留二次元简化口型，未制作完整牙列。
- 对 [16 个姿势](figures/refine/12/contacts.json)和 [14 段动画的 654 个整数帧](figures/refine/12/clips.json)，逐侧检查了外套与腿、掌、前臂袖管，领口与鬓发，袖管与掌，以及手掌与主体发束。外套和袖管的测试排除肩部缝合区域。静态记录 0 表示没有检出相交，动态记录只列非零项。
- 检查只覆盖上述网格组合和采样帧。未做任意手调姿势的实时碰撞求解。发束使用曲面和顶点渐变，部分发梢、碎发与手绘参考仍有差异。重建方式见[建模手册](character-development.md)。
