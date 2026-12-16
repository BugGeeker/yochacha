import assert from "node:assert/strict";
import {
  server,
  client,
  fixture,
  password,
  publishedBatch,
} from "../support/api.mjs";

const s = await server(0);
const a = client(s.base);
try {
  const credentials = { username: "curator", password: password() };
  await a("setup", { ...credentials, locale: "zh-CN", encrypted: false });
  await a("sessions", credentials);
  const firstCreator = await a("creators", {
    name: "First",
    avatar: { data: fixture().toString("base64") },
  });
  assert.equal((await a("status")).hasProfileImages, true);
  await a("admin/settings", { hours: 24, encrypted: true }, "PATCH", 409);
  const firstPath = "creators/" + firstCreator.id;
  await a(firstPath, undefined, "DELETE", 409);
  await a(firstPath, { name: "First renamed" }, "PATCH");
  await a(firstPath + "?revision=0", undefined, "DELETE", 409);
  await a(firstPath + "?revision=1", undefined, "DELETE");
  const legacy = await a("creators", { name: "Legacy" });
  await a("creators/" + legacy.id, undefined, "DELETE");
  assert.equal((await a("status")).hasProfileImages, false);
  assert.equal((await a("status")).fixed, false);
  const { id: studioId } = await a("studios", { name: "Label" });
  const studio = "studios/" + studioId;
  const creator = "梨霜儿";
  await a("studios", { name: " label " }, "POST", 409);
  await a(
    "collections",
    { title: "Invalid", studioId, studio: "new" },
    "POST",
    400,
  );
  const input = {
    request: password(),
    processing: {},
    items: [
      { studioId, issue: 12 },
      { studio: "label", issue: 12 },
      { studio: "Label", issue: 13 },
      { studio: "Another", issue: 12 },
      { issue: 12 },
    ].map((info, i) => ({
      name: i + ".png",
      kind: "image",
      creator,
      group: "new:海岸",
      ...info,
    })),
  };
  const batch = await a("imports", input);
  assert.equal((await a("imports", input)).id, batch.id);
  assert.equal((await a("studios")).items.length, 1);
  await a(studio, undefined, "DELETE", 409);
  // A rename during an interrupted upload must not recreate the old studio
  // or split the directory entered by name from the one selected by ID.
  await a(studio, { name: "Updated Label" }, "PATCH");
  const image = fixture();
  for (const asset of batch.items)
    await a("imports/" + batch.id + "/items/" + asset, image, "PUT");
  for (let i = 0; i < 2; i++) await a("imports/" + batch.id + "/commit", {});
  await publishedBatch(a, batch);
  const list = async (query) => (await a("gallery?" + query)).items;
  assert.deepEqual(
    (await a("studios")).items.map((s) => s.name),
    ["Another", "Updated Label"],
  );
  const scope = "studioId=" + studioId;
  const authors = (await a("creators")).items;
  assert.equal(authors.length, 1);
  assert.equal(authors[0].count, 4);
  assert.equal((await a("creators?" + scope)).items[0].count, 2);
  const creatorScope = "creatorId=" + authors[0].id;
  assert.equal((await list(creatorScope)).length, 4);
  assert.equal((await list("unassignedStudio=true")).length, 1);
  assert.equal((await list("issue=12")).length, 3);
  const albums = await list(scope + "&" + creatorScope);
  const savedFilter = { query: "", issue: 12, selected: [], include: false };
  const key = await a("filters", savedFilter);
  assert.deepEqual(await a("filters/" + key.id), savedFilter);
  assert.deepEqual(
    albums.map((c) => [c.issue, c.count]),
    [
      [13, 1],
      [12, 2],
    ],
  );
  assert.equal((await list("query=LABEL")).length, 2);
  await a("gallery?" + scope + "&unassignedStudio=true", undefined, "GET", 400);
  await a("gallery?view=assets&" + scope, undefined, "GET", 400);
  await a(studio, undefined, "DELETE", 409);
  await a(studio, { name: "Renamed" }, "PATCH");
  const path = "collections/" + albums[1].id;
  const saved = await a(path);
  assert.equal(saved.studio, "Renamed");
  await a(path, { revision: saved.revision, title: "改名" }, "PATCH");
  assert.equal((await a(path)).studioId, studioId);
  await a(
    path,
    { revision: saved.revision, title: "冲突", studioId: null },
    "PATCH",
    409,
  );
  await a(
    path,
    { revision: saved.revision + 1, title: "改名", studioId: null },
    "PATCH",
  );
  const cleared = await a(path);
  assert.equal(cleared.studioId, null);
  assert.equal(cleared.issue, 12);
  assert.deepEqual(
    cleared.items.map((i) => i.id),
    saved.items.map((i) => i.id),
  );
  assert.equal((await list("unassignedStudio=true&" + creatorScope)).length, 2);
  await a(
    "imports",
    {
      ...input,
      request: password(),
      items: [
        { ...input.items[0], creator: "", group: "existing:" + saved.id },
      ],
    },
    "POST",
    400,
  );
  const data = image.toString("base64");
  const extra = await a("studios", {
    name: "Empty",
    avatar: { data },
    background: { data },
  });
  const profile = (await a("studios")).items.find(
    (s) => s.id === extra.id,
  ).profile;
  const getPhoto = "profile-images/" + profile.avatar.id;
  assert.equal((await a(getPhoto)).toString("ascii", 8, 12), "WEBP");
  const info = { name: "Empty", revision: profile.revision };
  const update = async (body, code = 200) =>
    a("studios/" + extra.id, { ...info, ...body }, "PATCH", code);
  await update(
    { name: "Invalid", avatar: { remove: true }, background: { data: "AAAA" } },
    400,
  );
  await update({ avatar: { zoom: 301 } }, 400);
  await update({ avatar: { remove: true, data } }, 400);
  await update({ avatar: { x: 17, y: 76, zoom: 210 } });
  await update({ avatar: { remove: true } }, 409);
  const changed = (await a("studios")).items.find((s) => s.id === extra.id);
  assert.equal(changed.name, info.name);
  assert.deepEqual(changed.profile.avatar, {
    id: profile.avatar.id,
    x: 17,
    y: 76,
    zoom: 210,
  });
  await update({
    revision: changed.profile.revision,
    avatar: { remove: true },
  });
  await a(getPhoto, undefined, "GET", 404);
  const creatorPath = "creators/" + authors[0].id;
  await a(
    creatorPath,
    { name: creator, revision: authors[0].profile.revision, avatar: { data } },
    "PATCH",
  );
  const updated = (await a("creators")).items[0];
  assert.equal(updated.profile.related, 2);
  assert.deepEqual(
    (await a("creators?" + scope)).items[0].profile.avatar,
    updated.profile.avatar,
  );
  await a(creatorPath, { name: creator }, "PATCH");
  assert.deepEqual(
    (await a("creators")).items[0].profile.avatar,
    updated.profile.avatar,
  );
  const extraPath = "studios/" + extra.id;
  await a(
    extraPath + "?revision=" + changed.profile.revision,
    undefined,
    "DELETE",
    409,
  );
  await a("profile-images/" + profile.background.id);
  await a(
    extraPath + "?revision=" + (changed.profile.revision + 1),
    undefined,
    "DELETE",
  );
  await a("profile-images/" + profile.background.id, undefined, "GET", 404);
  for (let i = 0; i < 52; i++)
    await a("collections", {
      title: "系列",
      creator,
      studioId,
      issue: 13,
      tags: ["春"],
    });
  assert.equal((await a("creators?" + scope)).items[0].count, 53);
  const scopedPage = await a("gallery?" + scope + "&" + creatorScope);
  assert.equal(scopedPage.scopeCount, 53);
  assert.equal(scopedPage.items.length, 48);
  const q =
    "gallery?" +
    scope +
    "&tagIds=" +
    encodeURIComponent("春") +
    "&issue=13&query=renamed";
  const first = await a(q);
  assert.equal(first.items.length, 48);
  const next = await a(q + "&cursor=" + encodeURIComponent(first.nextCursor));
  assert.equal(next.nextCursor, null);
  assert.equal(
    new Set([...first.items, ...next.items].map((c) => c.id)).size,
    52,
  );
  const co = await a("collections", {
    title: "山海之间",
    creators: [{ id: updated.id }, "Co A", "Co B"],
    studio: "Shared Label",
    issue: 28,
  });
  const coPath = "collections/" + co.id;
  const original = await a(coPath);
  const [firstCredit, second, third] = original.creators;
  assert.deepEqual(
    original.creators.map((c) => c.name),
    [creator, "Co A", "Co B"],
  );
  assert.deepEqual(firstCredit.avatar, updated.profile.avatar);
  assert.deepEqual(
    (await a(coPath + "/items")).album.creators,
    original.creators,
  );
  const summary = (await a("collections")).items.find((c) => c.id === co.id);
  assert.equal(summary.author, creator);
  assert.deepEqual(summary.creatorNames, [creator, "Co A", "Co B"]);
  const coScope = "studioId=" + original.studioId;
  for (const c of original.creators) {
    const scoped = await list(coScope + "&creatorId=" + c.id);
    assert.equal(scoped.length, 1);
    assert.equal(scoped[0].id, co.id);
    assert.equal(scoped[0].creatorCount, 3);
    await a("creators/" + c.id, undefined, "DELETE", 409);
  }
  assert.equal((await list("query=co%20b"))[0].id, co.id);
  assert.equal(
    (await list("query=co%20")).filter((i) => i.id === co.id).length,
    1,
  );
  const label = (await a("studios")).items.find(
    (s) => s.id === original.studioId,
  );
  assert.equal(label.count, 1);
  assert.equal(label.profile.related, 3);
  assert.equal((await a("creators?" + coScope)).items.length, 3);
  const patch = (body, code = 200) =>
    a(
      coPath,
      { title: "山海之间", revision: original.revision, ...body },
      "PATCH",
      code,
    );
  await patch({ creators: ["new", "NEW"] }, 400);
  await patch({ creators: ["Co A", { id: second.id }] }, 400);
  await patch({ creators: [""] }, 400);
  await patch({ creator, creators: ["Co B"] }, 400);
  assert(!(await a("creators")).items.some((p) => p.name === "new"));
  await patch({ creator: "Co B" }, 409);
  await patch({ creator });
  assert.deepEqual((await a(coPath)).creators, original.creators);
  await patch({ creators: [] }, 409);
  const revision = original.revision + 1;
  await patch({ revision, creators: [{ id: third.id }, { id: second.id }] });
  const reordered = await a(coPath);
  assert.deepEqual(reordered.creators, [third, second]);
  assert.equal(reordered.creatorId, third.id);
  assert.equal((await list(coScope + "&creatorId=" + updated.id)).length, 0);
  await patch({ revision: revision + 1, creators: [] });
  assert.deepEqual((await a(coPath)).creators, []);
  assert.equal((await list(coScope)).length, 1);
  const together = {
    kind: "image",
    group: "new:Duo",
    studio: "Duo Studio",
    creators: ["Co A", "Co B"],
  };
  await a(
    "imports",
    {
      processing: {},
      request: password(),
      items: [
        { ...together, name: "dup.png", creators: [{ id: second.id }, "co A"] },
      ],
    },
    "POST",
    400,
  );
  const duo = await a("imports", {
    processing: {},
    request: password(),
    items: [
      { ...together, name: "1.png", creators: [{ id: second.id }, "Co B"] },
      { ...together, name: "2.png", creators: ["co a", "CO B"] },
      { ...together, name: "3.png", creators: ["Co A"] },
    ],
  });
  await a("creators/" + second.id, undefined, "DELETE", 409);
  await a("creators/" + second.id, { name: "Renamed coauthor" }, "PATCH");
  for (const item of duo.items)
    await a("imports/" + duo.id + "/items/" + item, image, "PUT");
  await a("imports/" + duo.id + "/commit", {});
  await publishedBatch(a, duo);
  const imported = await list("creatorId=" + second.id);
  assert.deepEqual(imported.map((c) => c.count).sort(), [1, 2]);
  const joint = await a(
    "collections/" + imported.find((c) => c.count === 2).id,
  );
  assert.deepEqual(
    joint.creators.map((c) => c.id),
    [second.id, third.id],
  );
  await a(
    "collections/" + joint.id + "?deleteExclusiveAtRevision=" + joint.revision,
    undefined,
    "DELETE",
  );
  assert.equal((await list("creatorId=" + third.id)).length, 0);
  console.log(
    "PASS studio grouping, scoped queries, pagination, revision and ownership",
  );
} finally {
  await s.close();
}
