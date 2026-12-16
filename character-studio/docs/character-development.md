# 建模与换模手册

## 本地重建

在 character-studio 下运行 npm run model:build。构建入口 blender/build.sh 默认读取 /Applications/Blender.app/Contents/MacOS/Blender，找不到时尝试 .tools/Blender.app/Contents/MacOS/Blender。本机该目录已安装并校验 Blender 4.5.9 LTS arm64，未写入全局应用目录。.tools 不随 Git 分发。换机器时可以安装同版本并直接指定可执行文件。

```sh
BLENDER="/Applications/Blender.app/Contents/MacOS/Blender" npm run model:build
npm run model:proof
```

第二条会重建资产，并输出全部姿势及表情近景和两张检查表。Blender 内置 Python、NumPy 与 glTF 导出器即可构建，检查表合成用 npm 包 pngjs。构建从空场景开始，禁止把唯一手工版本保存在输出路径。要保留手调成品，请将项目另存并单独导出。

## 脚本关系

- geometry.py 记录顶点、截面、四边面、颜色、蒙皮和形态函数。坐标以概念图中线为横向原点，第二轴向后，第三轴向下，靴底在 720，每 200 单位对应 Blender 一个单位。build 时转为 Z 向上，GLB 再转为 Y 向上。
- portrait.py 负责头部截面、眼窝、口鼻和下颌。嘴角两侧共用顶点，上下唇之间留出开口。Palate、Tongue、UpperLip、LowerLip 和 Porcelain 共用 Open、Grin、Round、Pout 四个形态名。手调口型时需给这五个物体设相同的键值。每个描边副本的形态键由对应原件驱动。
- eyes.py 根据角膜曲率生成眼白、虹膜、眼睑和睫毛。眨眼保持虹膜高度，眼睑沿曲面收拢。Frown 和 Worry 让内外眼角的上眼线分别下压，face.py 处理鼻子、腮红和眉毛。
- head.py 装配双耳和发卡，hair.py 定义发束截面、渐变、高光与侧发绑定。body.py 装配翻领、袜子、尾巴和背匣，coat.py 定义外套、包边、内衬和坐姿修形，paws.py 控制袖管、腕部、爪垫、鞋面和鞋底。
- atlas.py 将截面色样分别展开到 Pattern，生成并打包 [dye.png](../blender/assets/dye.png)。主材质用线性点颜色 Dye。要改为手绘，在节点中用已备好的图像节点输出替换 Dye 到 Multiply 的连线。手绘导出需用自定义导出材质或把颜色写回 Dye。当前自动导出会保留 COLOR_0，不附加重复的图集采样。小封口共用边缘色，做大型手绘纹样时需要重新展开这些面。
- materials.py 的 Blender 版在 Cycles 下用法线、色阶与自发光控制明暗。Outline 前缀网格仅用于渲染，隐藏在视口。默认从前方相机进入并显示顶点色。按 Shift + Alt + Z 切换叠加层，或用视口顶部的叠加层菜单显示骨骼。F12 查看完整材质。
- rigging.py 创建 Yuzu 骨架。姿态模式下可旋转白色变形骨。要使用 IK，选 LowerArm 或 LowerLeg 对应侧，在骨骼约束将 IK 影响从 0 改到 1，移动同侧 IK_Hand 或 IK_Foot 控制骨。默认关闭约束，便于 FK 编辑和导出动作。坐姿在 Bookbinder 物体的 Seated 键调到 1。网页按两侧抬腿角度自动计算。
- presets.py 定义相对绑定姿势的角度及可混合表情。animations.py 用这些关键姿态生成 14 个可在 Action Editor 里选择的动作。export.py 烘焙动作并检查皮肤、颜色与形态，忽略非变形控制骨及描边副本。导出器在遇到 IK 时报告烘焙警告是预期行为。

## 同机位复查模型

在 character-studio 运行以下命令。第一条在 previews/refine/local 下渲染指定的 720 像素机位，第二条生成静态和动画检查记录。命令只使用临时场景，不覆盖正式模型。可将 local 改成不同的轮次名。省略机位会渲染 review.py 里的全部机位。

```sh
bash blender/build.sh --review local front face profile half laugh mouth chin sleeve palm boot sole sit bow
bash blender/build.sh --review local check clips
```

check 在预设姿势下检查指定部件的网格相交，另按每个表情检查口鼻区域的四边面是否在正视投影中折回。clips 对 14 个动作逐帧计算相交，附带 3 张容易擦碰的过渡帧。范围及解读见[精修记录](refinement.md)。两个网格互相包含且表面没有交线时，三角面相交检测不会报告。最终效果仍需看正面、侧面和仰视实渲。

## 运行时与模型替换

摄影棚由 React、Three.js、React Three Fiber、Zustand 和 Vite 实现。Stage 管摄像机、拾取、世界空间 CCD、场景和按需重绘。Character 管绑定姿势转换与变形，toon.ts 在顶点阶段先应用 Morph 再蒙皮，使用同样的变形结果生成轮廓。针对每个材质名读取着色强度和描边开关。photo.ts 处理离屏渲染，控制点与网格在单独的辅助组，结束后还原。编辑器与图库业务完全隔离。

1. 保留旧的 public/models 目录。把替代模型绑定到相同姿态和层级，使用 Y 向上、面向 +Z、双脚位于原点附近、高约 3.5 的尺度。更换比例时调整 store.ts 的镜头参数。
2. 替换 character.glb 与 character.json，更新 version。全部编辑骨骼必须属于 skin。读取名称时使用 Three.js 的 sanitizeNodeName。IK 依赖 Hand.L/R 与 Foot.L/R 向上的两级父骨，头部、Root、UpperLeg.L/R 参与视线、平移和坐姿修正。不同骨架需先重定向或调整映射和预设。
3. 同名表情形态可直接复用。新增形态在 faces 与 panels.tsx 注册。为了保留完整的动作面板，请烘焙同名片段并更新 public/poses 的相应缩略图。动画与姿势以新模型局部静置矩阵为基准。
4. 新模型可使用顶点色或基础颜色纹理，二者同时存在会相乘。使用单材质蒙皮子网格，按名称在 materials 映射里标识 outline 与 shade。特殊透明发片和自定义 PBR 节点需在 toon.ts 适配。支持兼容模型替换，没有对任意 GLB 自动绑骨或迁移动作的功能。
5. 执行 npm test 与 npm run test:browser。不要用原来的 model:build 覆盖替代模型。若需将新模型纳入自动构建，在 build_character.py 注册导入和重定向步骤。
