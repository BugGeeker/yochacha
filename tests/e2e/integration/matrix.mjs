import {
  activeJobs,
  server,
  client,
  password,
  importFile,
  submitFile,
  fixture,
} from "../support/api.mjs";
import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
import { randomUUID, randomBytes } from "node:crypto";
import { join } from "node:path";
import { readFile, writeFile } from "node:fs/promises";
const s = await server(4495);
const a = client(s.base),
  b = client(s.base),
  c = client(s.base),
  other = client(s.base);
const owner = { username: "userA", password: password() };
const loginB = { username: "userB", password: password() },
  loginC = { username: "userC", password: password() };
try {
  async function missing(language, cookie) {
    const response = await fetch(s.base + "/api/not-found", {
      headers: {
        ...(language ? { "accept-language": language } : {}),
        ...(cookie ? { cookie } : {}),
      },
    });
    assert.equal(response.status, 404);
    return [
      response.headers.get("content-language"),
      (await response.json()).message,
    ];
  }
  await Promise.all(
    [
      [undefined, "en-US", "Content unavailable"],
      ["de-DE", "en-US", "Content unavailable"],
      ["zh-CN", "zh-CN", "内容不可用"],
      ["zh-Hant-HK", "zh-TW", "內容無法使用"],
      ["ja-JP", "ja-JP", "利用できません"],
      ["ko-KR", "ko-KR", "콘텐츠를 사용할 수 없습니다"],
    ].map(async ([hint, language, expected]) =>
      assert.deepEqual(await missing(hint), [language, expected]),
    ),
  );
  for (const [locale, message] of [
    ["zh-CN", "请求参数无效"],
    ["zh-TW", "請求參數無效"],
    ["en-US", "Invalid request parameters."],
    ["ja-JP", "リクエストのパラメーターが無効です。"],
    ["ko-KR", "요청 매개변수가 올바르지 않습니다."],
  ]) {
    const rejected = await fetch(s.base + "/api/setup", {
      method: "POST",
      headers: {
        "x-yochacha": "1",
        "content-type": "application/json",
        "accept-language": locale,
      },
      body: "{",
    });
    assert.equal(rejected.status, 400);
    assert.equal(rejected.headers.get("content-language"), locale);
    const error = await rejected.json();
    assert.equal(error.code, "invalid");
    assert.equal(error.message, message);
    assert.ok(error.requestId);
  }
  await a("setup", { ...owner, encrypted: true }, "POST", 422);
  const params = { ...owner, encrypted: true, locale: "en-US" };
  const race = await Promise.all(
    [0, 1].map(() =>
      fetch(s.base + "/api/setup", {
        method: "POST",
        headers: { "x-yochacha": "1", "content-type": "application/json" },
        body: JSON.stringify(params),
      }),
    ),
  );
  assert.deepEqual(race.map((r) => r.status).sort(), [200, 409]);
  await a("setup", params, "POST", 409);
  await a("sessions", owner);
  const backup = await a("vault/setup", owner);
  await a("vault/verify-recovery", backup);
  await a(
    "vault/recover",
    { ...owner, recovery: randomBytes(32).toString("base64url") },
    "POST",
    400,
  );
  await other("sessions", owner);
  for (const [r, user] of [
    [b, loginB],
    [c, loginC],
  ]) {
    await a("admin/users", user);
    await r("sessions", user);
    const old = { ...user };
    user.password = password();
    await r("me/password", { password: user.password });
    await r("sessions", old, "POST", 400);
    await r("sessions", user);
    await r("vault/verify-recovery", await r("vault/setup", user));
  }
  const incomplete = {
    processing: {},
    request: randomUUID(),
    items: [{ name: "半成品.png", group: "", kind: "image" }],
  };
  const batch = await a("imports", incomplete);
  assert.deepEqual(await a("imports", incomplete), batch);
  await a("imports/" + batch.id + "/commit", {}, "POST", 409);
  assert.equal((await a("gallery")).items.length, 0);
  assert.equal((await a("imports")).items.length, 1);
  await a("imports/" + batch.id, undefined, "DELETE");
  assert.equal((await a("imports")).items.length, 0);
  const cid = (await a("collections", { title: "留白" })).id;
  const cp = "collections/" + cid;
  const share = await a(cp + "/shares", { username: loginB.username });
  const grant = "?grant=" + share.id;
  await a("admin/settings", { hours: 3, encrypted: true }, "PATCH");
  const img = fixture();
  const id = await importFile(a, img, "第一张.png", "existing:" + cid);
  const path = "assets/" + id;
  const job = (await a("jobs?history=true")).items[0];
  assert(Math.abs(job.expires - Date.now() / 1000 - 10800) < 10);
  await a("admin/settings", { hours: 1, encrypted: true }, "PATCH");
  assert.equal((await a("jobs?history=true")).items[0].expires, job.expires);
  await a(path + "/tags", { tags: ["私有标签"] }, "PUT");
  await a(
    cp,
    { title: "留白", cover: id, revision: (await a(cp)).revision },
    "PATCH",
  );
  assert.equal((await b("shared")).items[0].cover, id);
  assert.equal((await c("shared")).items.length, 0);
  assert.equal((await b("gallery?query=第一张")).items.length, 0);
  assert.deepEqual((await b(cp + "/items" + grant)).items[0].tags, []);
  await c(cp + "/items" + grant, undefined, "GET", 404);
  await b(path, { title: "改名" }, "PATCH", 404);
  const original = await b(path + "/playback" + grant);
  const file = path + "/variants/" + original.id;
  await c(file + grant, undefined, "GET", 404);
  assert(
    (
      await b(file + grant, undefined, "GET", 206, { range: "bytes=-37" })
    ).equals(img.subarray(-37)),
  );
  assert(
    (
      await b(file + grant, undefined, "GET", 206, { range: "bytes=30-" })
    ).equals(img.subarray(30)),
  );
  assert(
    (
      await b(file + grant, undefined, "GET", 200, { range: "bytes=0-1,3-4" })
    ).equals(img),
  );
  await b(file + grant, undefined, "GET", 416, {
    range: "bytes=" + img.length + "-",
  });
  assert.equal((await b(file + grant, undefined, "HEAD")).length, 0);
  const second =
    "collections/" + (await a("collections", { title: "第二辑" })).id;
  await a(second + "/items", { revision: 0, items: [id] }, "PUT");
  const share2 = await a(second + "/shares", { username: loginB.username });
  const grant2 = "?grant=" + share2.id;
  const { revision } = await a(cp);
  await a(cp + "/items", { revision, items: [] }, "PUT");
  await b(file + grant, undefined, "GET", 404);
  assert((await b(file + grant2)).equals(img));
  const memberId = (await b("status")).user.id;
  const renamed = "光影";
  await b(
    "me/username",
    { username: renamed, currentPassword: loginB.password },
    "PATCH",
  );
  await b(file + grant2, undefined, "GET", 401);
  loginB.username = renamed;
  assert.equal((await b("sessions", loginB)).id, memberId);
  assert.equal((await a(second + "/shares")).items[0].username, renamed);
  assert((await b(file + grant2)).equals(img));
  const personal = await importFile(b, img, "独立.png", "");
  await a("assets/" + personal + "/playback", undefined, "GET", 404);
  const waiting = await submitFile(
    a,
    fixture(true),
    "waiting.mp4",
    "",
    "video",
    { video: { format: "av1" } },
  );
  const unfinished = (await activeJobs(a)).find((j) => j.id === waiting);
  await a("vault/lock", {});
  await other("gallery", undefined, "GET", 401);
  await a("sessions", owner);
  assert.equal(
    (await activeJobs(a)).find((x) => x.id === waiting).state,
    "waiting",
  );
  const reauthorize = "job-batches/" + unfinished.batch + "/reauthorize";
  assert.equal((await b("jobs?batch=" + unfinished.batch)).total, 0);
  await b(reauthorize, {}, "POST", 409);
  await b("jobs/" + waiting + "/retry", {}, "POST", 404);
  await a(reauthorize, {});
  await s.restart();
  await b("sessions", loginB);
  await b(path + "/playback" + grant2);
  await a("sessions", owner);
  assert.equal(
    (await activeJobs(a)).find((x) => x.id === waiting).state,
    "waiting",
  );
  await b("jobs/" + waiting, undefined, "DELETE", 404);
  await a(second + "/shares/" + share2.id, undefined, "DELETE");
  await b(file + grant2, undefined, "GET", 404);
  const created = await a(second + "/shares", { username: loginB.username });
  assert.notEqual(created.id, share2.id);
  await b(file + grant2, undefined, "GET", 404);
  const disk = join(s.data, "objects", original.id.replaceAll("-", ""));
  const bytes = await readFile(disk);
  bytes[bytes.length - 1] ^= 1;
  await writeFile(disk, bytes);
  await a(file, undefined, "GET", 500);
  console.log(
    "PASS concurrent setup, failed recovery, first password, incomplete batch, grant duration, 3 accounts, 2 grants, cover, tags, HEAD/Range, lock, reauthorize, restart, stale grant, damaged footer",
  );
} finally {
  await s.close();
}
