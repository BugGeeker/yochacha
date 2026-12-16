import * as T from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { TransformControls } from "three/examples/jsm/controls/TransformControls.js";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { Character } from "./Character";
import { backdrop, capture, shadow } from "./photo";
import {
  begin,
  distance,
  edit,
  end,
  recover,
  state,
  ui,
  useStudio,
  type Doc,
  type MapFile,
  type Weights,
} from "./store";
import { style } from "./toon";

const point = () => new T.Vector3();
const ends = /^(Hand|Foot)\./;
export class Stage {
  character!: Character;
  map!: MapFile;
  orbit: OrbitControls;
  gizmo: TransformControls;
  camera: T.PerspectiveCamera | T.OrthographicCamera;
  persp = new T.PerspectiveCamera(28, 1, 0.04, 120);
  ortho = new T.OrthographicCamera(-2, 2, 2, -2, 0.04, 120);
  helpers = new T.Group();
  dots: Record<string, T.Mesh> = {};
  ground = shadow();
  grid = new T.GridHelper(15, 30, 0x9990ce, 0xb5a9ce);
  target = new T.Object3D();
  picking = new T.Raycaster();
  image?: HTMLImageElement;
  ended = false;
  moving = false;
  private orbiting = false;
  private adjusting = false;
  private down = [0, 0];
  private last = 0;
  private frames = 0;
  private blinkTime = 0;
  private gaze: Weights = {};
  private stop = () => {};
  private listeners = new AbortController();
  constructor(
    public gl: T.WebGLRenderer,
    public scene: T.Scene,
    public invalidate: () => void,
  ) {
    this.camera = this.persp;
    const el = gl.domElement;
    this.orbit = new OrbitControls(this.camera, el);
    this.orbit.minDistance = 1;
    this.orbit.maxDistance = 40;
    this.orbit.minZoom = 0.2;
    this.orbit.maxZoom = 10;
    this.orbit.addEventListener("start", () => {
      if (!this.adjusting) {
        this.orbiting = true;
        begin();
      }
    });
    this.orbit.addEventListener("change", () => {
      if (!this.orbiting || this.adjusting) return;
      const c = state().doc.cam;
      edit({
        cam: {
          ...c,
          pos: this.camera.position.toArray(),
          target: this.orbit.target.toArray(),
          zoom: this.camera.zoom,
        },
      });
    });
    this.orbit.addEventListener("end", () => {
      if (this.orbiting) {
        end();
        this.orbiting = false;
        this.syncCamera(state().doc);
      }
    });
    this.gizmo = new TransformControls(this.camera, el);
    this.gizmo.setSize(0.69);
    this.gizmo.addEventListener("change", invalidate);
    this.gizmo.addEventListener("dragging-changed", (e) => {
      this.moving = !!e.value;
      this.orbit.enabled = !e.value && !state().doc.cam.lock;
      if (e.value) begin();
      else end();
    });
    this.gizmo.addEventListener("objectChange", () => {
      const { doc, ui: u } = state(),
        k = u.selected;
      if (!k || !this.moving) return;
      const pose = this.isIK()
        ? this.character.solve(doc.pose, k, this.target.position)
        : {
            ...doc.pose,
            targets: {},
            rot: { ...doc.pose.rot, [k]: this.character.read(k) },
          };
      edit({ pose, poseName: "" });
    });
    this.helpers.add(this.gizmo.getHelper(), this.grid, this.target);
    scene.add(this.helpers, this.ground);
    const opts = { signal: this.listeners.signal };
    // Grab an amber marker in the screen plane. Other handles use TransformControls.
    const capture = { ...opts, capture: true };
    let limb = "",
      start = new T.Vector3(),
      offset = new T.Vector3();
    const plane = new T.Plane();
    el.addEventListener(
      "pointerdown",
      (e) => {
        if (
          e.button !== 0 ||
          !state().ui.gizmo ||
          !this.character ||
          this.gizmo.axis
        )
          return;
        this.picking.setFromCamera(this.cursor(e), this.camera);
        const hit = this.picking.intersectObjects(
          Object.values(this.dots).filter(
            (o) => o.visible && ends.test(o.name),
          ),
          false,
        )[0];
        if (!hit) return;
        e.stopImmediatePropagation();
        limb = hit.object.name;
        el.setPointerCapture(e.pointerId);
        const at = this.character.bones[limb].getWorldPosition(point());
        plane.setFromNormalAndCoplanarPoint(
          this.camera.getWorldDirection(point()),
          at,
        );
        this.picking.ray.intersectPlane(plane, start);
        offset.copy(at).sub(start);
        ui({ selected: limb, mode: "IK", panel: "姿势" });
        begin();
        this.orbit.enabled = false;
        this.moving = true;
      },
      capture,
    );
    el.addEventListener(
      "pointermove",
      (e) => {
        if (!limb) return;
        e.stopImmediatePropagation();
        this.picking.setFromCamera(this.cursor(e), this.camera);
        if (this.picking.ray.intersectPlane(plane, start)) {
          this.target.position.copy(start).add(offset);
          edit({
            pose: this.character.solve(
              state().doc.pose,
              limb,
              this.target.position,
            ),
            poseName: "",
          });
        }
      },
      capture,
    );
    const release = (e: PointerEvent) => {
      if (!limb) return;
      e.stopImmediatePropagation();
      limb = "";
      this.moving = false;
      end();
      this.orbit.enabled = !state().doc.cam.lock;
      this.sync(state());
    };
    el.addEventListener("pointerup", release, capture);
    el.addEventListener("pointercancel", release, capture);
    el.addEventListener(
      "pointerdown",
      (e) => {
        this.down = [e.clientX, e.clientY];
      },
      opts,
    );
    el.addEventListener(
      "pointerup",
      (e) => {
        if (
          !this.character ||
          this.gizmo.axis ||
          this.moving ||
          Math.hypot(e.clientX - this.down[0], e.clientY - this.down[1]) > 4
        )
          return;
        const xy = this.cursor(e);
        this.picking.setFromCamera(xy, this.camera);
        const dot = this.picking.intersectObjects(
          Object.values(this.dots).filter((o) => o.visible),
          false,
        )[0];
        const hit = this.picking.intersectObjects(
          this.character.surfaces,
          false,
        )[0];
        let selected = dot?.object.name || "";
        if (!selected && hit?.face) {
          const m = hit.object as T.SkinnedMesh,
            ix = hit.face.a;
          const b =
            m.skeleton.bones[m.geometry.getAttribute("skinIndex").getX(ix)];
          selected =
            Object.keys(this.character.bones).find(
              (k) => this.character.bones[k] === b,
            ) ?? "";
        }
        if (state().ui.clip) {
          ui({ clip: "Wave" });
          return;
        }
        ui({
          selected,
          gizmo: !!selected,
          panel: selected ? "姿势" : state().ui.panel,
          mode: ends.test(selected) ? "IK" : "FK",
        });
      },
      opts,
    );
    el.addEventListener(
      "pointermove",
      (e) => {
        if (!state().ui.follow) return;
        const { x, y } = this.cursor(e);
        this.gaze = {
          [x > 0 ? "LookLeft" : "LookRight"]: Math.abs(x),
          [y > 0 ? "LookUp" : "LookDown"]: Math.abs(y),
        };
        invalidate();
      },
      opts,
    );
  }
  cursor(e: PointerEvent) {
    const r = this.gl.domElement.getBoundingClientRect();
    return new T.Vector2(
      ((e.clientX - r.left) * 2) / r.width - 1,
      1 - ((e.clientY - r.top) * 2) / r.height,
    );
  }
  isIK() {
    const u = state().ui;
    return u.mode === "IK" && ends.test(u.selected);
  }
  async load() {
    const [model, map] = await Promise.all([
      new GLTFLoader().loadAsync("/models/character.glb"),
      fetch("/models/character.json").then((r) => r.json() as Promise<MapFile>),
    ]);
    if (this.ended) return;
    this.map = map;
    this.character = new Character(model, map);
    this.scene.add(model.scene);
    for (const k of Object.keys(this.character.bones)) {
      const dot = new T.Mesh(
        new T.SphereGeometry(ends.test(k) ? 0.055 : 0.035, 12, 8),
        new T.MeshBasicMaterial({
          depthTest: false,
          depthWrite: false,
          transparent: true,
          opacity: 0.88,
        }),
      );
      dot.renderOrder = 100;
      dot.name = k;
      this.helpers.add(dot);
      this.dots[k] = dot;
    }
    recover(map);
    ui({ status: "模型就绪", tris: this.character.tris });
    this.sync();
    this.stop = useStudio.subscribe((cur, prev) => {
      if (
        cur.doc !== prev.doc ||
        Object.keys(cur.ui).some(
          (key) =>
            !["fps", "calls", "status", "busy"].includes(key) &&
            cur.ui[key as keyof typeof cur.ui] !==
              prev.ui[key as keyof typeof prev.ui],
        )
      )
        this.sync(prev);
    });
  }
  syncCamera(d: Doc) {
    this.adjusting = true;
    const c = d.cam,
      ratio = d.out.w / d.out.h;
    this.camera = c.ortho ? this.ortho : this.persp;
    const height = distance(c) * Math.tan((c.fov * Math.PI) / 360);
    Object.assign(this.ortho, {
      top: height,
      bottom: -height,
      left: -height * ratio,
      right: height * ratio,
    });
    this.persp.aspect = ratio;
    this.persp.fov = c.fov;
    this.camera.position.fromArray(c.pos);
    this.camera.zoom = c.zoom;
    this.camera.updateProjectionMatrix();
    this.orbit.object = this.camera;
    this.orbit.target.fromArray(c.target);
    this.gizmo.camera = this.camera;
    this.orbit.enabled = !this.moving && !c.lock;
    this.camera.lookAt(this.orbit.target);
    if (!this.orbiting) this.orbit.update();
    this.camera.rotateZ((c.roll * Math.PI) / 180);
    this.camera.updateMatrixWorld();
    this.adjusting = false;
  }
  sync(prev?: ReturnType<typeof state>) {
    const { doc: d, ui: u } = state();
    if (d.cam !== prev?.doc.cam || d.out !== prev?.doc.out) this.syncCamera(d);
    if (d.bg !== prev?.doc.bg || d.out !== prev?.doc.out) {
      if (d.bg.image !== prev?.doc.bg.image) {
        this.image = undefined;
        if (d.bg.image) {
          const im = new Image();
          im.onload = () => {
            if (!this.ended && state().doc.bg.image === im.src) {
              this.image = im;
              this.background(state().doc);
              this.invalidate();
            }
          };
          im.src = d.bg.image;
        }
      }
      this.background(d);
    }
    if (prev?.ui.clip !== u.clip) this.character.playAnimation(u.clip);
    this.character.apply(d, u.wire);
    this.grounding(d);
    this.grid.visible = u.grid;
    this.grid.position.y = -0.01;
    const bone = this.character.bones[u.selected];
    if (u.gizmo && bone && !u.clip) {
      if (!this.moving) {
        this.gizmo.setMode(this.isIK() ? "translate" : "rotate");
        this.gizmo.setSpace(u.space);
        if (this.isIK()) {
          bone.getWorldPosition(this.target.position);
          this.gizmo.attach(this.target);
        } else this.gizmo.attach(bone);
      }
    } else this.gizmo.detach();
    for (const [k, dot] of Object.entries(this.dots)) {
      dot.visible = u.gizmo && !u.clip;
      this.character.bones[k].getWorldPosition(dot.position);
      (dot.material as T.MeshBasicMaterial).color.set(
        k === u.selected ? "#ff803d" : ends.test(k) ? "#ffcc91" : "#8471ff",
      );
    }
    this.invalidate();
  }
  grounding(d: Doc) {
    this.ground.visible = d.light.shadow && d.bg.ground;
    const s = d.light.soft;
    this.ground.scale.set(1.5 + s * 1.8, 1.2 + s, 1);
    this.ground.material.opacity =
      (0.85 - 0.42 * s) * Math.max(0.22, 1 - d.pose.lift);
  }
  background(d: Doc) {
    if (this.scene.background instanceof T.Texture)
      this.scene.background.dispose();
    this.scene.background = backdrop(d.bg, d.out.w / d.out.h, this.image);
  }
  blink() {
    this.blinkTime = performance.now();
    this.invalidate();
  }
  frame(delta: number) {
    if (!this.character || state().ui.busy) return;
    const { doc: d, ui: u } = state(),
      now = performance.now();
    if (u.clip) {
      this.character.mixer.update(Math.min(delta, 0.08) * u.speed);
      this.invalidate();
    }
    if (u.auto && now - this.blinkTime > 4050) this.blinkTime = now;
    const t = (now - this.blinkTime) / 265;
    if (u.auto || u.follow || t < 1.4 || u.clip) {
      const blink = Math.max(0, Math.sin(Math.PI * Math.min(t, 1)));
      const overrides: Weights =
        u.clip === "Talk"
          ? { Open: 0.5 + 0.48 * Math.sin(now * 0.016) }
          : u.clip === "Sleep"
            ? { WinkLeft: 1, WinkRight: 1 }
            : {};
      this.character.apply(
        {
          ...d,
          face: { ...d.face, ...(u.follow ? this.gaze : {}), ...overrides },
        },
        u.wire,
        blink,
      );
      if (t < 1) this.invalidate();
    }
    this.gl.render(this.scene, this.camera);
    this.frames++;
    if (!state().ui.calls || now - this.last > 600) {
      ui({
        fps: Math.round((this.frames * 1000) / (now - this.last)),
        calls: this.gl.info.render.calls,
      });
      this.frames = 0;
      this.last = now;
    }
  }
  async photo(d: Doc) {
    const old = state(),
      visible = this.helpers.visible;
    this.helpers.visible = false;
    try {
      if (d === old.doc)
        this.character.materials.forEach((m) => style(m, d, this.map, false));
      else this.character.apply(d);
      this.syncCamera(d);
      this.grounding(d);
      return await capture(this.gl, this.scene, this.camera, d.out);
    } finally {
      this.helpers.visible = visible;
      this.syncCamera(old.doc);
      this.grounding(old.doc);
      if (d === old.doc)
        this.character.materials.forEach((m) =>
          style(m, d, this.map, old.ui.wire),
        );
      else this.character.apply(old.doc, old.ui.wire);
      this.invalidate();
    }
  }
  dispose() {
    this.ended = true;
    this.stop();
    this.listeners.abort();
    this.orbit.dispose();
    this.gizmo.dispose();
    this.character?.dispose();
    this.ground.material.map?.dispose();
    this.helpers.remove(this.gizmo.getHelper());
    for (const m of [this.grid, this.ground, ...Object.values(this.dots)]) {
      m.geometry.dispose();
      [m.material].flat().forEach((a) => a.dispose());
    }
    if (this.scene.background instanceof T.Texture)
      this.scene.background.dispose();
    this.scene.clear();
  }
}
