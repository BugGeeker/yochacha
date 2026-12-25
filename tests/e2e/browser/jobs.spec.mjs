import { test, expect } from "@playwright/test";
import { loginBody, server, client, password } from "../support/api.mjs";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";

test("大批次按需加载、历史筛选和移动端补传分页", async ({ page }) => {
  const s = await server(4479),
    a = client(s.base);
  const login = { username: "curator", password: password() };
  try {
    await a("setup", { locale: "en-US", ...login, encrypted: false });
    await a("sessions", login);
    await page.request.post(s.base + "/api/sessions", {
      headers: { "x-yochacha": "1" },
      data: await loginBody(s.base, login),
    });
    const start = (title) =>
      a("imports", {
        processing: {},
        request: password(),
        ...(title ? { title } : {}),
        items: Array.from({ length: 41 }, (_, i) => ({
          kind: "image",
          name: "photo-" + i + ".png",
          path: (title ? "旅行相册/" : "") + "photo-" + i + ".png",
        })),
      });
    const pending = await start(),
      batch = await start("旅行相册");
    const firstPage = await a("imports");
    expect(firstPage.total).toBe(2);
    expect(firstPage.items).toHaveLength(1);
    expect(firstPage.items[0].missing).toHaveLength(20);
    // Seed only this disposable library. No actual encoding or user files.
    const db = new DatabaseSync(join(s.data, "library.sqlite"));
    try {
      db.exec("PRAGMA busy_timeout=5000; BEGIN IMMEDIATE");
      db.prepare(
        "UPDATE imports SET state='committed',expires=0 WHERE id=?",
      ).run(batch.id);
      db.prepare("UPDATE assets SET original_size=512 WHERE batch=?").run(
        batch.id,
      );
      db.prepare(
        "INSERT INTO jobs(asset,state,updated) SELECT id,'waiting',1 FROM assets WHERE batch=?",
      ).run(batch.id);
      db.prepare(
        "INSERT INTO variants(id,asset,purpose,mime,size) SELECT id,id,'source','image/png',512 FROM assets WHERE batch=?",
      ).run(batch.id);
      db.prepare(
        `WITH RECURSIVE seq(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM seq WHERE i<10000)
      INSERT INTO assets(id,owner,batch,name,title,kind,grouping,position,created,original_size)
      SELECT 'history-'||i,owner,batch,name,'Archive '||i,kind,grouping,i+41,created,512
      FROM seq CROSS JOIN assets WHERE batch=? AND position=0`,
      ).run(batch.id);
      db.exec(
        "INSERT INTO jobs(asset,state,updated,notice) SELECT id,'done',position,CASE WHEN position=42 THEN '保留原件' END FROM assets WHERE id LIKE 'history-%';",
      );
      db.prepare(
        "UPDATE jobs SET state='failed',updated=2,error='输出验证失败，已保留原件' WHERE asset=?",
      ).run(batch.items[0]);
      db.exec(`
        UPDATE assets SET original_size=NULL WHERE id='history-10000';
        UPDATE assets SET original_size=0 WHERE id='history-9999';
        UPDATE jobs SET outcome='transcoded' WHERE asset IN ('history-9999','history-9998','history-9997');
        INSERT INTO variants(id,asset,purpose,mime,size,verified)
          SELECT id,id,'main','image/webp',2048,id!='history-9997' FROM assets
          WHERE id IN ('history-9999','history-9998','history-9997');
        COMMIT;`);
    } finally {
      db.close();
    }
    const summary = await a("jobs?grouped=true");
    expect(summary.items).toEqual([]);
    expect(summary.groups).toMatchObject([
      {
        id: batch.id,
        title: "旅行相册",
        attention: 41,
        remaining: 41,
        total: 10041,
      },
    ]);
    expect(summary.incomplete).toBe(1);
    expect((await a("jobs")).groups).toEqual(summary.groups);
    const detail = await a("jobs?batch=" + batch.id + "&limit=500");
    expect(detail.items[0]).toMatchObject({
      state: "failed",
      original: 512,
      mainSize: null,
      outcome: null,
    });
    expect(detail.items[1]).toMatchObject({
      state: "waiting",
      original: 512,
      mainSize: null,
      outcome: null,
    });
    expect(detail.items[0].path).toMatch(/^旅行相册\/photo-/);
    const notices = await a("jobs?notices=true");
    expect(notices.groups).toEqual([]);
    expect(notices.notices).toBe(1);
    expect(notices.items).toMatchObject([{ id: "history-1", state: "done" }]);
    expect(
      (await a("imports?offset=0&missing_offset=40")).items[0],
    ).toMatchObject({
      id: pending.id,
      remaining: 41,
      missing: [{ name: "photo-40.png" }],
    });
    await page.goto(s.base);
    const requests = [];
    page.on("request", (r) => {
      if (/\/api\/(jobs|imports)\?/.test(r.url())) requests.push(r.url());
    });
    await page.getByRole("button", { name: "处理任务", exact: true }).click();
    const panel = page.locator(".task-panel");
    const click = (name) =>
      panel.getByRole("button", { name, exact: true }).click();
    await expect(panel.locator(".group-info")).toHaveCount(1);
    const tabs = panel.locator(".task-tabs");
    await expect(tabs).toHaveCSS("box-shadow", "none");
    await expect(tabs.locator('[aria-pressed="true"]')).toHaveText("当前任务");
    expect(requests.every((url) => url.includes("grouped=true"))).toBeTruthy();
    await panel.locator(".group-info").click();
    await expect(panel.locator(".job")).toHaveCount(20);
    await expect(panel.locator(".job-size")).toHaveText(
      Array(20).fill("原始 1 KB"),
    );
    await expect(panel.locator(".job").first().getByRole("note")).toHaveText(
      "输出验证失败",
    );
    await expect(panel.locator(".job .path").first()).toHaveText("旅行相册");
    await click("下一页");
    await click("下一页");
    await expect(panel.locator(".job")).toHaveCount(1);
    const review = page.getByRole("alertdialog");
    const cancel = review.getByRole("button", { name: "取消", exact: true });
    for (const action of ["放弃异常任务", "停止并放弃全部未完成任务"]) {
      await click(action);
      await expect(review).toHaveAccessibleName(action);
      await expect(review).toHaveAccessibleDescription(
        /旅行相册.*41 项.*无法撤销/,
      );
      await expect(cancel).toBeFocused();
      await expect(page.getByRole("dialog")).toHaveCount(0);
      await page.keyboard.press("Escape");
      await expect(review).toHaveCount(0);
      await expect(panel.locator(".job")).toHaveCount(1);
      await expect(
        panel.getByRole("button", { name: action, exact: true }),
      ).toBeFocused();
    }
    // Never reuse a rejected preview, even if the list is still on the same page.
    const response = Promise.withResolvers();
    let submissions = 0;
    await page.route("**/api/job-batches/*/discard", async (route) => {
      submissions++;
      await response.promise;
      await route.fulfill({
        status: 409,
        json: { message: "任务范围已变更，请重新确认" },
      });
    });
    await click("放弃异常任务");
    const submit = review.getByRole("button", { name: "永久删除" });
    try {
      await submit.dblclick();
      await expect(submit).toBeDisabled();
      await expect(cancel).toBeDisabled();
      await page.keyboard.press("Escape");
      await expect(review).toBeVisible();
    } finally {
      response.resolve();
    }
    await expect(review.getByRole("alert")).toContainText("任务范围已变更");
    expect(submissions).toBe(1);
    await expect(review.getByRole("button", { name: "永久删除" })).toHaveCount(
      0,
    );
    await review.getByRole("button", { name: "返回并刷新" }).click();
    await click("返回");
    await click("历史记录");
    await expect(panel.locator(".job")).toHaveCount(20);
    const sizes = panel.locator(".job-size");
    await expect(sizes.nth(0)).toHaveText("原始大小未知");
    await expect(sizes.nth(1).locator("span")).toHaveText([
      "原始 0 KB",
      "· 转码后 2 KB",
    ]);
    await expect(sizes.nth(2).locator("span")).toHaveText([
      "原始 1 KB",
      "· 转码后 2 KB",
    ]);
    await expect(sizes.nth(3)).toHaveText("原始 1 KB");
    await click("仅看提示");
    await expect(panel.locator(".job")).toHaveCount(1);
    await page.setViewportSize({ width: 320, height: 620 });
    const pendingTab = tabs.getByRole("button", { name: /待补传/ });
    await pendingTab.click();
    await expect(panel.locator(".resume")).toHaveCount(20);
    await expect(pendingTab).toHaveAttribute("aria-pressed", "true");
    await expect(pendingTab.locator("b")).toHaveText("1");
    expect(
      await pendingTab.evaluate((el) => getComputedStyle(el, "::after").height),
    ).toBe("2px");
    await expect(tabs.getByRole("button", { name: "刷新" })).toBeInViewport({
      ratio: 1,
    });
    await expect(panel.locator(".task-pages")).toBeInViewport();
    expect(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(
      true,
    );
    await click("下一页");
    await click("下一页");
    await expect(panel.locator(".resume")).toHaveCount(1);
    await click("放弃该批次");
    await expect(review).toContainText("已上传的临时文件");
    await expect(review).toContainText("41 项");
    await cancel.click();
    await expect(panel.locator(".resume")).toHaveCount(1);
    expect((await a("imports?offset=0")).total).toBe(1);
    await click("放弃该批次");
    await review.getByRole("button", { name: "放弃该批次" }).click();
    await expect(panel.getByText("没有待补传的文件")).toBeVisible();
    expect((await a("imports?offset=0")).total).toBe(0);
  } finally {
    await s.close();
  }
});

test("手机设置并发上限，任务概览只计算可执行项目", async ({ page }) => {
  const s = await server(4587),
    a = client(s.base);
  const login = { username: "operator", password: password() };
  try {
    await a("setup", { locale: "en-US", ...login, encrypted: false });
    await a("sessions", login);
    await page.request.post(s.base + "/api/sessions", {
      headers: { "x-yochacha": "1" },
      data: await loginBody(s.base, login),
    });
    await page.setViewportSize({ width: 320, height: 680 });
    await page.route("**/api/admin/resources", async (route) => {
      const response = await route.fetch();
      const json = await response.json();
      await route.fulfill({
        response,
        json: { ...json, waitingResources: 4, encoding: 4, pressure: false },
      });
    });
    await page.goto(s.base + "/settings");
    const mode = page.getByLabel("转码性能", { exact: true });
    await expect(mode).toContainText("自动");
    const resources = page.locator(".resources");
    await expect(resources).toContainText("已预留 / 转码预算");
    await expect(resources).toContainText("已占名额 / 当前上限");
    await expect(resources).toContainText("主进程常驻内存");
    await expect(
      resources.locator("div").filter({ hasText: "等待资源" }).locator("dd"),
    ).toHaveText("4");
    await expect(resources).not.toContainText("正在等待内存额度");
    await mode.click();
    await page.getByRole("option", { name: "高性能", exact: true }).click();
    await expect(resources).toContainText("80%");
    await mode.click();
    await page.getByRole("option", { name: "自定义", exact: true }).click();
    const cap = page.getByLabel("并发上限", { exact: true });
    await cap.fill("3");
    await page.getByRole("button", { name: "保存设置" }).click();
    await expect(page.getByText("已保存", { exact: true })).toBeVisible();
    await page.reload();
    await expect(cap).toHaveValue("3");
    expect(
      await page.evaluate(() => document.body.scrollWidth <= innerWidth),
    ).toBe(true);
    const batch = await a("imports", {
      processing: {},
      request: password(),
      items: Array.from({ length: 6 }, (_, i) => ({
        kind: "image",
        name: i + ".png",
      })),
    });
    const db = new DatabaseSync(join(s.data, "library.sqlite"));
    try {
      db.prepare(
        "UPDATE imports SET state='committed',expires=0 WHERE id=?",
      ).run(batch.id);
      db.prepare(
        "INSERT INTO jobs(asset,state,updated) SELECT id,CASE WHEN position<3 THEN 'done' WHEN position=3 THEN 'waiting' ELSE 'running' END,unixepoch()-30+position*5 FROM assets WHERE batch=?",
      ).run(batch.id);
    } finally {
      db.close();
    }
    await page.clock.install();
    await page.goto(s.base);
    await page.getByRole("button", { name: "打开导航" }).click();
    await page.getByRole("button", { name: "处理任务", exact: true }).click();
    const activity = page.locator(".task-activity");
    await expect(activity).toContainText("2 处理中");
    await expect(activity).toContainText("0 排队中");
    // Imported history alone is not evidence of recent publication in this process.
    await expect(activity).not.toContainText("项/分钟");
    await expect(activity).not.toContainText("预计剩余");
    let perMinute = 7.5;
    await page.route("**/api/jobs?*", async (route) => {
      const response = await route.fetch();
      const json = await response.json();
      const waiting = json.items.find((item) => item.state === "running");
      if (waiting)
        Object.assign(waiting, {
          stage: "waitingResources",
          memoryWait: { required: 1513, available: 1200 },
        });
      if (json.activity)
        Object.assign(json.activity, {
          encoding: 1,
          waitingResources: 1,
          perMinute,
          minutes: 2,
        });
      await route.fulfill({ response, json });
    });
    await page.locator(".task-tabs .icon").click();
    await expect(activity).toContainText("1 编码中");
    await expect(activity).toContainText("1 等待资源");
    await expect(activity).toContainText("项/分钟");
    await expect(activity).toContainText("预计剩余");
    await expect(activity).toContainText("7.5");
    // No job event while the same image is encoding. The rate must still age.
    perMinute = 4.5;
    await page.clock.fastForward(16_000);
    await expect(activity).toContainText("4.5");
    await page.locator(".group-info").click();
    await expect(page.locator(".job-size")).toHaveText(
      Array(3).fill("原始大小未知"),
    );
    await expect(
      page.getByText("等待内存，预计需要 1513 MiB，当前可分配 1200 MiB。"),
    ).toBeVisible();
    const progress = page.locator(".job").getByRole("progressbar").first();
    await expect(progress).toHaveAttribute("aria-valuenow", "0");
    const live = new DatabaseSync(join(s.data, "library.sqlite"));
    try {
      for (const value of [37, 100]) {
        live
          .prepare("UPDATE jobs SET progress=? WHERE state='running'")
          .run(value);
        await page.locator(".task-tabs .icon").click();
        await expect(progress).toHaveAttribute("aria-valuenow", String(value));
      }
    } finally {
      live.close();
    }

    expect(
      await page
        .getByRole("dialog")
        .evaluate((el) => el.scrollWidth <= el.clientWidth),
    ).toBe(true);
  } finally {
    await s.close();
  }
});
