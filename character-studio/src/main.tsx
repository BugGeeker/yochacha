import {
  Box,
  Camera,
  Download,
  Expand,
  FolderOpen,
  Grid3x3,
  Move3d,
  PanelLeft,
  PanelRight,
  Redo2,
  RotateCcw,
  Save,
  Scan,
  Undo2,
} from "lucide-react";
import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { saveJSON } from "./photo";
import {
  cameras,
  decode,
  edit,
  end,
  initial,
  state,
  ui,
  undo,
  useStudio,
} from "./store";

import { Batch, Output, shot } from "./output";
import { Feedback, StudioDialog } from "./StudioDialog";
import { Inspector, Shelf, PresetReview, fit } from "./panels";
import "./style.css";
import { Frame, stage } from "./viewport";
import { Button, faceLabels, load } from "./widgets";
function App() {
  const { doc: d, ui: u, past, future } = useStudio();
  const [left, L] = useState(innerWidth > 840),
    [right, R] = useState(innerWidth > 840);
  const dialog = u.dialog,
    D = (dialog: string) => ui({ dialog, feedback: "" });
  const map = u.tris ? stage.map : null;
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || state().ui.busy) return;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z") {
        e.preventDefault();
        undo(e.shiftKey);
      }
      if (e.key === "Escape") {
        D("");
        ui({ gizmo: false, selected: "" });
      }
    };
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
    window.addEventListener("keydown", key);
    return () => {
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", end);
      window.removeEventListener("keydown", key);
    };
  }, []);
  return (
    <>
      <header>
        <img src="/favicon.svg" />
        <strong>私匣摄影棚</strong>
        <span className="title">柚匣</span>
        <b />
        <Button
          title="撤销"
          icon={Undo2}
          disabled={!past.length}
          onClick={() => undo()}
        />
        <Button
          title="重做"
          icon={Redo2}
          disabled={!future.length}
          onClick={() => undo(true)}
        />
        <Button
          title="重置场景"
          icon={RotateCcw}
          onClick={() => {
            ui({
              clip: "",
              gizmo: false,
              wire: false,
              grid: false,
              follow: false,
              auto: false,
            });
            edit({ ...initial(), version: map?.version || d.version });
          }}
        />
        <div className="spacer" />
        <Button
          title="加载场景"
          icon={FolderOpen}
          disabled={!map}
          onClick={() =>
            load(".json", (s) => {
              ui({ clip: "", gizmo: false });
              edit(decode(s, map!));
            })
          }
        >
          打开
        </Button>
        <Button
          title="保存场景"
          icon={Save}
          onClick={() => saveJSON(d, "Yuzu-scene")}
        >
          保存
        </Button>
        <b />
        <Button
          title="拍照"
          icon={Camera}
          kind="primary"
          disabled={!map}
          onClick={() => shot()}
        >
          拍照
        </Button>
        <Button
          title="导出图片"
          icon={Download}
          kind="edge"
          disabled={!map}
          onClick={() => D("导出图片")}
        >
          导出
        </Button>
      </header>
      <main>
        {left && map && <Shelf map={map} />}
        <article>
          <div className="bar">
            <Button
              title="折叠预设"
              icon={PanelLeft}
              onClick={() => L(!left)}
            />
            <b />
            <Button
              title="骨骼控制点"
              icon={Move3d}
              active={u.gizmo}
              onClick={() => ui({ gizmo: !u.gizmo, clip: "" })}
            >
              骨骼
            </Button>
            <Button
              title="三分线"
              icon={Grid3x3}
              active={u.thirds}
              onClick={() => ui({ thirds: !u.thirds })}
            />
            <Button
              title="安全框"
              icon={Scan}
              active={u.safe}
              onClick={() => ui({ safe: !u.safe })}
            />
            <Button
              title="地面网格"
              icon={Box}
              active={u.grid}
              onClick={() => ui({ grid: !u.grid })}
            />
            <div className="spacer" />
            <select
              aria-label="画幅"
              value={
                ["1:1", "4:3", "3:4", "16:9", "9:16"].find((s) => {
                  const [a, b] = s.split(":").map(Number);
                  return a / b === d.out.w / d.out.h;
                }) || "自定义"
              }
              onChange={(e) => {
                if (e.target.value === "自定义") {
                  D("导出图片");
                  return;
                }
                const [a, b] = e.target.value.split(":").map(Number);
                const m = Math.round(
                  Math.max(d.out.w, d.out.h) / Math.max(a, b),
                );
                edit({ out: { ...d.out, w: a * m, h: b * m } });
              }}
            >
              {["1:1", "4:3", "3:4", "16:9", "9:16", "自定义"].map((s) => (
                <option key={s}>{s}</option>
              ))}
            </select>
            <Button title="适配画幅" icon={Expand} onClick={fit} />
            <b />
            <Button
              title="折叠属性"
              icon={PanelRight}
              onClick={() => R(!right)}
            />
          </div>
          <Frame />
          <div className="bottom">
            <div className="seg">
              {["正面全身", "四分之三", "正侧面", "背面", "面部特写"].map(
                (k, i) => (
                  <Button
                    title={k}
                    key={k}
                    onClick={() => edit({ cam: cameras[k] })}
                    active={
                      JSON.stringify(d.cam) === JSON.stringify(cameras[k])
                    }
                  >
                    {["正面", "45°", "侧面", "背面", "特写"][i]}
                  </Button>
                ),
              )}
            </div>
          </div>
        </article>
        {right && map && <Inspector map={map} />}
      </main>
      <footer>
        <i />
        {u.status}
        <b />
        {u.clip || d.poseName || "自定义姿势"} ·{" "}
        {faceLabels[d.faceName] || "组合表情"}
        <div className="spacer" />
        {d.out.w} × {d.out.h}　{d.out.format}
        <b />
        {u.tris.toLocaleString()} 三角面　{u.calls} Calls　
        {u.clip || u.auto ? u.fps + " FPS" : "按需渲染"}
      </footer>
      {dialog && map && (
        <StudioDialog
          title={dialog}
          wide={dialog === "批量拍照"}
          busy={u.busy}
          close={() => D("")}
        >
          <div inert={u.busy}>
            {dialog === "批量拍照" ? (
              <Batch map={map} />
            ) : (
              <div className="fields">
                <Output />
              </div>
            )}
          </div>
          {u.busy && (
            <div role="status" className="render-progress">
              {u.status}
            </div>
          )}
          <Feedback message={u.feedback} />
        </StudioDialog>
      )}
      {u.presetReview && (
        <PresetReview key={u.presetReview.action} target={u.presetReview} />
      )}
      {!dialog && u.busy && (
        <StudioDialog title="导出图片" busy close={() => {}}>
          <div className="render-progress" role="status">
            {u.status}
          </div>
        </StudioDialog>
      )}
      {!dialog && !u.busy && u.feedback && (
        <StudioDialog title="操作失败" close={() => ui({ feedback: "" })}>
          <Feedback message={u.feedback} />
          <div className="dialog-actions">
            <button className="primary" onClick={() => ui({ feedback: "" })}>
              知道了
            </button>
          </div>
        </StudioDialog>
      )}
    </>
  );
}
createRoot(document.getElementById("root")!).render(<App />);
