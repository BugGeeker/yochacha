import { server, client, password } from "../support/api.mjs";
import { setup, settled } from "../support/cover-fixture.mjs";
import assert from "node:assert/strict";
for (const encrypted of [false, true]) {
  const s = await server(4473),
    a = client(s.base);
  try {
    const { login, cid, img, video, other, first, thumb, maxGray } =
      await setup(s, a, encrypted);
    const p = "collections/" + cid;
    const patch = (fields, status = 200) =>
      a(p, { title: "Series", ...fields }, "PATCH", status);
    const change = async (fields) =>
      patch({ ...fields, revision: (await a(p)).revision });
    const auto = async () => {
      await settled(a);
      const d = await a(p);
      assert.equal(d.cover, null);
      assert.equal(d.effectiveCover, img);
      assert(d.coverFocus.every((x) => x >= 0 && x <= 1));
      const card = (await a("gallery")).items.find((c) => c.id === cid);
      assert.equal(card.cover, img);
      assert.deepEqual(card.coverFocus, d.coverFocus);
    };
    const jobs = await a("jobs");
    assert(jobs.items.every((x) => x.state === "done"));
    assert(maxGray > 150);
    await auto();
    const empty = (await a("gallery")).items.find((c) => c.title === "Empty");
    assert.equal(empty.cover, null);
    const rev = (await a(p)).revision;
    await patch({ cover: first }, 409);
    await patch({ cover: password(), revision: rev }, 404);
    await patch({ cover: first, revision: rev });
    await patch({ cover: video, revision: rev }, 409);
    await patch({ creator: "Gallery" });
    const creator = (await a("creators")).items[0];
    assert.equal(
      (await a("gallery?creatorId=" + creator.id)).items[0].cover,
      first,
    );
    assert.equal((await a(p)).cover, first);
    const order = {
      mode: "manual",
      assetIds: [video, img, first],
      revision: (await a(p)).revision,
    };
    await a(p + "/order", order, "PUT");
    assert.equal((await a(p)).effectiveCover, first);
    assert.equal((await a("collections/" + other)).cover, img);
    await change({ cover: null });
    await auto();
    await change({ cover: video });
    const card = (await a("gallery")).items.find((c) => c.id === cid);
    assert.equal(card.thumbnail, thumb);
    assert.equal(card.cover, video);
    const single = await a("collections", { title: "短片" });
    const singlePath = "collections/" + single.id;
    await a(singlePath + "/items", { revision: 0, items: [video] }, "PUT");
    const { revision } = await a(
      p + "/items",
      { revision: (await a(p)).revision, items: [img, first] },
      "PUT",
    );
    await patch({ cover: video, revision }, 404);
    await auto();
    assert.equal((await a(singlePath)).effectiveCover, video);
    assert.equal((await a(singlePath)).items[0].thumbnail, thumb);
    await s.restart();
    await a("sessions", login);
    await auto();
    console.log(
      "PASS automatic, manual, stale revision, removal, video poster, focus, restart",
      { encrypted, maxGray },
    );
  } finally {
    await s.close();
  }
}
