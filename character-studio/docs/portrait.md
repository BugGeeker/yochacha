# 柚匣近景精雕 · 第 13 至 21 轮

[概念板](../blender/assets/concept.png) · [Blender 工程](../blender/output/character.blend) · [GLB](../public/models/character.glb) · [网页实际样片](figures/gallery.webp)

以下两张对照图从上到下依次为概念图局部、上版和新版。前后两版使用相同机位与画幅。概念图内的眼睛细节卡和表情小稿是独立绘制的参考，角度和比例与三维相机略有不同。渲染图只裁切、缩放和拼排。

![三视图](figures/refine/portrait.webp)

![眼睑、大笑和嘴角](figures/refine/fine.webp)

## 每轮实渲

|轮次|与概念图的对照|发现和处理|
|---|---|---|
|13|[侧面轮廓](figures/refine/sweep.webp)|侧发原先正对侧视相机。将发尾向后弯折，打开眼尾和颊侧，旋转耳廓。发现歪头时鬓发擦入领口。|
|14|[分缝和发色](figures/refine/paint14.webp)|重排贴脸发束并让末端避开领口。用奶油色、桃色和偏紫的阴影分层。在发束表面布置长短不同的亮笔触与暗笔触。|
|15|[眼睛和侧脸](figures/refine/colour15.webp)|细化虹膜分色、瞳孔、星芒、上睑弧度和外眼角，改动鼻梁与下颌。大笑时出现残留的金色虹膜。|
|16|[口型初修](figures/refine/expression16.webp)|调整下唇和舌面，收细微笑线。检查发现大笑下巴翻折，虹膜在半闭眼时退到眼白后方。|
|17|[半闭眼与大笑](figures/refine/expression17.webp)|重新匹配眼白、虹膜与下睑的前后距离，让嘴角变形在下巴收窄前结束。复查[嘴角折线](figures/refine/close17.webp)。|
|18|[斜侧与正侧](figures/refine/face18.webp)|抬高鼻梁过渡，将远侧内眼角收进眼窝。惊讶口型极近景仍有描边细线。|
|19|[细发束与高光](figures/refine/paint19.webp)|增加外翘发束下方的尖梢、耳前碎发和沿弧线分布的反光，局部减薄口周描边。|
|20|[三视检查](figures/refine/study20.webp)|缩小描边减薄范围并转动太阳发卡。斜侧口鼻线更连续，但内眼角出现小缺口。|
|21|[定稿对照](figures/refine/match21.webp)|修正内眼角、鬓发细梢和头顶卷发，复核[闭眼、惊讶与侧转](figures/refine/lids.webp)，另用导出后的 GLB 独立渲染。|

## 模型与实测

- 角色从 148,540 增至 158,196 个三角面，保留 27 根变形骨、19 个形态通道和 14 段动画。发丝细节由有截面变化的三维发束、顶点渐变和贴合曲面的细窄色带组成。两侧鬓发色带随对应的 Lock 骨骼转动。颜色和高光由脚本生成，没有手绘逐帧贴图。
- [21 组口型和表情](figures/refine/21/muzzle.json)的口鼻四边面正视投影未检出翻折。[16 个姿势](figures/refine/21/contacts.json)和 [14 段动作的 654 帧](figures/refine/21/clips.json)沿用[上一轮列出的部件组合](refinement.md)，未检出相交。这个检测不覆盖任意自定义姿势或所有可能的混合表情。
- [概念图、Blender 与网页](figures/refine/compare-views.webp)和[上下两排的 Blender、GLB 近景](figures/refine/webtest21.webp)可检查运行时差异。网页的下颌阴影略深。手绘概念图会随视角改变刘海长度、侧面眼睛大小与耳朵宽度。模型保留统一的体积，因此正侧面眼睛更窄，后脑和侧后发束的阴影也更明显。
- 工程重新打开后复查打包贴图、31 根骨骼、4 个 IK 控制骨以及头部和外套描边的形态联动。实际 GLB 已通过骨骼与表情测试、浏览器动作和图片导出检查。

## 复现

在 character-studio 下执行。第一条只渲染独立检查场景，第二条将本次渲染与概念图拼排。第三条使用本机 Chrome 和已运行的 5198 开发服务，渲染 public/models 中的 GLB，更新 previews/refine/glb。模型生成流程见[建模手册](character-development.md)。

```sh
bash blender/build.sh --review local check face profile nape eye grin half blink wide temple round smirk clips
node tests/portrait-proof.cjs local-proof 400 local face profile nape
node tests/portrait-glb.mjs
```
