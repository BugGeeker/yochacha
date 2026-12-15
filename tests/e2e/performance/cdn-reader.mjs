import { published } from "../support/api.mjs";
// 用互不重复的真实对象路径测量首屏与滚动加载。此页面只放测试用的图片列表。
import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
export async function seedGallery(a, image) {
  const batch = await a("imports", {
    request: crypto.randomUUID(),
    items: Array.from({ length: 48 }, (_, i) => ({
      name: "frame-" + i + ".png",
      kind: "image",
      group: "new:bench",
    })),
  });
  for (const id of batch.items)
    await a("imports/" + batch.id + "/items/" + id, image, "PUT");
  await a("imports/" + batch.id + "/commit", {});
  await published(a, batch.items.at(-1));
  return Promise.all(
    batch.items.map(async (id) => {
      const version = (await a("assets/" + id + "/playback")).items.find(
        (v) => v.purpose === "main",
      ).id;
      return "/api/assets/" + id + "/variants/" + version;
    }),
  );
}
function cpu(pid) {
  const time = execFileSync("ps", ["-p", String(pid), "-o", "time="], {
    encoding: "utf8",
  }).trim();
  return Math.round(
    1000 * time.split(":").reduce((t, v) => 60 * t + Number(v), 0),
  );
}
export async function measureGallery({
  page,
  base,
  paths,
  account,
  proxy,
  originPid,
  mainPid,
}) {
  const tab = await page.context().newPage();
  await tab.goto(base + "/api/health");
  const cdp = await tab.context().newCDPSession(tab);
  await cdp.send("Performance.enable");
  async function sample() {
    const metrics = (await cdp.send("Performance.getMetrics")).metrics;
    return Object.fromEntries(metrics.map((m) => [m.name, m.value]));
  }
  let hits = 0,
    misses = 0,
    bytes = 0;
  function count(_req, res) {
    const write = res.writeHead.bind(res);
    res.writeHead = (status, headers) => {
      if (headers["x-cache"] === "HIT") hits++;
      if (headers["x-cache"] === "MISS") {
        misses++;
        bytes += Number(headers["content-length"]);
      }
      return write(status, headers);
    };
  }
  proxy.server.prependListener("request", count);
  proxy.clear();
  try {
    for (const mode of ["direct", "cold", "warm"]) {
      hits = misses = bytes = 0;
      const main = cpu(mainPid),
        origin = cpu(originPid),
        before = await sample();
      const timing = await tab.evaluate(
        async ({ mode, urls }) => {
          const start = performance.now();
          let first;
          const panel = document.createElement("div");
          Object.assign(panel.style, {
            height: "480px",
            overflow: "auto",
            display: "grid",
            gridTemplateColumns: "repeat(4, 160px)",
          });
          document.body.replaceChildren(panel);
          for (let i = 0; i < urls.length; i += 12) {
            const group = urls.slice(i, i + 12).map((url) => {
              const img = new Image(160, 160);
              img.src = url + "?sample=" + mode;
              panel.append(img);
              return img;
            });
            panel.scrollTop = panel.scrollHeight;
            await Promise.all(group.map((img) => img.decode()));
            await new Promise((r) => requestAnimationFrame(r));
            if (!i) first = Math.round(performance.now() - start);
          }
          const total = Math.round(performance.now() - start);
          panel.remove();
          return { first, total };
        },
        {
          mode,
          urls: paths.map((url) =>
            mode === "direct" ? url : "/_media/" + account + url,
          ),
        },
      );
      const after = await sample();
      await cdp.send("HeapProfiler.collectGarbage");
      console.log(
        "gallery",
        JSON.stringify({
          mode,
          ...timing,
          hits,
          misses,
          bytes,
          mainCPU: cpu(mainPid) - main,
          originCPU: cpu(originPid) - origin,
          taskMs: Math.round((after.TaskDuration - before.TaskDuration) * 1000),
          heapAfterGC: (await sample()).JSHeapUsedSize,
        }),
      );
      assert.equal(hits, mode === "warm" ? paths.length : 0);
      assert.equal(misses, mode === "cold" ? paths.length : 0);
    }
  } finally {
    proxy.server.off("request", count);
    await tab.close();
  }
}
