import { MathUtils, Vector3 } from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { Character } from "./Character";
import { initial, mixFace, type MapFile, type Weights } from "./store";
const states = {
  idle: ["Idle", "Neutral", 0],
  listening: ["Idle", "Confused", 1],
  thinking: ["Thinking", "Thinking", 1],
  speaking: ["Talk", "Smile", 2],
  happy: ["Happy", "Happy", 2],
  sleeping: ["Sleep", "Blink", 0],
  loading: ["Loading", "Neutral", 1],
  success: ["Success", "Excited", 3],
  error: ["Error", "Sad", 3],
} as const;
type State = keyof typeof states;
/** Opt-in live runtime. The still-photo editor does not start idle motion. */
export class CharacterController {
  static async load(base = "/models") {
    const [gltf, map] = await Promise.all([
      new GLTFLoader().loadAsync(base + "/character.glb"),
      fetch(base + "/character.json").then((r) => r.json() as Promise<MapFile>),
    ]);
    return new CharacterController(new Character(gltf, map));
  }
  get object() {
    return this.model.gltf.scene;
  }
  private expressions: Weights = {};
  private goal: Weights = {};
  private gaze: Weights = {};
  private mouth: number | undefined;
  private quiet = 0;
  private nextBlink = 3;
  private blinkAt = 1;
  private priority = 0;
  private hold = 0;
  state: State = "idle";
  constructor(readonly model: Character) {
    model.apply(initial());
    this.reset();
  }
  playAnimation(name: string) {
    this.model.playAnimation(name);
    this.quiet = 0;
  }
  setExpression(name: string, amount = 1) {
    const aliases: Record<string, string> = {
      Blink_L: "WinkLeft",
      Blink_R: "WinkRight",
    };
    const face = this.model.map.faces[aliases[name] || name];
    if (!face) throw Error("未知表情 " + name);
    this.goal = mixFace(face, amount);
  }
  lookAt(x: number, y: number, z: number) {
    const p = this.model.bones.Head.worldToLocal(new Vector3(x, y, z));
    this.gaze = {
      [p.x > 0 ? "LookLeft" : "LookRight"]: Math.min(
        1,
        Math.abs(p.x) / Math.max(0.2, Math.abs(p.z)),
      ),
      [p.y > 0.5 ? "LookUp" : "LookDown"]: Math.min(
        1,
        Math.abs(p.y - 0.5) / Math.max(0.2, Math.abs(p.z)),
      ),
    };
    this.interact();
  }
  blink() {
    this.blinkAt = 0;
    this.nextBlink = 2.8 + Math.random() * 3;
  }
  setMouthOpen(v?: number) {
    this.mouth = v === undefined ? undefined : MathUtils.clamp(v, 0, 1);
  }
  setState(input: State | Capitalize<State>, force = false) {
    const name = input.toLowerCase() as State;
    const [action, face, priority] = states[name];
    if (!force && this.hold > 0 && priority < this.priority) return false;
    this.priority = priority;
    this.state = name;
    this.playAnimation(action);
    this.setExpression(face);
    this.hold =
      priority >= 2 ? (this.model.action?.getClip().duration ?? 1) : 0;
    return true;
  }
  interact() {
    this.quiet = 0;
    if (this.state === "sleeping") this.reset();
  }
  click() {
    this.interact();
    this.playAnimation("Wave");
    this.setExpression("Smile");
    this.hold = this.model.action?.getClip().duration ?? 2;
  }
  reset() {
    this.mouth = undefined;
    this.gaze = {};
    this.setState("idle", true);
  }
  update(dt: number) {
    this.quiet += dt;
    this.nextBlink -= dt;
    this.blinkAt += dt;
    if (this.hold > 0 && (this.hold -= dt) <= 0 && this.state !== "speaking")
      this.reset();
    if (this.state === "idle" && this.quiet > 90) this.setState("sleeping");
    if (this.nextBlink <= 0) this.blink();
    this.model.mixer.update(dt);
    const next: Weights = { ...this.goal, ...this.gaze };
    if (this.mouth !== undefined) next.Open = this.mouth;
    else if (this.state === "speaking")
      next.Open = 0.46 + 0.42 * Math.sin(15 * this.quiet);
    for (const k of new Set([
      ...Object.keys(next),
      ...Object.keys(this.expressions),
    ]))
      this.expressions[k] = MathUtils.damp(
        this.expressions[k] || 0,
        next[k] || 0,
        18,
        dt,
      );
    this.model.morph(
      mixFace(
        this.expressions,
        1,
        Math.sin(Math.min(1, this.blinkAt / 0.22) * Math.PI),
      ),
    );
  }
  dispose() {
    this.model.dispose();
    this.object.removeFromParent();
  }
}
