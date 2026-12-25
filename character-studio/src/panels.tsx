import { useState } from "react";
import { Feedback, StudioDialog } from "./StudioDialog";
import {
  Bookmark,
  Box,
  Camera,
  ChevronDown,
  Download,
  Film,
  FlipHorizontal,
  Focus,
  Image,
  Lock,
  Move3d,
  PersonStanding,
  Play,
  Plus,
  RotateCcw,
  SlidersHorizontal,
  Smile,
  Sun,
  Trash2,
  Unlock,
  X,
} from "lucide-react";
import { saveJSON } from "./photo";
import {
  cameras,
  checkPose,
  edit,
  id,
  library,
  lights,
  mirror,
  mixFace,
  preset,
  quat,
  scenes,
  state,
  ui,
  useStudio,
  xyz,
  type Doc,
  type Library,
  type PresetTarget,
  type MapFile,
  type Vec,
} from "./store";

import { Output } from "./output";
import { stage } from "./viewport";
import {
  Button,
  Color,
  Options,
  Range,
  Toggle,
  faceLabels,
  joint,
  load,
} from "./widgets";
const tools = {
  姿势: PersonStanding,
  表情: Smile,
  场景: Image,
  镜头: Camera,
  灯光: Sun,
  动画: Film,
  收藏: Bookmark,
};
const props = {
  姿势: Move3d,
  表情: Smile,
  镜头: Camera,
  灯光: Sun,
  背景: Image,
  材质: Box,
  输出: Download,
};
const libs = { pose: "姿势", face: "表情", cam: "镜头", light: "灯光" };
function savePreset(k: keyof Library, name: string) {
  const { lib, doc } = state();
  library({
    ...lib,
    [k]: {
      ...lib[k],
      [name]: k === "face" ? mixFace(doc.face, doc.strength) : doc[k],
    },
  });
  ui({ tab: "收藏" });
}
function favourite(kind: keyof Library) {
  ui({ presetReview: { kind, name: "", action: "save" } });
}

export function PresetReview({ target }: { target: PresetTarget }) {
  const { kind, action } = target;
  const [name, setName] = useState(target.name);
  const [error, setError] = useState("");
  const replacing = action === "replace";
  function cancel() {
    ui({ presetReview: replacing ? { ...target, action: "save" } : null });
  }
  function confirm() {
    const trimmed = name.trim();
    if (!trimmed) return;
    const { lib } = state();
    if (action === "save" && Object.hasOwn(lib[kind], trimmed)) {
      ui({ presetReview: { kind, name: trimmed, action: "replace" } });
      return;
    }
    try {
      if (action === "remove") {
        const data = { ...lib[kind] };
        delete data[target.name];
        library({ ...lib, [kind]: data });
      } else savePreset(kind, trimmed);
      ui({ presetReview: null });
    } catch {
      setError("无法保存更改，请检查浏览器存储空间。");
    }
  }
  if (action === "save")
    return (
      <StudioDialog title={"保存" + libs[kind] + "预设"} close={cancel}>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            confirm();
          }}
        >
          <label className="preset-input">
            预设名称
            <input
              value={name}
              data-initial-focus
              onChange={(e) => setName(e.target.value)}
              required
            />
          </label>
          <Feedback message={error} />
          <div className="dialog-actions">
            <button className="cancel" type="button" onClick={cancel}>
              取消
            </button>
            <button className="primary" disabled={!name.trim()}>
              保存
            </button>
          </div>
        </form>
      </StudioDialog>
    );
  return (
    <StudioDialog
      danger
      title={replacing ? "覆盖同名预设" : "删除预设"}
      close={cancel}
      description="preset-name preset-warning"
    >
      <div className="row" id="preset-name">
        <Bookmark aria-hidden="true" />
        <span dir="auto">{name}</span>
        <small>{libs[kind]}</small>
      </div>
      <p id="preset-warning">
        {replacing
          ? "将用当前设置替换此预设，原设置无法恢复。"
          : "将永久删除此本地预设。当前场景和其他预设会保留。"}
      </p>
      <Feedback message={error} />
      <div className="dialog-actions">
        <button className="cancel" data-initial-focus onClick={cancel}>
          {replacing ? "返回" : "取消"}
        </button>
        <button className="danger" onClick={confirm}>
          {replacing ? (
            "确认覆盖"
          ) : (
            <>
              <Trash2 aria-hidden="true" />
              永久删除
            </>
          )}
        </button>
      </div>
    </StudioDialog>
  );
}
function Shelf({ map }: { map: MapFile }) {
  const { doc: d, ui: u, lib } = useStudio(),
    t = u.tab;
  function choose(patch: Partial<Doc>) {
    ui({ clip: "", panel: t === "场景" ? "背景" : t, gizmo: false });
    edit(patch);
  }
  return (
    <aside className="shelf">
      <nav>
        {Object.entries(tools).map(([k, I]) => (
          <Button
            key={k}
            icon={I}
            active={t === k}
            title={k}
            onClick={() =>
              ui({
                tab: k,
                panel: k === "场景" ? "背景" : k in props ? k : u.panel,
              })
            }
          >
            {k}
          </Button>
        ))}
      </nav>
      <section>
        <h3>
          {t}
          {t === "收藏" ? "夹" : t === "动画" ? "预览" : "预设"}
          <span>
            {t === "姿势"
              ? Object.keys(map.poses).length
              : t === "表情"
                ? 16
                : ""}
          </span>
        </h3>
        <div className="scroll">
          {t === "姿势" && (
            <div className="cards">
              {Object.entries(map.poses).map(([n, p], i) => (
                <button
                  key={n}
                  className={n === d.poseName ? "chosen" : ""}
                  onClick={() => choose({ pose: preset(p), poseName: n })}
                >
                  <img src={"/poses/" + i + ".png"} />
                  {n}
                </button>
              ))}
            </div>
          )}
          {t === "表情" && (
            <div className="cards">
              {Object.entries(faceLabels).map(([n, label]) => (
                <button
                  key={n}
                  className={n === d.faceName ? "chosen" : ""}
                  onClick={() =>
                    choose({ face: map.faces[n], strength: 1, faceName: n })
                  }
                >
                  <img src={"/poses/" + n + ".png"} />
                  {label}
                </button>
              ))}
            </div>
          )}
          {t === "镜头" &&
            Object.entries(cameras).map(([n, cam]) => (
              <Button
                key={n}
                title={n}
                icon={Camera}
                onClick={() => choose({ cam })}
              >
                {n}
              </Button>
            ))}
          {t === "灯光" &&
            Object.entries(lights).map(([n, light]) => (
              <Button title={n} key={n} onClick={() => choose({ light })}>
                <i style={{ background: light.color }} />
                {n}
              </Button>
            ))}
          {t === "场景" &&
            Object.entries(scenes).map(([n, bg]) => (
              <Button title={n} key={n} onClick={() => choose({ bg })}>
                <i
                  className="swatch"
                  style={{
                    background:
                      bg.type === "透明"
                        ? ""
                        : bg.type === "纯色"
                          ? bg.a
                          : "linear-gradient(125deg," + bg.a + "," + bg.b + ")",
                  }}
                />
                {n}
              </Button>
            ))}
          {t === "动画" && (
            <>
              <Button icon={X} title="停止" onClick={() => ui({ clip: "" })}>
                停止动画
              </Button>
              {stage.character.gltf.animations.map(({ name }) => (
                <Button
                  title={name}
                  icon={Play}
                  key={name}
                  active={u.clip === name}
                  onClick={() => ui({ clip: name, gizmo: false })}
                >
                  {name}
                </Button>
              ))}
              <Range
                name="速度"
                min={0.1}
                max={2}
                v={u.speed}
                set={(speed) => ui({ speed })}
              />
            </>
          )}
          {t === "收藏" &&
            (Object.keys(libs) as (keyof Library)[]).map((k) => (
              <div key={k}>
                <Button
                  title={"收藏" + libs[k]}
                  icon={Plus}
                  onClick={() => favourite(k)}
                >
                  {libs[k]}
                </Button>
                {Object.keys(lib[k]).map((n) => (
                  <div className="row" key={n}>
                    <button
                      onClick={() => {
                        choose({
                          [k]: lib[k][n],
                          ...(k === "pose"
                            ? { poseName: n }
                            : k === "face"
                              ? { faceName: n, strength: 1 }
                              : {}),
                        });
                        ui({ panel: libs[k] });
                      }}
                    >
                      {n}
                    </button>
                    <Button
                      title="移除"
                      icon={Trash2}
                      onClick={() =>
                        ui({
                          presetReview: { kind: k, name: n, action: "remove" },
                        })
                      }
                    />
                  </div>
                ))}
              </div>
            ))}
        </div>
      </section>
    </aside>
  );
}
function PosePanel({ map }: { map: MapFile }) {
  const {
    doc: { pose: p },
    ui: u,
  } = useStudio();
  const k = u.selected || "Head",
    r = xyz(p.rot[k] || id),
    lim = map.joints[k].limit;
  const update = (pose: Doc["pose"]) => {
    ui({ clip: "" });
    edit({ pose, poseName: "" });
  };
  const rotation = (v: Vec) =>
    update({ ...p, targets: {}, rot: { ...p.rot, [k]: quat(v) } });
  return (
    <>
      <div className="row">
        <select
          aria-label="关节"
          value={k}
          onChange={(e) =>
            ui({ selected: e.target.value, gizmo: true, clip: "" })
          }
        >
          {Object.keys(map.joints).map((n) => (
            <option key={n} value={n}>
              {joint(n)}
            </option>
          ))}
        </select>
        <Button
          title="重置关节"
          icon={RotateCcw}
          onClick={() => rotation([0, 0, 0])}
        />
      </div>
      <div className="row">
        <div className="seg">
          {["FK", "IK"].map((mode) => (
            <Button
              title={mode}
              key={mode}
              active={mode === u.mode}
              onClick={() =>
                ui({
                  mode,
                  clip: "",
                  gizmo: true,
                  selected:
                    mode === "IK" && !/^(Hand|Foot)\./.test(k) ? "Hand.L" : k,
                })
              }
            >
              {mode}
            </Button>
          ))}
        </div>
        <div className="seg">
          {(["local", "world"] as const).map((space, i) => (
            <Button
              title={space}
              key={space}
              active={u.space === space}
              onClick={() => ui({ space })}
            >
              {i ? "世界" : "本地"}
            </Button>
          ))}
        </div>
      </div>
      {r.map((v, i) => (
        <Range
          name={["X 俯仰", "Y 转向", "Z 倾斜"][i]}
          v={v}
          key={i}
          min={-lim[i]}
          max={lim[i]}
          step={1}
          set={(val) => {
            const next = [...r] as Vec;
            next[i] = val;
            rotation(next);
          }}
        />
      ))}
      <Range
        name="整体高度"
        v={p.lift}
        min={-1}
        max={1}
        set={(lift) => update({ ...p, lift })}
      />
      <div className="row">
        <Button
          title="镜像姿势"
          icon={FlipHorizontal}
          onClick={() => update(mirror(p))}
        >
          镜像
        </Button>
        <Button
          title="重置姿势"
          icon={RotateCcw}
          onClick={() => update(preset({}))}
        >
          还原
        </Button>
        <Button
          title="收藏姿势"
          icon={Bookmark}
          onClick={() => favourite("pose")}
        >
          收藏
        </Button>
      </div>
      <div className="row">
        <button onClick={() => saveJSON(p, "pose")}>保存姿势</button>
        <button
          onClick={() =>
            load(".json", (s) => update(checkPose(JSON.parse(s), map)))
          }
        >
          导入姿势
        </button>
      </div>
    </>
  );
}
function FacePanel({ map }: { map: MapFile }) {
  const { doc: d, ui: u } = useStudio();
  const keys = {
    WinkLeft: "闭左眼",
    WinkRight: "闭右眼",
    JoyLeft: "笑眼 L",
    JoyRight: "笑眼 R",
    Wide: "睁大",
    Worry: "担忧",
    Frown: "皱眉",
    RaiseLeft: "挑左眉",
    RaiseRight: "挑右眉",
    Grin: "微笑",
    Pout: "撇嘴",
    Open: "张嘴",
    Round: "圆唇",
    Blush: "脸红",
    LookLeft: "看左",
    LookRight: "看右",
    LookUp: "看上",
    LookDown: "看下",
  };
  return (
    <>
      <div className="row">
        <select
          aria-label="表情"
          value={d.faceName}
          onChange={(e) =>
            edit({
              face: map.faces[e.target.value],
              faceName: e.target.value,
              strength: 1,
            })
          }
        >
          <option value="" disabled>
            自定义
          </option>
          {Object.keys(map.faces).map((k) => (
            <option key={k} value={k}>
              {faceLabels[k] || k}
            </option>
          ))}
        </select>
        <Button
          title="收藏表情"
          icon={Bookmark}
          onClick={() => favourite("face")}
        />
      </div>
      <Range
        name="强度"
        v={d.strength}
        set={(strength) => edit({ strength })}
      />
      <Toggle name="自动眨眼" v={u.auto} set={(auto) => ui({ auto })} />
      <Toggle name="跟随指针" v={u.follow} set={(follow) => ui({ follow })} />
      {Object.entries(keys).map(([k, n]) => (
        <Range
          key={k}
          name={n}
          v={d.face[k] || 0}
          set={(v) => edit({ faceName: "", face: { ...d.face, [k]: v } })}
        />
      ))}
    </>
  );
}
function Lens() {
  const d = state().doc,
    c = d.cam,
    patch = (p: Partial<typeof c>) => edit({ cam: { ...c, ...p } });
  return (
    <>
      <div className="row">
        <Button
          title="锁定镜头"
          icon={c.lock ? Lock : Unlock}
          active={c.lock}
          onClick={() => patch({ lock: !c.lock })}
        >
          锁定
        </Button>
        <Button title="适配全身" icon={Focus} onClick={() => fit()}>
          适配
        </Button>
        <Button
          title="收藏镜头"
          icon={Bookmark}
          onClick={() => favourite("cam")}
        >
          收藏
        </Button>
      </div>
      <Toggle
        name="正交投影"
        v={c.ortho}
        set={(ortho) => patch({ ortho, zoom: 1 })}
      />
      <Range
        name="视场角"
        v={c.fov}
        set={(fov) => patch({ fov })}
        min={8}
        max={90}
        step={1}
      />
      <Range
        name="焦距 mm"
        v={12 / Math.tan((c.fov * Math.PI) / 360)}
        set={(v) => patch({ fov: (Math.atan(12 / v) * 360) / Math.PI })}
        min={12}
        max={170}
        step={1}
      />
      <Range
        name="倾斜"
        v={c.roll}
        set={(roll) => patch({ roll })}
        min={-180}
        max={180}
        step={1}
      />
      {(["pos", "target"] as const).map((t) =>
        c[t].map((v, i) => (
          <Range
            key={t + i}
            name={(t === "pos" ? "机位 " : "目标 ") + "XYZ"[i]}
            v={v}
            min={-16}
            max={16}
            set={(x) => {
              const a = [...c[t]];
              a[i] = x;
              patch({ [t]: a });
            }}
          />
        )),
      )}
    </>
  );
}
function fit() {
  const d = state().doc;
  const cam = structuredClone(cameras["正面全身"]);
  cam.pos[2] = 8.6 * Math.max(1, (0.72 * d.out.h) / d.out.w);
  cam.target[1] += d.pose.lift * 0.7;
  cam.pos[1] += d.pose.lift * 0.7;
  edit({ cam });
}
function Light() {
  const l = state().doc.light,
    patch = (p: Partial<typeof l>) => edit({ light: { ...l, ...p } });
  return (
    <>
      <button onClick={() => favourite("light")}>
        <Bookmark />
        收藏灯光
      </button>
      {(["key", "fill", "rim", "ambient"] as const).map((k, i) => (
        <Range
          key={k}
          name={["主光", "补光", "轮廓光", "环境光"][i]}
          v={l[k]}
          max={2}
          set={(n) => patch({ [k]: n })}
        />
      ))}
      {(["color", "fillColor", "rimColor"] as const).map((k, i) => (
        <Color
          key={k}
          name={["主光色", "补光色", "轮廓色"][i]}
          v={l[k]}
          set={(n) => patch({ [k]: n })}
        />
      ))}
      <Range
        name="方位"
        min={-180}
        max={180}
        step={1}
        v={l.az}
        set={(az) => patch({ az })}
      />
      <Range
        name="仰角"
        min={-90}
        max={90}
        step={1}
        v={l.alt}
        set={(alt) => patch({ alt })}
      />
      <Toggle name="投影" v={l.shadow} set={(shadow) => patch({ shadow })} />
      <Range name="柔和度" v={l.soft} set={(soft) => patch({ soft })} />
    </>
  );
}
function Background() {
  const b = state().doc.bg,
    patch = (p: Partial<typeof b>) => edit({ bg: { ...b, ...p } });
  return (
    <>
      <Options
        opts={["渐变", "纯色", "品牌", "透明", "图片"]}
        v={b.type}
        set={(type) => patch({ type })}
      />
      <Color name="主色" v={b.a} set={(a) => patch({ a })} />
      <Color name="次色" v={b.b} set={(b) => patch({ b })} />
      <button
        onClick={() =>
          load(
            "image/png,image/jpeg,image/webp",
            (image) => patch({ image, type: "图片" }),
            true,
          )
        }
      >
        载入本地图片
      </button>
      <Toggle
        name="地面阴影"
        v={b.ground}
        set={(ground) => patch({ ground })}
      />
    </>
  );
}
function Material() {
  const {
      doc: { mat: m },
      ui: u,
    } = useStudio(),
    patch = (p: Partial<typeof m>) => edit({ mat: { ...m, ...p } });
  return (
    <>
      <Range
        name="描边"
        max={2.5}
        v={m.outline}
        set={(outline) => patch({ outline })}
      />
      <Range name="明暗分层" v={m.steps} set={(steps) => patch({ steps })} />
      <Range name="面部阴影" v={m.face} set={(face) => patch({ face })} />
      <Color name="暗部色" v={m.shade} set={(shade) => patch({ shade })} />
      <Toggle name="拓扑线框" v={u.wire} set={(wire) => ui({ wire })} />
    </>
  );
}
function Inspector({ map }: { map: MapFile }) {
  const panel = state().ui.panel;
  return (
    <aside className="inspector">
      <h3>
        <SlidersHorizontal />
        参数调整
      </h3>
      <div className="scroll">
        {Object.entries(props).map(([k, I]) => (
          <section key={k}>
            <button
              className={"fold " + (k === panel ? "open" : "")}
              onClick={() => ui({ panel: panel === k ? "" : k })}
            >
              <I />
              {k}
              <ChevronDown />
            </button>
            {panel === k && (
              <div className="fields">
                {
                  {
                    姿势: <PosePanel map={map} />,
                    表情: <FacePanel map={map} />,
                    镜头: <Lens />,
                    灯光: <Light />,
                    背景: <Background />,
                    材质: <Material />,
                    输出: <Output />,
                  }[k]
                }
              </div>
            )}
          </section>
        ))}
      </div>
    </aside>
  );
}

export { Inspector, Shelf, fit };
