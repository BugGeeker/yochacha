ALTER TABLE creators ADD COLUMN revision INTEGER NOT NULL DEFAULT 0;
ALTER TABLE studios ADD COLUMN revision INTEGER NOT NULL DEFAULT 0;
CREATE INDEX studio_creators ON collections(owner,studio,creator);
CREATE TABLE directory_images (
 id TEXT PRIMARY KEY NOT NULL,
 creator TEXT REFERENCES creators ON DELETE CASCADE,
 studio TEXT REFERENCES studios ON DELETE CASCADE,
 slot TEXT NOT NULL CHECK(slot IN ('avatar','background')),
 x INTEGER NOT NULL CHECK(x BETWEEN 0 AND 100),
 y INTEGER NOT NULL CHECK(y BETWEEN 0 AND 100),
 zoom INTEGER NOT NULL CHECK(zoom BETWEEN 100 AND 300),
 preview BLOB,
 image BLOB NOT NULL CHECK(length(image) BETWEEN 1 AND CASE slot WHEN 'avatar' THEN 49216 ELSE 262208 END),
 CHECK((creator IS NULL) <> (studio IS NULL)),
 CHECK((slot='avatar' AND preview IS NULL) OR (slot='background' AND preview IS NOT NULL AND length(preview) BETWEEN 1 AND 49216)),
 UNIQUE(creator,slot), UNIQUE(studio,slot)
);
PRAGMA user_version=16;
