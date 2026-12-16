import * as T from "three";
import type { GLTF } from "three/examples/jsm/loaders/GLTFLoader.js";
import {
  id,
  limit,
  mixFace,
  xyz,
  type Doc,
  type MapFile,
  type Pose,
  type Quat,
  type Weights,
} from "./store";
import { style, toon } from "./toon";
const v = () => new T.Vector3();
const q = () => new T.Quaternion();
export const sanitize = (name: string) =>
  T.PropertyBinding.sanitizeNodeName(name);
export class Character {
  bones: Record<string, T.Bone> = {};
  rest: Record<
    string,
    { local: T.Quaternion; world: T.Quaternion; pos: T.Vector3 }
  > = {};
  surfaces: T.SkinnedMesh[] = [];
  lines: T.SkinnedMesh[] = [];
  materials: T.ShaderMaterial[] = [];
  mixer: T.AnimationMixer;
  action?: T.AnimationAction;
  tris = 0;
  constructor(
    public gltf: GLTF,
    public map: MapFile,
  ) {
    const root = gltf.scene;
    root.updateMatrixWorld(true);
    this.mixer = new T.AnimationMixer(root);
    for (const name of Object.keys(map.joints)) {
      const b = root.getObjectByName(sanitize(name));
      if (!(b instanceof T.Bone)) throw Error("缺少骨骼 " + name);
      this.bones[name] = b;
      this.rest[name] = {
        local: b.quaternion.clone(),
        world: b.getWorldQuaternion(q()),
        pos: b.position.clone(),
      };
    }
    root.traverse((o) => {
      if (o instanceof T.SkinnedMesh) this.surfaces.push(o);
    });
    const old = new Set<T.Material>();
    for (const mesh of this.surfaces) {
      mesh.frustumCulled = false;
      const mat = mesh.material as T.Material;
      old.add(mat);
      this.tris +=
        (mesh.geometry.index?.count ??
          mesh.geometry.attributes.position.count) / 3;
      const shader = toon(
        mat.name,
        mat,
        false,
        !!mesh.geometry.attributes.color,
      );
      mesh.material = shader;
      this.materials.push(shader);
      if (map.materials[mat.name]?.outline) {
        const line = mesh.clone(false);
        line.name = "outline_" + mesh.name;
        line.material = toon(
          mat.name,
          mat,
          true,
          !!mesh.geometry.attributes.color,
        );
        line.morphTargetInfluences = mesh.morphTargetInfluences;
        line.raycast = () => {};
        this.lines.push(line);
        this.materials.push(line.material as T.ShaderMaterial);
        mesh.parent!.add(line);
      }
    }
    old.forEach((m) => m.dispose());
  }
  rotate(k: string, r: Quat) {
    const { world, local } = this.rest[k];
    this.bones[k].quaternion
      .copy(local)
      .multiply(world.clone().invert())
      .multiply(q().fromArray(r))
      .multiply(world);
  }
  read(k: string): Quat {
    const { world, local } = this.rest[k];
    return limit(
      world
        .clone()
        .multiply(local.clone().invert())
        .multiply(this.bones[k].quaternion)
        .multiply(world.clone().invert()),
      this.map.joints[k].limit,
    );
  }
  pose(p: Pose) {
    for (const k in this.bones) this.rotate(k, p.rot[k] ?? id);
    this.bones.Root.position.copy(this.rest.Root.pos);
    this.bones.Root.position.y += p.lift;
    this.gltf.scene.updateMatrixWorld(true);
  }
  // CCD in world space. Apply each correction in the parent's basis, then clamp in rest axes.
  solve(p: Pose, name: string, target: T.Vector3) {
    const result = structuredClone(p);
    result.targets[name] = target.toArray();
    const eff = this.bones[name],
      joint = eff.parent!;
    const chain = [joint, joint.parent!].map((b) =>
      Object.keys(this.bones).find((k) => this.bones[k] === b)!,
    );
    for (let i = 0; i < 12; i++) {
      if (eff.getWorldPosition(v()).distanceTo(target) < 0.002) break;
      for (const k of chain) {
        const b = this.bones[k],
          origin = b.getWorldPosition(v()),
          a = eff.getWorldPosition(v()).sub(origin),
          d = target.clone().sub(origin);
        if (d.lengthSq() < 1e-7) continue;
        const delta = q().setFromUnitVectors(a.normalize(), d.normalize()),
          parent = b.parent!.getWorldQuaternion(q());
        b.quaternion.premultiply(
          parent.clone().invert().multiply(delta).multiply(parent),
        );
        result.rot[k] = this.read(k);
        this.rotate(k, result.rot[k]);
        b.updateMatrixWorld(true);
      }
    }
    return result;
  }
  morph(weights: Weights) {
    for (const m of this.surfaces)
      if (m.morphTargetDictionary && m.morphTargetInfluences) {
        for (const [name, i] of Object.entries(m.morphTargetDictionary))
          m.morphTargetInfluences[i] = weights[name] ?? 0;
      }
  }
  apply(d: Doc, wire = false, blink = 0) {
    if (!this.action) this.pose(d.pose);
    const sit = Math.min(
      ...["UpperLeg.L", "UpperLeg.R"].map((k) => -xyz(d.pose.rot[k] ?? id)[0]),
    );
    this.morph({
      ...mixFace(d.face, d.strength, blink),
      Seated: T.MathUtils.smoothstep(sit, 31, 71),
    });
    this.materials.forEach((m) => style(m, d, this.map, wire));
  }
  playAnimation(name: string) {
    const clip = this.gltf.animations.find((c) => c.name === name);
    if (!clip) {
      this.mixer.stopAllAction();
      this.action = undefined;
      return;
    }
    const next = this.mixer.clipAction(clip);
    if (next === this.action) return;
    next.reset().play();
    if (this.action) this.action.crossFadeTo(next, 0.24, false);
    this.action = next;
  }
  dispose() {
    this.mixer.stopAllAction();
    this.mixer.uncacheRoot(this.gltf.scene);
    const paints = new Set<T.Texture>();
    this.materials.forEach((m) => {
      if (m.uniforms.paint.value) paints.add(m.uniforms.paint.value);
      m.dispose();
    });
    paints.forEach((t) => t.dispose());
    this.surfaces.forEach((m) => {
      m.skeleton.dispose();
      m.geometry.dispose();
    });
  }
}
