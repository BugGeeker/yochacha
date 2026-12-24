import {
  server,
  client,
  fixture,
  importFile,
  published,
  password,
} from "../support/api.mjs";
import { execFileSync } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import assert from "node:assert/strict";

const s = await server(4499, process.env.YO_TEST_START);
const db = new DatabaseSync(join(s.data, "library.sqlite"), { readOnly: true });
try {
  const r = client(s.base),
    other = client(s.base);
  const login = { username: "alpha", password: password() };
  await r("setup", { locale: "en-US", ...login, encrypted: true });
  await r("sessions", login);
  await r("vault/verify-recovery", await r("vault/setup", login));
  await other("sessions", login);
  const profile = async () => (await other("status")).processing;
  const image = fixture(),
    video = fixture(true);
  const photo = { kind: "image", name: "still.png", group: "new:series" };
  const begin = (processing, items = [photo], status = 200) =>
    r("imports", { request: password(), items, processing }, "POST", status);
  const put = (b, i, data) =>
    r("imports/" + b.id + "/items/" + b.items[i], data, "PUT");
  const commit = (b) => r("imports/" + b.id + "/commit", {});
  const main = async (id, codec, width, outcome = "transcoded") => {
    const j = await published(r, id);
    assert.equal(j.notice, null, j.notice);
    const path = "assets/" + id;
    const track = await r(path + "/playback");
    const rows = db
      .prepare("SELECT purpose FROM variants WHERE asset=? ORDER BY purpose")
      .all(id);
    assert.deepEqual(
      rows.map((t) => t.purpose),
      ["main", "thumb"],
    );
    const data = await r(path + "/variants/" + track.id);
    assert.equal(j.outcome, outcome);
    assert.equal(j.mainSize, data.length);
    assert(j.total > j.mainSize);
    // ffprobe can finish reading MP4 headers before stdin drains (EPIPE).
    const sample = join(s.data, "probe-media");
    await writeFile(sample, data);
    const streams = JSON.parse(
      execFileSync("ffprobe", [
        "-v",
        "error",
        "-show_entries",
        "stream=codec_name,width,height",
        "-of",
        "json",
        sample,
      ]),
    ).streams;
    console.log(track.mime, streams, data.length);
    assert.equal(streams[0].codec_name, codec);
    assert.equal(streams[0].width, width);
    if (track.mime.startsWith("video"))
      assert.equal(streams[1].codec_name, "aac");
    return data;
  };
  assert.equal((await profile()).image, null);
  await begin({ image: { format: "original", quality: 0 } }, [photo], 400);
  await begin({ image: { format: "webp", maxWidth: 16385 } }, [photo], 400);
  await begin({ video: { format: "av1", resolution: 234 } }, [photo], 400);
  await begin({ video: { format: "original", quality: "high" } }, [photo], 400);
  const old = await begin({ image: { format: "original" } });
  const cancelled = await begin({ image: { format: "webp" } });
  await r("imports/" + cancelled.id, undefined, "DELETE");
  const settings = {
    image: { format: "webp", maxWidth: 302, quality: 79 },
    video: { format: "av1", resolution: 720, quality: "high" },
  };
  const batch = await begin(settings, [
    photo,
    { kind: "video", name: "movie.mp4", group: photo.group },
  ]);
  await put(batch, 1, video);
  await put(batch, 0, image);
  assert.equal((await profile()).image, null);
  // Both open batches can have the same creation second. The API serves
  // one per page and breaks ties by UUID, not by insertion order.
  const open = await r("imports");
  assert.equal(open.total, 2);
  const pending = [...open.items, ...(await r("imports?offset=1")).items];
  assert.deepEqual(
    pending.find((x) => x.id === batch.id)?.processing,
    settings,
  );
  const src = db
    .prepare("SELECT id FROM variants WHERE asset=? AND purpose='source'")
    .get(batch.items[1]).id;
  const hidden = "assets/" + batch.items[1];
  await r(hidden + "/playback", undefined, "GET", 404);
  await commit(batch);
  await r(hidden + "/variants/" + src, undefined, "GET", 404);
  assert.deepEqual(await profile(), settings);
  await put(old, 0, image);
  await commit(old);
  assert.deepEqual(await profile(), settings);
  await main(batch.items[0], "webp", 302);
  const av1 = await main(batch.items[1], "av1", 320);
  assert((await main(old.items[0], "png", 604, "kept")).equals(image));
  const id = await importFile(r, image, "small.png", "", "image", {
    image: { format: "original", maxWidth: 302, quality: 68 },
  });
  await main(id, "png", 302, "resized");
  await commit(batch);
  assert.equal((await profile()).image.format, "original");
  assert.deepEqual((await profile()).video, settings.video);
  const chart = (size) =>
    execFileSync("ffmpeg", [
      "-v",
      "error",
      "-f",
      "lavfi",
      "-i",
      "testsrc2=size=" + size,
      "-frames:v",
      "1",
      "-f",
      "image2pipe",
      "-c:v",
      "png",
      "pipe:1",
    ]);
  // Exercise the image limit independently of the 8192px video guard.
  await main(
    await importFile(r, chart("8256x32"), "wide.png", "", "image", {
      image: { format: "avif" },
    }),
    "av1",
    8256,
  );
  const large = chart("1200x200");
  const avif = await main(
    await importFile(r, large, "large.png", "", "image", {
      image: { format: "avif" },
    }),
    "av1",
    1200,
  );
  const kept = await main(
    await importFile(r, avif, "wrong.jpg", "", "image", {
      image: { format: "avif", maxWidth: 1600 },
    }),
    "av1",
    1200,
    "kept",
  );
  assert(kept.equals(avif));
  const webp = await main(
    await importFile(r, avif, "still.avif", "", "image", {
      image: { format: "webp", maxWidth: 1000 },
    }),
    "webp",
    1000,
  );
  assert(
    (
      await main(
        await importFile(r, webp, "wrong.avif", "", "image", {
          image: { format: "webp" },
        }),
        "webp",
        1000,
        "kept",
      )
    ).equals(webp),
  );
  assert(
    (
      await main(
        await importFile(r, video, "match.mp4", "", "video", {
          video: { format: "h264", resolution: 1080 },
        }),
        "h264",
        320,
        "kept",
      )
    ).equals(video),
  );
  await main(
    await importFile(r, video, "film.mp4", "", "video", {
      video: { format: "h264", quality: "small" },
    }),
    "h264",
    320,
    "reencoded",
  );
  assert(
    (
      await main(
        await importFile(r, video, "keep.mp4", "", "video"),
        "h264",
        320,
        "kept",
      )
    ).equals(video),
  );
  // The container and codec stay the same, but the resolution limit applies.
  const hd = execFileSync("ffmpeg", [
    "-v",
    "error",
    "-f",
    "lavfi",
    "-i",
    "color=size=1600x900:duration=1",
    "-f",
    "lavfi",
    "-i",
    "sine=duration=1",
    "-c:v",
    "libx264",
    "-c:a",
    "aac",
    "-movflags",
    "frag_keyframe+empty_moov",
    "-f",
    "mp4",
    "pipe:1",
  ]);
  await main(
    await importFile(r, hd, "large.mp4", "", "video", {
      video: { format: "h264", resolution: 720 },
    }),
    "h264",
    1280,
    "resized",
  );
  // Automatic AV1 on a compatible MP4 must still bypass the encoder.
  assert(
    (
      await main(
        await importFile(r, av1, "match-av1.mp4", "", "video", {
          video: { format: "av1" },
        }),
        "av1",
        320,
        "kept",
      )
    ).equals(av1),
  );
  for (const performance of ["eco", "fast"]) {
    await r(
      "admin/settings",
      { encrypted: true, hours: 24, performance },
      "PATCH",
    );
    await main(
      await importFile(r, hd, "convert.mp4", "", "video", {
        video: { format: "av1" },
      }),
      "av1",
      1600,
    );
    assert.equal((await r("admin/resources")).reservedMib, 0);
  }
  console.log(
    "PASS batch settings, cross-session preference, publication, AVIF input, single-file codecs and thumbnails",
  );
} finally {
  db.close();
  await s.close();
}
