export function videoName(title: string) {
  const dot = title.lastIndexOf(".");
  return dot > 0 ? title.slice(0, dot) : title;
}

export function videoDuration(seconds: number | null) {
  if (!seconds || !Number.isFinite(seconds) || seconds < 0) return "";
  const total = Math.max(1, Math.floor(seconds));
  const hours = Math.floor(total / 3600);
  const pad = (value: number) => String(value).padStart(2, "0");
  return (
    (hours ? hours + ":" : "") +
    pad(Math.floor(total / 60) % 60) +
    ":" +
    pad(total % 60)
  );
}
