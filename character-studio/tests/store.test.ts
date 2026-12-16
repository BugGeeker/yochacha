import { CharacterController } from "../src/CharacterController";
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { Quaternion, Vector3 } from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { Character } from "../src/Character";
import {
  limit,
  xyz,
  quat,
  checkPose,
  preset,
  mirror,
  decode,
  mixFace,
  initial,
  type MapFile,
} from "../src/store";
const map: MapFile = JSON.parse(
  readFileSync("public/models/character.json", "utf8"),
);
describe("character contract", () => {
  it("round trips scene JSON and mirrored poses", () => {
    for (const p of Object.values(map.poses)) {
      const d = { ...initial(), pose: preset(p) };
      expect(decode(JSON.stringify(d), map)).toEqual(d);
      expect(mirror(mirror(d.pose))).toEqual(d.pose);
    }
    expect(() => checkPose(preset({ Missing: [0, 0, 0] }), map)).toThrow();
    expect(() => decode("{}", map)).toThrow();
  });
  it("bounds rotations and independent eyelids", () => {
    const q = limit(new Quaternion(...quat([60, -45, 28])), [40, 60, 10]);
    expect(xyz(q)[0]).toBeCloseTo(40);
    expect(xyz(q)[2]).toBeCloseTo(10);
    const f = mixFace(
      { JoyLeft: 1, WinkLeft: 1, WinkRight: 0.25, Open: 4 },
      0.8,
    );
    expect(f.JoyLeft + f.WinkLeft).toBeCloseTo(1);
    expect(f.WinkRight).toBeCloseTo(0.2);
    expect(f.Open).toBe(1);
  });
  it("loads real skin, solves wrist and ankle, samples all clips", async () => {
    const data = readFileSync("public/models/character.glb");
    const model = await new GLTFLoader().parseAsync(
      new Uint8Array(data).buffer,
      "",
    );
    const fox = new Character(model, map);
    // The high-detail model spends most of its additional geometry on the
    // face, hair, turned hems and paws. Check the exported skin itself.
    expect(fox.tris).toBeGreaterThan(100000);
    expect(fox.tris).toBeLessThanOrEqual(160000);
    const surface = (name: string) => {
      const mesh = fox.surfaces.find((m) => m.name === name);
      if (!mesh) throw Error("Missing skinned surface " + name);
      return mesh;
    };
    // A turn at the wrist must carry every pad with the paw. The heel
    // shares its weights with the forearm, while the print is rigid.
    for (const side of ["L", "R"]) {
      const pad = surface("Beans" + side);
      const hand = fox.bones["Hand." + side];
      const { skinIndex, skinWeight } = pad.geometry.attributes;
      const joint = pad.skeleton.bones.indexOf(hand);
      expect(joint).toBeGreaterThanOrEqual(0);
      for (let i = 0; i < skinIndex.count; i++) {
        expect(skinIndex.getX(i)).toBe(joint);
        expect(skinWeight.getX(i)).toBeCloseTo(1);
      }
      const sleeve = surface("Mochi" + side).geometry.attributes.skinWeight;
      expect(
        Array.from({ length: sleeve.count }, (_, i) => sleeve.getY(i)).some(
          (w) => w > 0.01,
        ),
      ).toBe(true);
    }
    const head = surface("Porcelain");
    expect(head.geometry.index!.count / 3).toBeGreaterThan(18000);
    for (const name of [
      "Porcelain",
      "Palate",
      "Tongue",
      "UpperLip",
      "LowerLip",
    ]) {
      const m = surface(name);
      const open = m.morphTargetDictionary!.Open;
      const delta = m.geometry.morphAttributes.position[open];
      expect(delta.count).toEqual(m.geometry.attributes.position.count);
      expect(delta.array.some((v) => Math.abs(v) > 0.005)).toBe(true);
    }
    // Opening the mouth has to lower the chin, even at vertices below
    // the lips. The export is Y-up and the morph attributes are deltas.
    const jaw = head.geometry.attributes.position;
    const drop =
      head.geometry.morphAttributes.position[head.morphTargetDictionary!.Open];
    let restBottom = Infinity,
      openBottom = Infinity;
    for (let i = 0; i < jaw.count; i++) {
      restBottom = Math.min(restBottom, jaw.getY(i));
      openBottom = Math.min(openBottom, jaw.getY(i) + drop.getY(i));
    }
    expect(restBottom - openBottom).toBeGreaterThan(0.015);
    // A full loft with a closed tip and root, not just the upper surface.
    const tongue = surface("Tongue").geometry;
    expect(tongue.index!.count / 3).toBeGreaterThan(1300);
    for (const name of [
      "Tongue",
      "Palate",
      "UpperLip",
      "LowerLip",
      "Porcelain",
    ]) {
      expect(Object.keys(surface(name).morphTargetDictionary!)).toEqual(
        expect.arrayContaining(["Open", "Grin", "Pout", "Round"]),
      );
    }
    for (const side of ["Left", "Right"]) {
      for (const part of ["UpperLid", "LowerLid", "Iris"]) {
        const m = surface(part + side);
        const wink = m.morphTargetDictionary!["Wink" + side];
        const delta = m.geometry.morphAttributes.position[wink];
        // Eyelids slide vertically. A blink must preserve the height of the iris.
        let maxY = 0;
        for (let i = 0; i < delta.count; i++)
          maxY = Math.max(maxY, Math.abs(delta.getY(i)));
        if (part === "Iris") expect(maxY).toBeLessThan(1e-5);
        else expect(maxY).toBeGreaterThan(0.05);
      }
    }
    for (const [k, info] of Object.entries(map.joints)) {
      if (info.parent)
        expect(fox.bones[k].parent === fox.bones[info.parent]).toBe(true);
    }
    const wrists = JSON.parse(
      readFileSync("tests/fixtures/wrists.json", "utf8"),
    );
    for (const [name, data] of Object.entries(map.poses)) {
      fox.pose(preset(data));
      for (const part of ["Hand.L", "Hand.R"]) {
        const position = fox.bones[part].getWorldPosition(new Vector3());
        const reference = new Vector3().fromArray(wrists[name][part]);
        expect(position.distanceTo(reference), name + " " + part).toBeLessThan(
          0.0001,
        );
      }
    }
    const wave = preset(map.poses["挥手招呼"]);
    fox.pose(wave);
    for (const k of Object.keys(wave.rot))
      expect(
        new Quaternion(...fox.read(k)).angleTo(new Quaternion(...wave.rot[k])),
      ).toBeLessThan(0.001);
    for (const k of ["Hand.L", "Hand.R", "Foot.L", "Foot.R"]) {
      const p = preset({});
      fox.pose(p);
      const b = fox.bones[k],
        target = b
          .getWorldPosition(new Vector3())
          .add(new Vector3(0, 0.13, 0.1));
      const solved = fox.solve(p, k, target);
      fox.pose(solved);
      expect(b.getWorldPosition(new Vector3()).distanceTo(target)).toBeLessThan(
        0.04,
      );
    }
    expect(model.animations.length).toBe(14);
    for (const a of model.animations) {
      fox.playAnimation(a.name);
      fox.mixer.update(a.duration * 0.35);
      expect(a.tracks.some((t) => new Set(t.values).size > 5)).toBe(true);
    }
    const live = new CharacterController(fox);
    expect(live.setState("success")).toBe(true);
    expect(live.setState("thinking")).toBe(false);
    live.reset();
    live.update(91);
    expect(live.state).toBe("sleeping");
    live.interact();
    expect(live.state).toBe("idle");
    live.dispose();
  });
});
