# 柚匣口腔和脸型精雕 · 第 22 至 29 轮

[概念图、旧版和本版](figures/refine/concept-final.webp)从上到下分别为原图局部、第 21 轮和第 29 轮。以下两张图都用同一组 Blender 相机，上排是第 21 轮，下排是第 29 轮。

![大笑正面、斜面和惊讶](figures/refine/oral-final.webp)

![正脸、斜脸和侧脸](figures/refine/shape-final.webp)

## 结构选择

- [隐藏头发](figures/refine/jaw-final.webp)检查脸颊、下颌和颈部的关系。脸颊最宽处上移，沿着嘴角外侧向圆下巴过渡。调整了鼻尖、眼窝内侧与鼻梁曲面，颈部用暖色渐变承接下巴投影。
- 嘴唇的内外侧分别着色。面部开口与口腔内衬使用同一套边缘采样，沿上腭、后壁、下方口底回到下唇。在嘴角处加密采样，减少转向时的白缝。
- 舌头由 16 圈截面组成，每圈 44 个点。舌尖有厚度，舌根埋入口底。舌面高光、浅沟和侧缘阴影用顶点色表现。嘴角向两边提起时，舌头保持自己的弧度。圆口型收舌，张口时下颌向后下方移动。沿用原有四个口型通道。
- 试做了上牙，侧面明显抢过了小狐狸的双弧唇线。最终按概念图保留无外露牙齿的画法。口腔采用简化的动画造型，舌根与口底相接，没有独立牙列或舌骨。

## 实渲过程

|轮次|同机位复查|处理和观察|
|---|---|---|
|22|[脸型](figures/refine/shape22.webp) · [概念图](figures/refine/shape22ref.webp)|收窄下颌，发现鼻尖被遮住一部分。|
|23|[下巴](figures/refine/shape23.webp) · [概念图](figures/refine/shape23ref.webp)|重置鼻尖，试做张口联动，发现下颌折面。|
|24|[口腔](figures/refine/mouth24.webp) · [概念图](figures/refine/ref24.webp)|将下颌变形延伸到整圈。加入内衬和舌体，测试上牙。笑时舌面偏平。|
|25|[口腔](figures/refine/mouth25.webp) · [概念图](figures/refine/ref25.webp)|去掉牙带，让舌面独立起弧。闭嘴时舌尖过于靠前。|
|26|[口腔](figures/refine/mouth26.webp) · [概念图](figures/refine/ref26.webp)|收回舌尖，缩短下巴，软化鼻下明暗。大笑时仍有两处下颌翻折。|
|27|[口腔](figures/refine/mouth27.webp) · [概念图](figures/refine/ref27.webp)|调整下颌过渡，重新分配嘴角顶点。侧面舌缘仍有折线。|
|28|[口腔](figures/refine/mouth28.webp) · [概念图](figures/refine/ref28.webp)|加密舌面，修改圆口型。大笑与张嘴时舌尖接触下唇。|
|29|[口腔](figures/refine/mouth29.webp) · [不同仰俯角](figures/refine/smile-angles.webp)|收回舌尖，修正嘴角、内眼角与鼻梁过渡。复查[表情](figures/refine/expression-check.webp)和[导出后的模型](figures/refine/checkglb.webp)。|

## 实测结果

工程回读、构建、GLB 测试、Chrome 拖动和拍照测试通过。WebKit 也载入了模型。导出后共 159,856 个三角面。网页默认灯光下的下颌阴影比 Blender 深一些。[对照图](figures/refine/checkglb.webp)上排为 Blender，下排为 Chrome。

以下 21 个预设中没有检出口鼻网格翻折或舌体穿过脸、上下唇。衣物和侧发等指定部件在列出的姿势和动画帧中未检出相交。

## 检查范围

- Blender 检查 21 个预设的[口鼻四边面正面投影](figures/refine/29/muzzle.json)和[舌头与脸、上下唇的三角面相交](figures/refine/29/tongue.json)。舌根与口底的连接区不在相交检测范围内。
- [16 个姿势](figures/refine/29/contacts.json)与 [14 段动作的 654 帧](figures/refine/29/clips.json)按[既有清单](refinement.md)复核衣物、侧发和手脚。尚未穷举所有手调混合表情与姿势。
- 导出测试读取实际 GLB，检查四个口型名称在五个部件上都存在，并检查张嘴时头部最低点随之下降。

从 character-studio 目录复现，最后一条命令需要已运行的本地开发服务和 Chrome。

```sh
bash blender/build.sh --review local check face profile grin laugh mouth round jaw jaw3 jawOpen cheek high low clips
node tests/portrait-proof.cjs local-reference 360 local face profile grin
node tests/portrait-glb.mjs
```
