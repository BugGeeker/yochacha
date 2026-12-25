import { zipSync } from "fflate";
import { Camera, PackageOpen } from "lucide-react";
import { useState } from "react";
import { download } from "./photo";
import { cameras, edit, preset, state, ui, type MapFile } from "./store";

import { stage } from "./viewport";
import { Options, Toggle, faceLabels } from "./widgets";
const sizes = [
  "512×512",
  "1024×1024",
  "2048×2048",
  "4096×4096",
  "1920×1080",
  "3840×2160",
  "1080×1920",
  "1600×1200",
  "1200×1600",
  "自定义",
];
function Output() {
  const o = state().doc.out,
    patch = (p: Partial<typeof o>) => edit({ out: { ...o, ...p } });
  const size = o.w + "×" + o.h;
  return (
    <>
      <Options
        opts={["PNG", "透明 PNG", "JPEG"]}
        v={o.format}
        set={(format) => patch({ format })}
      />
      <Options
        opts={sizes}
        v={sizes.includes(size) ? size : "自定义"}
        set={(s) => {
          if (s !== "自定义") {
            const [w, h] = s.split("×").map(Number);
            patch({ w, h });
          }
        }}
      />
      <div className="row">
        {(["w", "h"] as const).map((k, i) => (
          <label key={k}>
            {i ? "高" : "宽"}{" "}
            <input
              type="number"
              min={1}
              max={16384}
              defaultValue={o[k]}
              key={o[k]}
              onBlur={(e) =>
                patch({
                  [k]: Math.min(
                    16384,
                    Math.max(1, Math.round(+e.target.value)),
                  ),
                })
              }
              onKeyDown={(e) => {
                if (e.key === "Enter") e.currentTarget.blur();
              }}
            />
          </label>
        ))}
      </div>
      <Toggle
        name="2× 超采样"
        v={o.ss === 2}
        set={(s) => patch({ ss: s ? 2 : 1 })}
      />
      <div className="row">
        <button onClick={() => shot()}>
          <Camera />
          拍照
        </button>
        <button onClick={() => setDialog("批量拍照")}>
          <PackageOpen />
          批量拍照
        </button>
      </div>
    </>
  );
}
function setDialog(dialog: string) {
  ui({ dialog, feedback: "" });
}
async function shot() {
  const { doc: d } = state();
  if (state().ui.busy) return;
  ui({ busy: true, feedback: "", status: "正在渲染…" });
  try {
    const blob = await stage.photo(d);
    download(
      blob,
      "Yuzu-" + Date.now() + (d.out.format === "JPEG" ? ".jpg" : ".png"),
    );
    ui({ status: "已导出 " + d.out.w + " × " + d.out.h });
  } catch (e) {
    ui({
      status: "导出失败",
      feedback: e instanceof Error ? e.message : String(e),
    });
  } finally {
    ui({ busy: false });
  }
}
function Batch({ map }: { map: MapFile }) {
  const [picks, set] = useState<string[][]>([
    ["自然站立"],
    ["Neutral"],
    ["正面全身"],
  ]);
  const { doc: d } = state();
  const count = picks.reduce((a, p) => a * p.length, 1);
  async function run() {
    if (state().ui.busy || !count) return;
    ui({ busy: true, feedback: "", clip: "" });
    const files: Record<string, Uint8Array> = {};
    try {
      let i = 0,
        size = 0;
      for (const p of picks[0])
        for (const f of picks[1])
          for (const c of picks[2]) {
            ui({ status: "批量拍照 " + ++i + " / " + count });
            const blob = await stage.photo({
              ...d,
              pose: preset(map.poses[p]),
              face: map.faces[f],
              strength: 1,
              cam: cameras[c],
            });
            size += blob.size;
            if (size > 480000000)
              throw Error("照片总量超过 480 MB，请分批导出");
            files[
              [p, f, c].join("-") + (d.out.format === "JPEG" ? ".jpg" : ".png")
            ] = new Uint8Array(await blob.arrayBuffer());
          }
      download(
        new Blob([new Uint8Array(zipSync(files, { level: 0 }))], {
          type: "application/zip",
        }),
        "Yuzu.zip",
      );
      ui({ status: "已打包 " + count + " 张" });
      setDialog("");
    } catch (e) {
      ui({
        status: "批量导出中断",
        feedback: e instanceof Error ? e.message : String(e),
      });
    } finally {
      ui({ busy: false });
    }
  }
  return (
    <>
      <div className="batch">
        {[map.poses, faceLabels, cameras].map((data, i) => (
          <div key={i}>
            <h3>{["姿势", "表情", "镜头"][i]}</h3>
            {Object.keys(data).map((k) => (
              <label key={k}>
                <input
                  type="checkbox"
                  checked={picks[i].includes(k)}
                  onChange={(e) =>
                    set(
                      picks.map((arr, j) =>
                        j !== i
                          ? arr
                          : e.target.checked
                            ? [...arr, k]
                            : arr.filter((v) => v !== k),
                      ),
                    )
                  }
                />
                {i === 1 ? faceLabels[k] : k}
              </label>
            ))}
          </div>
        ))}
      </div>
      <div className="dialog-actions">
        <button className="cancel" onClick={() => setDialog("导出图片")}>
          返回
        </button>
        <button className="primary" disabled={!count} onClick={run}>
          导出 {count} 张 · ZIP
        </button>
      </div>
    </>
  );
}

export { Batch, Output, shot };
