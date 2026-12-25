import { expect, test } from "@playwright/test";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import {
  loginBody,
  client,
  fixture,
  submitFile,
  password,
  server,
} from "../support/api.mjs";

test("五种语言读取同一条历史提示和中断的备份，保留用户标题", async ({
  page,
}) => {
  const s = await server(0),
    a = client(s.base);
  const login = { username: "curator", password: password() };
  try {
    await a("setup", { ...login, encrypted: false, locale: "en-US" });
    await a("sessions", login);
    const owner = (await a("status")).user.id;
    const asset = await submitFile(a, fixture(), "photo.png", "", "image", {});
    await expect
      .poll(async () => (await a("jobs?history=true")).items[0]?.id)
      .toBe(asset);
    await a("assets/" + asset, { title: "保存" }, "PATCH");
    // Simulate an older library and a backup interrupted by a restart.
    await s.stop();
    const db = new DatabaseSync(join(s.data, "library.sqlite"));
    db.prepare("UPDATE jobs SET outcome=NULL,notice=? WHERE asset=?").run(
      "无法安全转换 AVIF，已保留原文件",
      asset,
    );
    for (const [index, outcome] of [
      "transcoded",
      "resized",
      "reencoded",
      "kept",
    ].entries()) {
      db.prepare(
        `INSERT INTO assets(id,owner,batch,name,title,kind,grouping,position,created,original_size)
        SELECT ?,owner,batch,name,?,kind,grouping,?,created,9017754 FROM assets WHERE id=?`,
      ).run(outcome, outcome, index + 1, asset);
      db.prepare(
        "INSERT INTO jobs(asset,state,updated,outcome) VALUES(?,'done',?,?)",
      ).run(outcome, 10 - index, outcome);
      db.prepare(
        "INSERT INTO variants(id,asset,purpose,mime,size,verified) VALUES(?,?,'main','image/webp',?,1)",
      ).run(outcome, outcome, outcome === "kept" ? 9017754 : 2411725);
    }
    db.close();
    const control = new DatabaseSync(
      join(s.data, "transfers", "control.sqlite"),
    );
    control
      .prepare(
        "INSERT INTO tasks(id,library,owner,kind,phase,updated) VALUES(?,'base',?,'browser','packing',unixepoch())",
      )
      .run(password(), owner);
    control.close();
    await s.restart();
    const headers = { "x-yochacha": "1" };
    await page.request.post(s.base + "/api/sessions", {
      headers,
      data: await loginBody(s.base, login),
    });
    const labels = {
      "zh-CN": ["原始", "入库后", "转码后", "缩放后", "重编码后", "已保留原件"],
      "zh-TW": [
        "原始",
        "匯入後",
        "轉碼後",
        "縮放後",
        "重新編碼後",
        "已保留原始檔",
      ],
      "en-US": [
        "Source",
        "Imported",
        "Transcoded",
        "Resized",
        "Re-encoded",
        "Original kept",
      ],
      "ja-JP": [
        "元ファイル",
        "取り込み後",
        "変換後",
        "サイズ変更後",
        "再エンコード後",
        "元ファイルを保持",
      ],
      "ko-KR": [
        "원본",
        "가져온 후",
        "변환 후",
        "크기 조정 후",
        "재인코딩 후",
        "원본 보관됨",
      ],
    };
    for (const [locale, jobs, history, notice, backup, error] of [
      [
        "zh-CN",
        "处理任务",
        "历史记录",
        "无法安全转换 AVIF，已保留原文件",
        "备份与恢复",
        "服务中断，请重试",
      ],
      [
        "zh-TW",
        "處理工作",
        "歷史記錄",
        "無法安全轉換 AVIF，已保留原始檔",
        "備份與還原",
        "服務中斷，請重試",
      ],
      [
        "en-US",
        "Processing tasks",
        "History",
        "AVIF conversion was unsafe. The original was kept.",
        "Backup & restore",
        "The service was interrupted. Try again.",
      ],
      [
        "ja-JP",
        "処理タスク",
        "履歴",
        "AVIF を安全に変換できなかったため、元ファイルを保持しました。",
        "バックアップと復元",
        "サービスが中断されました。もう一度お試しください。",
      ],
      [
        "ko-KR",
        "처리 작업",
        "기록",
        "AVIF를 안전하게 변환할 수 없어 원본을 보관했습니다.",
        "백업 및 복원",
        "서비스가 중단되었습니다. 다시 시도하세요.",
      ],
    ]) {
      const saved = await page.request.patch(s.base + "/api/me/language", {
        headers,
        data: { locale },
      });
      expect(saved.ok()).toBeTruthy();
      const response = await page.request.get(
        s.base + "/api/jobs?history=true",
      );
      expect(response.headers()["content-language"]).toBe(locale);
      expect((await response.json()).items[0]).toMatchObject({
        notice,
        title: "保存",
        state: "done",
      });
      const tasks = await page.request.get(s.base + "/api/admin/backups");
      expect(tasks.headers()["content-language"]).toBe(locale);
      expect((await tasks.json()).items[0]).toMatchObject({
        phase: "failed",
        error,
      });
      await page.goto(s.base);
      await expect(page.locator("html")).toHaveAttribute("lang", locale);
      await page.getByRole("button", { name: jobs, exact: true }).click();
      await page.getByRole("button", { name: history, exact: true }).click();
      await expect(page.locator(".job strong").first()).toHaveText("保存");
      const [original, imported, converted, resized, reencoded, kept] =
        labels[locale];
      const sizes = page.locator(".job-size");
      await expect(sizes.first()).toContainText(imported);
      for (const [i, label] of [
        converted,
        resized,
        reencoded,
        kept,
      ].entries()) {
        await expect(sizes.nth(i + 1).locator("span")).toHaveText([
          original + " 8.6 MB",
          "· " + label + (label === kept ? "" : " 2.3 MB"),
        ]);
      }
      const viewport = page.viewportSize();
      await page.setViewportSize({ width: 320, height: 660 });
      expect(
        await sizes.evaluateAll((rows) =>
          rows.every((row) => row.scrollWidth <= row.clientWidth),
        ),
      ).toBe(true);
      await page.setViewportSize(viewport);
      await expect(page.locator(".job").getByRole("note")).toHaveText(notice);
      await page.goto(s.base + "/settings");
      await page.setViewportSize({ width: 320, height: 660 });
      const report = page.locator(".resources");
      await expect(report.locator("dl")).toBeVisible();
      expect(
        await report.evaluate(
          (el) =>
            el.scrollWidth <= el.clientWidth &&
            el.getBoundingClientRect().right <= innerWidth,
        ),
      ).toBe(true);
      await page.setViewportSize(viewport);
      await page.getByRole("button", { name: backup, exact: true }).click();
      await expect(page.locator(".task-row").getByRole("note")).toHaveText(
        error,
      );
    }
  } finally {
    await s.close();
  }
});
