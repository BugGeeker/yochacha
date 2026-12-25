import { DatabaseSync } from "node:sqlite";
import { pdf } from "../support/pdf.mjs";
import { test, expect } from "@playwright/test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, basename } from "node:path";
import {
  loginBody,
  server,
  client,
  password,
  fixture,
} from "../support/api.mjs";

test("FPK 成员开关、未授权提示、跨目录混选和后台任务", async ({ page }) => {
  const root = await mkdtemp(join(tmpdir(), "yo-picker-"));
  const original = process.env;
  process.env = {
    ...original,
    TRIM_APPDEST: root,
    YOCHACHA_FPK: "1",
    TRIM_API_TOKEN: "",
    TRIM_DATA_ACCESSIBLE_PATHS: "",
  };
  const s = await server(0);
  const login = { username: "curator", password: password() };
  const a = client(s.base);
  const button = (name) =>
    page.getByRole("button", { name, exact: true }).first();
  const signIn = async () => {
    await page.request.post(s.base + "/api/sessions", {
      headers: { "x-yochacha": "1" },
      data: await loginBody(s.base, login),
    });
    await page.goto(s.base);
  };
  try {
    await a("setup", { ...login, encrypted: false, locale: "zh-CN" });
    await a("sessions", login);
    await a("admin/users", { username: "guest", password: password() });
    await signIn();
    await page.goto(s.base + "/settings");
    await button("成员管理").click();
    const access = page.getByRole("checkbox", { name: "允许从 fnOS 导入" });
    await expect(access).not.toBeChecked();
    await access.click();
    await expect(access).toBeChecked();
    await access.click();
    await expect(
      page.getByRole("alertdialog", { name: "关闭 fnOS 导入权限" }),
    ).toBeVisible();
    await button("取消").click();
    await expect(access).toBeChecked();
    await expect
      .poll(
        async () =>
          (await a("admin/users")).items.find((u) => !u.admin).fnosImport,
      )
      .toBe(true);
    await access.click();
    await button("确认关闭").click();
    await expect(access).not.toBeChecked();
    await page.goto(s.base);
    await button("导入").click();
    await button("从 fnOS 导入").click();
    await expect(page.getByText("暂无已授权目录")).toBeVisible();
    await expect(page.getByText(/请在 fnOS 应用设置/)).toBeVisible();
    await page.goto("about:blank");
    const img = fixture();
    await mkdir(join(root, "[青]春"));
    await writeFile(join(root, "[青]春", "01.png"), img);
    await mkdir(join(root, "[青]春", "特报-集合"));
    await writeFile(join(root, "[青]春", "特报-集合", "02.png"), img);
    await writeFile(join(root, "cover.png"), img);
    await writeFile(join(root, "Book 01.pdf"), pdf(1));
    await writeFile(join(root, "Book 02.pdf"), pdf(1));
    process.env.TRIM_DATA_ACCESSIBLE_PATHS = root;
    await s.restart();
    await signIn();
    await button("导入").click();
    await button("从 fnOS 导入").click();
    await button(basename(root)).click();
    await page.setViewportSize({ width: 375, height: 740 });
    await page.getByRole("checkbox", { name: "[青]春" }).check();
    await button("[青]春").click();
    await page.getByRole("checkbox", { name: "01.png" }).check();
    await button(basename(root)).click();
    await page.getByRole("checkbox", { name: "cover.png" }).check();
    await expect(page.getByText(/已选 3 项/)).toBeVisible();
    for (const name of ["Book 01.pdf", "Book 02.pdf"])
      await page.getByRole("checkbox", { name }).check();
    await expect(page.locator(".picker")).toBeVisible();
    expect(
      await page
        .locator(".picker")
        .evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
    ).toBe(true);
    for (const [width, height] of [
      [320, 590],
      [812, 375],
      [768, 1024],
    ]) {
      await page.setViewportSize({ width, height });
      await expect(button("确认选择")).toBeInViewport({ ratio: 1 });
      expect(
        await page
          .locator(".picker")
          .evaluate(
            (el) =>
              el.scrollWidth <= el.clientWidth + 1 &&
              el.closest(".modal").scrollHeight <=
                el.closest(".modal").clientHeight + 1,
          ),
      ).toBe(true);
    }
    await page.setViewportSize({ width: 375, height: 740 });
    await button("确认选择").click();
    await expect(
      page.getByText(/原件共 .+。每次导入都会保存副本/),
    ).toBeVisible();
    const book = page.locator("details").filter({ hasText: "Book" });
    await book.locator("summary").click();
    await book.getByLabel("作品集名称").fill("Edited");
    await book.getByRole("button", { name: "移除" }).last().click();
    await expect(button("导入 4 项")).toBeEnabled({ timeout: 3000 });
    await expect(book.getByLabel("作品集名称")).toHaveValue("Edited");
    await page.route(
      "**/api/fnos/imports",
      (route) =>
        route.fulfill({
          status: 507,
          json: { code: "storage_full", message: "存储空间不足" },
        }),
      { times: 1 },
    );
    await button("导入 4 项").click();
    await expect(page.getByText(/空间不足，请少选文件/)).toBeInViewport({
      ratio: 1,
    });
    await button("导入 4 项").click();
    await expect(page.getByRole("dialog", { name: "导入作品" })).toHaveCount(0);
    await page.setViewportSize({ width: 1200, height: 840 });
    await button("处理任务").click();
    await expect(page.getByText("所有任务已完成")).toBeVisible();
    await button("历史记录").click();
    await expect(page.locator(".nas")).toHaveCount(0);
    await expect(page.locator(".task-panel .job")).toHaveCount(4);
    await button("fnOS导入记录").click();
    await expect(
      page.getByRole("dialog", { name: "fnOS导入记录" }),
    ).toBeVisible();
    await expect(page.locator(".task-panel .job, .task-tabs")).toHaveCount(0);
    await expect(page.locator(".nas article")).toHaveCount(1);
    await expect(page.locator(".nas")).toContainText("已完成 4 项");
    await expect(page.locator(".nas")).not.toContainText("已提交");
    await expect(
      page.locator(".nas .history-toggle, .nas progress"),
    ).toHaveCount(0);
    await button("返回").click();
    await expect(button("历史记录")).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator(".task-panel .job")).toHaveCount(4);
    const spring = (await a("collections")).items.find((c) => c.title === "春");
    expect(spring.author).toBe("青");
    expect((await a("collections/" + spring.id)).items).toHaveLength(2);
    const books = (await a("gallery?view=assets&format=pdf")).items;
    expect(books.map((v) => v.title)).toEqual(["Book 01"]);
    expect((await a("collections")).items.map((v) => v.title)).toContain(
      "Edited",
    );
  } finally {
    process.env = original;
    await s.close();
    await rm(root, { recursive: true, force: true });
  }
});

test("fnOS导入记录独立分页，返回保留文件页和提示筛选", async ({ page }) => {
  const root = await mkdtemp(join(tmpdir(), "yo-history-"));
  const old = process.env;
  process.env = {
    ...old,
    YOCHACHA_FPK: "1",
    TRIM_APPDEST: root,
    TRIM_API_TOKEN: "",
    TRIM_DATA_ACCESSIBLE_PATHS: root,
  };
  const s = await server(0);
  const login = { username: "admin", password: password() };
  const button = (name) => page.getByRole("button", { name, exact: true });
  const panel = page.locator(".task-panel");
  const files = panel.locator(".job");
  const tasks = panel.locator(".nas article");
  const pager = panel.locator(".task-pages");
  page.setDefaultTimeout(8000);
  const shot = async (name) => {
    if (process.env.YO_LAYOUT)
      await page.screenshot({
        path: join(process.env.YO_LAYOUT, name + ".png"),
      });
  };
  const requests = [];
  page.on("request", (r) => {
    const url = new URL(r.url());
    if (
      url.pathname === "/api/fnos/imports" &&
      url.searchParams.get("history") === "true"
    )
      requests.push(url.searchParams.get("offset"));
  });
  let db;
  try {
    await client(s.base)("setup", {
      ...login,
      encrypted: false,
      locale: "zh-CN",
    });
    await page.request.post(s.base + "/api/sessions", {
      headers: { "x-yochacha": "1" },
      data: await loginBody(s.base, login),
    });
    db = new DatabaseSync(join(s.data, "library.sqlite"));
    db.exec(`PRAGMA busy_timeout=5000; BEGIN IMMEDIATE;
      INSERT INTO imports(id,owner,request,created,state,title)
        SELECT 'files',id,'upload',1,'committed','旅行' FROM users UNION ALL
        SELECT 'other',id,'upload2',2,'committed','旅行' FROM users;
      WITH RECURSIVE seq(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM seq WHERE n<43)
      INSERT INTO assets(id,owner,batch,name,path,title,kind,grouping,position,created,original_size)
        SELECT 'f'||n,id,CASE WHEN n>39 THEN 'other' ELSE 'files' END,n||'.jpg','旅行/'||n||'.jpg',n||'.jpg','image','',n,n,1024*(n+4) FROM users CROSS JOIN seq;
      INSERT INTO jobs(asset,state,updated,notice,outcome)
        SELECT id,'done',position,CASE WHEN position=1 THEN '保留原件' END,'transcoded' FROM assets;
      INSERT INTO variants(id,asset,purpose,mime,size,verified)
        SELECT id,id,'main','image/avif',512*position,1 FROM assets;
      COMMIT;`);
    await page.setViewportSize({ width: 375, height: 740 });
    await page.goto(s.base);
    await button("打开导航").click();
    await button("处理任务").click();
    await button("历史记录").click();
    await expect(pager).toContainText("1–20 / 43");
    await expect(files.locator("text=已完成")).toHaveCount(0);
    await expect(panel.locator(".history-folder")).toHaveText(["旅行", "旅行"]);
    await expect(files.first()).toContainText("AVIF");
    await expect(files.nth(1)).toHaveAttribute("aria-label", "旅行/42.jpg");
    await shot("job-history");
    await button("下一页").click();
    await expect(pager).toContainText("21–40 / 43");
    await expect(files).toHaveCount(20);
    await expect(panel.locator(".history-folder")).toHaveText(["旅行"]);
    const scroll = panel.locator(".task-scroll");
    await scroll.evaluate((el) => el.scrollTo(0, 120));
    expect(requests).toEqual([]);
    await button("fnOS导入记录").click();
    await expect(panel).toContainText("暂无导入记录");
    await expect(pager).toHaveCount(0);
    db.exec(`BEGIN IMMEDIATE;
      WITH RECURSIVE seq(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM seq WHERE n<21)
      INSERT INTO fnos_tasks(id,owner,request,created,expires,state,total,error) SELECT 't'||n,id,'r'||n,unixepoch()-n*3600,0,'cancelled',1,NULL FROM users CROSS JOIN seq;
      UPDATE fnos_tasks SET state='done',total=3 WHERE id='t1';
      UPDATE fnos_tasks SET total=3 WHERE id='t2';
      INSERT INTO imports(id,owner,request,created,state,title,fnos_task)
        SELECT 'a',id,'qa1',1,'committed','旅行','t1' FROM users UNION ALL
        SELECT 'b',id,'qa2',2,'committed','旅行','t1' FROM users UNION ALL
        SELECT 'c',id,'qa3',3,'committed','相册','t2' FROM users;
      UPDATE assets SET batch=CASE WHEN position<3 THEN 'a' WHEN position=3 THEN 'b' ELSE 'c' END WHERE position<=4;
      INSERT INTO fnos_items(asset,task,ordinal,root,path,stamp,submitted)
        SELECT a.id,i.fnos_task,a.position-1,'','','',1 FROM assets a JOIN imports i ON a.batch=i.id WHERE i.fnos_task IS NOT NULL;
      COMMIT;`);
    await button("刷新").click();
    await expect(tasks).toHaveCount(20);
    await expect(pager).toBeInViewport();
    await expect(pager).toContainText("第 1 页");
    await expect(tasks.first()).toContainText("已完成 3 项");
    await expect(tasks.nth(1)).toContainText("已取消 · 已完成 1 / 3");
    await expect(tasks.nth(2)).toContainText("已取消 · 1 项");
    await expect(tasks.locator("progress")).toHaveCount(0);
    await tasks
      .first()
      .getByRole("button", { name: /导入批次/ })
      .click();
    await expect(tasks.first().locator(".batch")).toHaveCount(2);
    await expect(tasks.first().locator(".batch").first()).toContainText(
      "第 1 批",
    );
    await shot("fnos-history");
    await expect(files).toHaveCount(0);
    await expect(button("仅看提示")).toHaveCount(0);
    await button("下一页").click();
    await expect(tasks).toHaveCount(1);
    await expect(pager).toContainText("第 2 页");
    await expect(button("下一页")).toBeDisabled();
    await button("刷新").click();
    await expect.poll(() => requests).toEqual(["0", "0", "20", "20"]);
    await page.goBack();
    await expect(pager).toContainText("21–40 / 43");
    await expect(scroll).toHaveJSProperty("scrollTop", 120);
    await expect(files).toHaveCount(20);
    await button("仅看提示").click();
    await expect(files).toHaveCount(1);
    await button("fnOS导入记录").click();
    await expect(tasks).toHaveCount(20);
    await button("返回").click();
    await expect(files).toHaveCount(1);
    await expect(button("全部")).toHaveAttribute("aria-pressed", "true");
    await button("fnOS导入记录").click();
    await page
      .getByRole("dialog")
      .getByRole("button", { name: "关闭", exact: true })
      .click();
    await expect(panel).toHaveCount(0);
    await expect(page).toHaveURL(s.base + "/");
  } finally {
    db?.close();
    process.env = old;
    await s.close();
    await rm(root, { recursive: true, force: true });
  }
});

test("fnOS 同名任务按 ID 展开，区分数据库中断和处理授权", async ({ page }) => {
  const root = await mkdtemp(join(tmpdir(), "yo-progress-"));
  const old = process.env;
  process.env = {
    ...old,
    YOCHACHA_FPK: "1",
    TRIM_APPDEST: root,
    TRIM_API_TOKEN: "",
    TRIM_DATA_ACCESSIBLE_PATHS: root,
  };
  const s = await server(0);
  const login = { username: "admin", password: password() };
  const a = client(s.base);
  let db;
  try {
    await a("setup", { ...login, locale: "zh-CN", encrypted: false });
    await a("sessions", login);
    const guest = { username: "guest", password: password() };
    await a("admin/users", guest);
    const user = (await a("admin/users")).items.find((u) => !u.admin);
    const setPermission = (enabled) =>
      a(
        "admin/users/" + user.id + "/fnos-import",
        { enabled, username: guest.username },
        "PUT",
      );
    await setPermission(true);
    const member = client(s.base);
    await member("sessions", guest);
    guest.password = password();
    await member("me/password", { password: guest.password });
    await page.request.post(s.base + "/api/sessions", {
      headers: { "x-yochacha": "1" },
      data: await loginBody(s.base, guest),
    });
    db = new DatabaseSync(join(s.data, "library.sqlite"));
    db.exec(`PRAGMA busy_timeout=5000; BEGIN IMMEDIATE;
    INSERT INTO fnos_tasks(id,owner,request,created,expires,state,total,error) SELECT 'first',id,'r1',2,unixepoch()+3600,'waiting',9258,'数据库操作失败' FROM users WHERE admin=0;
    INSERT INTO fnos_tasks(id,owner,request,created,expires,state,total,error) SELECT 'second',id,'r2',1,unixepoch()+3600,'paused',1,NULL FROM users WHERE admin=0;
    INSERT INTO imports(id,owner,request,created,state,fnos_task,title)
      SELECT 'first-a',owner,'a',1,'committed',id,'album' FROM fnos_tasks WHERE id='first';
    INSERT INTO imports(id,owner,request,created,state,fnos_task,title)
      SELECT id||'-b',owner,id,2,'open',id,'album' FROM fnos_tasks;
    WITH RECURSIVE seq(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM seq WHERE n<9258)
      INSERT INTO assets(id,owner,batch,name,title,kind,grouping,position,created,original_size)
      SELECT 'v'||n,owner,CASE WHEN n<=5000 THEN 'first-a' ELSE 'first-b' END,'video.mp4','Video','video','',n,1,CASE WHEN n<=7143 THEN 10 END FROM seq CROSS JOIN fnos_tasks WHERE id='first';
    INSERT INTO assets(id,owner,batch,name,title,kind,grouping,position,created)
      SELECT 'other',owner,'second-b','video.mp4','Video','video','',1,1 FROM fnos_tasks WHERE id='second';
    INSERT INTO fnos_items(asset,task,ordinal,root,path,stamp,submitted)
      SELECT a.id,i.fnos_task,a.position-1,'','','',i.state='committed' FROM assets a JOIN imports i ON i.id=a.batch;
    INSERT INTO jobs(asset,state,updated)
      SELECT id,CASE WHEN position<=1367 THEN 'done' ELSE 'waiting' END,1 FROM assets WHERE batch='first-a';
    COMMIT;`);
    await page.goto(s.base);
    await page
      .getByRole("button", { name: "处理任务", exact: true })
      .first()
      .click();
    await page.setViewportSize({ width: 375, height: 740 });
    const rows = page.locator(".nas article");
    await expect(rows).toHaveCount(2);
    await expect(page.locator(".batch-row")).toHaveCount(0);
    const t = rows.first();
    for (const text of [
      "导入中断",
      "数据库操作失败",
      "已完成 1,367 / 9,258",
      "14.8%",
      "已复制待提交 2,143",
      "待开始 2,115",
      "等待处理授权 3,633",
    ])
      await expect(t).toContainText(text);
    await expect(t.getByText("等待授权", { exact: true })).toHaveCount(0);
    await expect(rows.last()).toContainText("导入已暂停");
    await t.getByRole("button", { name: /导入批次/ }).click();
    await expect(t.locator(".batch")).toHaveCount(2);
    expect(await t.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(
      true,
    );
    await t.getByRole("button", { name: "处理详情" }).click();
    await expect(
      page.getByRole("button", { name: "重新授权此批次" }),
    ).toBeVisible();
    await page
      .getByRole("button", { name: "返回", exact: true })
      .first()
      .click();
    const cancel = t.getByRole("button", { name: "取消导入", exact: true });
    const review = page.getByRole("alertdialog");
    await t.getByRole("button", { name: "停止并放弃全部未完成任务" }).click();
    await expect(review).toContainText("NAS 原件和已完成的作品会保留");
    await review.getByRole("button", { name: "取消", exact: true }).click();
    await cancel.click();
    await expect(review).toContainText("已提交的文件会继续处理");
    expect(db.prepare("SELECT count(*) n FROM assets").get().n).toBe(9259);
    await review.getByRole("button", { name: "取消导入" }).click();
    await expect(t).toContainText("已取消");
    expect(db.prepare("SELECT count(*) n FROM assets").get().n).toBe(5001);
    expect(db.prepare("SELECT count(*) n FROM jobs").get().n).toBe(5000);
    await expect(rows.last()).toContainText("导入已暂停");
    // Revoke while the task panel is open. The committed jobs must still
    // be available through the ordinary batch list, without a page reload.
    await setPermission(false);
    await expect(rows).toHaveCount(0);
    await expect(page.locator(".batch-row")).toHaveCount(1);
    await page.locator(".batch-row").click();
    await expect(
      page.getByRole("button", { name: "重新授权此批次" }),
    ).toBeVisible();
  } finally {
    db?.close();
    process.env = old;
    await s.close();
    await rm(root, { recursive: true, force: true });
  }
});
