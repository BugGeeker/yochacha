# 角色接口

静态摄影棚使用 src/Character.ts。要在其它 Three.js 场景中播放带状态的角色，独立加载 src/CharacterController.ts。此接口未改动原 Vue 产品。

```ts
import { CharacterController } from "./src/CharacterController"

const character = await CharacterController.load("/models")
scene.add(character.object)
character.playAnimation("Wave")
character.setExpression("Happy", 0.8)
character.lookAt(0.4, 2.7, 4)
character.blink()
character.setMouthOpen(0.5)
character.setMouthOpen(undefined)
character.setState("Thinking")

// 放在宿主的渲染循环里，deltaSeconds 的单位为秒
character.update(deltaSeconds)
// 卸载时调用
character.dispose()
```

|接口|行为|
|---|---|
|setState(name, force?)|支持 idle、listening、thinking、speaking、happy、sleeping、loading、success、error。关键动作期间拒绝较低优先级的切换并返回 false，force 可强制切换|
|playAnimation(name)|按 glTF 片段名切换，在动作之间交叉淡化|
|setExpression(name, amount)|在 update 时平滑趋近目标值。支持 Neutral 等 16 个表情，另有 A、I、U、E、O。Blink_L/R 是 WinkLeft/Right 的别名|
|lookAt(x,y,z)|传入世界空间目标，使用独立虹膜形态控制视线|
|blink()、setMouthOpen(value)|主动闭眼或传入口型权重。可将外部音量包络映射到 0 到 1，传 undefined 解除手动控制。未接入麦克风或语音识别|
|click()、interact()|由宿主点击命中或交互时调用。点击播放挥手，交互唤醒。独立控制器在 idle 下静置 90 秒后休息|
|reset()、dispose()|回到待机或释放材质、纹理、几何、骨架与播放资源|

## 数据结构

场景由 src/store.ts 的 Doc 定义。pose.rot 按骨名记录相对绑定姿势的四元数 [x,y,z,w]。编辑器显示 ZYX 顺序的角度，不用角度累积旋转。pose.targets 为三维 IK 目标，lift 是角色竖直偏移。求解后同时保存实际关节四元数，恢复时直接使用该解。face 是形态权重字典，strength 是总强度。cam、light、bg、mat、out 分别保存镜头、光照、背景、材质和输出。载入时检查模型版本、基本类型、已知骨骼以及四元数长度。

对外部程序，Character.pose 接受 Pose，Character.morph 接受独立形态权重字典。Character.solve(pose, name, target) 返回解算后的新 Pose。Character.apply(doc) 重建静态姿势、表情及材质。动画播放中优先使用片段骨骼，先调用 playAnimation("") 可恢复静态编辑。
