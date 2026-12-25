import { Camera } from "lucide-react";
import React from "react";
import { begin, end, ui } from "./store";

const faceLabels: Record<string, string> = {
  Neutral: "自然",
  Happy: "开心",
  Smile: "微笑",
  Laugh: "大笑",
  Sad: "难过",
  Angry: "生气",
  Surprised: "惊讶",
  Shy: "害羞",
  Confused: "疑惑",
  Sleepy: "困倦",
  Thinking: "思考",
  Excited: "兴奋",
  WinkLeft: "左眨眼",
  WinkRight: "右眨眼",
  Blink: "闭眼",
  MouthOpen: "张嘴",
};
const joints: Record<string, string> = {
  Root: "整体",
  Head: "头部",
  Hips: "骨盆",
  Chest: "胸腔",
  Spine: "腰部",
  Neck: "颈部",
  Curl: "呆毛",
  Tip: "尾尖",
  Tail: "尾巴",
  Hand: "手掌",
  LowerArm: "前臂",
  UpperArm: "上臂",
  Shoulder: "肩膀",
  Ear: "狐耳",
  Lock: "侧发",
  Foot: "靴子",
  UpperLeg: "大腿",
  LowerLeg: "小腿",
};
function joint(k: string) {
  const [n, s] = k.split(".");
  return (s === "L" ? "左" : s === "R" ? "右" : "") + (joints[n] || n);
}
function Button({
  title,
  icon: Icon,
  active,
  onClick,
  children,
  disabled,
  kind = "",
}: {
  title: string;
  icon?: typeof Camera;
  active?: boolean;
  onClick: () => void;
  children?: React.ReactNode;
  disabled?: boolean;
  kind?: string;
}) {
  return (
    <button
      title={title}
      aria-label={title}
      className={(active ? "active " : "") + kind}
      onClick={onClick}
      disabled={disabled}
    >
      {Icon && <Icon />}
      {children}
    </button>
  );
}
function Range({
  name,
  v,
  min = 0,
  max = 1,
  step = 0.01,
  set,
}: {
  name: string;
  v: number;
  min?: number;
  max?: number;
  step?: number;
  set: (n: number) => void;
}) {
  return (
    <label className="range">
      {name}
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={v}
        onPointerDown={begin}
        onChange={(e) => set(+e.target.value)}
      />
      <input
        aria-label={name + "数值"}
        type="number"
        value={+v.toFixed(2)}
        step={step}
        min={min}
        max={max}
        onFocus={begin}
        onBlur={end}
        onChange={(e) => set(Math.max(min, Math.min(max, +e.target.value)))}
      />
    </label>
  );
}
function Toggle({
  name,
  v,
  set,
}: {
  name: string;
  v: boolean;
  set: (v: boolean) => void;
}) {
  return (
    <label className="toggle">
      {name}
      <input type="checkbox" checked={v} onChange={() => set(!v)} />
    </label>
  );
}
function Color({
  name,
  v,
  set,
}: {
  name: string;
  v: string;
  set: (v: string) => void;
}) {
  return (
    <label className="toggle">
      {name}
      <span>{v.toUpperCase()}</span>
      <input type="color" value={v} onChange={(e) => set(e.target.value)} />
    </label>
  );
}
function Options({
  opts,
  v,
  set,
}: {
  opts: string[];
  v: string;
  set: (v: string) => void;
}) {
  return (
    <select value={v} onChange={(e) => set(e.target.value)}>
      {opts.map((n) => (
        <option key={n}>{n}</option>
      ))}
    </select>
  );
}
function load(accept: string, cb: (s: string) => void, data = false) {
  const input = document.createElement("input");
  input.type = "file";
  input.accept = accept;
  input.onchange = () => {
    const f = input.files?.[0];
    if (!f) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        cb(String(reader.result));
      } catch (e) {
        ui({ feedback: e instanceof Error ? e.message : String(e) });
      }
    };
    reader.onerror = () => ui({ feedback: "无法读取文件" });
    if (data) reader.readAsDataURL(f);
    else reader.readAsText(f);
  };
  input.click();
}

export { Button, Color, faceLabels, joint, load, Options, Range, Toggle };
