import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  client,
  server,
  password,
  published,
  publishedBatch,
} from "../support/api.mjs";
import { pdf } from "../support/pdf.mjs";
async function run(encrypted) {
  const s = await server(0, process.env.YO_TEST_START);
  try {
    const a = client(s.base),
      b = client(s.base);
    const login = { username: "owner", password: password() },
      guest = { username: "guest", password: password() };
    await a("setup", { ...login, locale: "zh-CN", encrypted });
    await a("sessions", login);
    async function vault(req, user) {
      if (encrypted) {
        const { recovery } = await req("vault/setup", user);
        await req("vault/verify-recovery", { recovery });
      }
    }
    await vault(a, login);
    const data = pdf(6, 1200000);
    const category = await a("categories", {
      name: "Annual",
      presentation: "periodical",
    });
    const upload = async (items) => {
      const batch = await a("imports", {
        request: password(),
        processing: {},
        items: items.map((item) => ({
          name: "Volume.pdf",
          kind: "pdf",
          ...item,
        })),
      });
      for (const id of batch.items)
        await a("imports/" + batch.id + "/items/" + id, data, "PUT");
      return batch;
    };
    const batch = await upload([
      { group: "new:Volumes", catalog: { albumCategory: "comic", edition: 1 } },
      {
        group: "new:Volumes",
        catalog: {
          albumCategory: "comic",
          category: category.id,
          cover: true,
          edition: 2,
        },
      },
      { catalog: { title: "Single" } },
    ]);
    const commit = (batch) => "imports/" + batch.id + "/commit";
    await a(commit(batch), {});
    await publishedBatch(a, batch);
    const [one, two, three] = batch.items;
    const list = async (category) =>
      (await a("gallery?view=assets&format=pdf&category=" + category)).items;
    assert.deepEqual(
      (await list("comic")).map((v) => v.id),
      [one],
    );
    assert.deepEqual(
      (await list(category.id)).map((v) => v.id),
      [two],
    );
    assert.deepEqual(
      (await list("none")).map((v) => v.id),
      [three],
    );
    const c = (await a("collections")).items[0];
    const path = "collections/" + c.id;
    const detail = await a(path);
    assert.equal(detail.cover, two);
    assert.equal(detail.items[0].pdfPages, 6);
    assert.ok(detail.items[0].thumbnail);
    const pos = "assets/" + one + "/reading-position";
    const p = await a(pos);
    const stream = "assets/" + one + "/variants/" + p.version;
    assert.deepEqual(
      await a(stream, undefined, "GET", 206, { range: "bytes=10-299" }),
      data.subarray(10, 300),
    );
    assert.deepEqual(await a(stream), data);
    const saved = await a(
      pos,
      { ...p, page: 5, fraction: 0.25, rtl: true },
      "PUT",
    );
    assert.deepEqual(await a(pos), saved);
    await a(pos, p, "PUT", 409);
    await a(pos, { ...saved, page: 7 }, "PUT", 400);
    await a("admin/users", guest);
    await b("sessions", guest);
    guest.password = password();
    await b("me/password", { password: guest.password });
    await b("sessions", guest);
    await vault(b, guest);
    const share = await a(path + "/shares", { username: guest.username });
    const grant = "?grant=" + share.id;
    assert.equal((await b(pos + grant)).page, 1);
    await b(pos + grant, { ...p, page: 3 }, "PUT");
    assert.equal((await a(pos)).page, 5);
    const missing = await upload([{ group: "existing:" + c.id }]);
    await a(commit(missing), {}, "POST", 409);
    const audience = (await a("collections")).items[0].audience;
    const attach = { title: "Pending", collection: c.id };
    await a("assets/" + three, attach, "PATCH", 409);
    assert.equal(
      (await list("none")).find((v) => v.id === three)?.title,
      "Single",
    );
    await a(
      path + "/items",
      { revision: (await a(path)).revision, items: [one, two, three] },
      "PUT",
      409,
    );
    const extra = await upload([
      { group: "existing:" + c.id, catalog: { audience } },
    ]);
    await a(commit(extra), {});
    await publishedBatch(a, extra);
    const stale = await upload([
      { group: "existing:" + c.id, catalog: { audience } },
    ]);
    await a(path + "/shares/" + share.id, undefined, "DELETE");
    await a(commit(stale), {}, "POST", 409);
    await b(pos + grant, undefined, "GET", 404);
    await b(stream + grant, undefined, "GET", 404);
    await b(
      "categories/" + category.id,
      { name: "Private", presentation: "photo" },
      "PUT",
      404,
    );
    assert.equal(
      (
        await a(
          "categories/" + category.id,
          { name: "Annual 2", presentation: "book" },
          "PUT",
        )
      ).presentation,
      "book",
    );
    assert.equal((await list(category.id))[0].id, two);
    await a("categories/" + category.id, undefined, "DELETE");
    assert.equal((await list("comic")).length, 3);
    const issues = await upload(
      [2024, 2026, 2025].map((publicationYear) => ({
        name: "Review-" + publicationYear + ".PDF",
        group: "new:Review",
        catalog: { publicationYear, edition: 1, albumCategory: "periodical" },
      })),
    );
    await a(commit(issues), {});
    await publishedBatch(a, issues);
    const pid = (await a("collections")).items.find(
      (c) => c.title === "Review",
    ).id;
    const journal = "collections/" + pid;
    // Detach two issues and append them back in the opposite order.
    // The periodical's presentation must still drive detail, ZIP and paging.
    const organize = async (request) => {
      const { previewToken } = await a("collections/organize/preview", request);
      return a("collections/organize/commit", {
        operationId: password(),
        request,
        previewToken,
      });
    };
    const separated = await organize({
      kind: "split",
      sourceId: pid,
      assetIds: [issues.items[0], issues.items[1]],
      newCollection: { title: "Draft" },
      keepSource: false,
    });
    assert.deepEqual(
      (await a("collections/" + separated.targetId)).items.map(
        (item) => item.publicationYear,
      ),
      [2026, 2024],
    );
    await organize({
      kind: "merge",
      sourceIds: [separated.targetId],
      targetId: pid,
    });
    assert.deepEqual(
      (await a(journal)).items.map((item) => item.publicationYear),
      [2026, 2025, 2024],
    );
    const downloads = journal + "/downloads";
    const selection = { all: true, items: [] };
    const { request, token } = await a(downloads + "/preview", selection);
    const ticket = await a(downloads, { request, token, selection });
    const archive = await a(downloads + "/" + ticket.id);
    execFileSync(
      "python3",
      [
        "-c",
        `import io,sys,zipfile
with zipfile.ZipFile(io.BytesIO(sys.stdin.buffer.read())) as z:
    assert z.namelist()==["001-Review-2026.pdf","002-Review-2025.pdf","003-Review-2024.pdf"],z.namelist()
    assert z.testzip() is None`,
      ],
      { input: archive },
    );
    const page = await a(journal + "/items?limit=2");
    assert.deepEqual(
      page.items.map((item) => item.publicationYear),
      [2026, 2025],
    );
    assert.equal(
      (await a(journal + "/items?limit=2&after=" + page.nextCursor)).items[0]
        .publicationYear,
      2024,
    );
    await a(
      "assets/" + issues.items[0],
      { title: "Updated", publicationYear: 2027 },
      "PATCH",
    );
    assert.equal((await a(journal + "/items")).items[0].publicationYear, 2027);
    await a(
      journal + "/items?limit=2&after=" + page.nextCursor,
      undefined,
      "GET",
      409,
    );
    const mixed = await a("imports", {
      request: password(),
      processing: {},
      items: ["bad.pdf", "valid.pdf"].map((name) => ({ name, kind: "pdf" })),
    });
    for (const [index, id] of mixed.items.entries()) {
      await a(
        "imports/" + mixed.id + "/items/" + id,
        index ? pdf(1) : Buffer.from("%PDF-1.5\ncorrupt"),
        "PUT",
      );
    }
    await a(commit(mixed), {});
    await published(a, mixed.items[1]);
    await assert.rejects(published(a, mixed.items[0]), /failed/);
    const visible = await list("none");
    assert.equal(
      visible.find((item) => item.id === mixed.items[1]).pdfPages,
      1,
    );
    assert(!visible.some((item) => item.id === mixed.items[0]));
    const review = "imports/" + stale.id + "/review";
    const other = { username: "other", password: password() };
    const next = client(s.base);
    await a("admin/users", other);
    await next("sessions", other);
    other.password = password();
    await next("me/password", { password: other.password });
    await next("sessions", other);
    await vault(next, other);
    await a(path + "/shares", { username: other.username });
    await a(
      review,
      { confirmed: { [c.id]: audience }, private: [] },
      "POST",
      409,
    );
    const fresh = (await a("collections")).items.find(
      (v) => v.id === c.id,
    ).audience;
    assert.notEqual(fresh, audience);
    await a("assets/" + three, { ...attach, audience }, "PATCH", 409);
    assert.equal(
      (await list("none")).find((v) => v.id === three)?.title,
      "Single",
    );
    await a("assets/" + three, { ...attach, audience: fresh }, "PATCH");
    assert((await a(path)).items.some((item) => item.id === three));
    const approved = { confirmed: { [c.id]: fresh }, private: [] };
    await b(review, approved, "POST", 404);
    await a(review, approved);
    await a(review, approved);
    await publishedBatch(a, stale);
    await a("imports/" + missing.id + "/review", {
      confirmed: {},
      private: [c.id],
    });
    await publishedBatch(a, missing);
    const joined = (await a(path)).items.map((v) => v.id);
    assert.equal(joined.filter((id) => id === stale.items[0]).length, 1);
    assert(!joined.includes(missing.items[0]));
    const moved = await organize({
      kind: "split",
      sourceId: c.id,
      assetIds: [one, two],
      newCollection: { title: "Reading" },
      keepSource: false,
    });
    assert.equal((await a(path)).cover, null);
    assert.equal((await a("collections/" + moved.targetId)).items.length, 2);
    assert.deepEqual(await a(pos), saved);
    assert.deepEqual(await a(stream), data);
    console.log("PDF OK", encrypted);
  } finally {
    await s.close();
  }
}
await run(false);
await run(true);
