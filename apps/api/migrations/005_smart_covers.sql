-- 手动指定的媒体继续保存在 collections.cover，自动选择随成员移出而失效。
CREATE TABLE cover_choices (
 collection TEXT PRIMARY KEY, asset TEXT NOT NULL, algorithm INTEGER NOT NULL,
 FOREIGN KEY(collection,asset) REFERENCES collection_items(collection,asset) ON DELETE CASCADE
);
CREATE TABLE cover_analysis (
 thumb TEXT PRIMARY KEY REFERENCES variants(id) ON DELETE CASCADE,
 phase TEXT NOT NULL CHECK(phase IN ('scan','urgent','sample','ready','failed')),
 x REAL CHECK(x BETWEEN 0 AND 1), y REAL CHECK(y BETWEEN 0 AND 1),
 quality REAL, algorithm INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX cover_phase ON cover_analysis(phase);
CREATE TABLE cover_queue (
 collection TEXT PRIMARY KEY REFERENCES collections(id) ON DELETE CASCADE,
 failed INTEGER NOT NULL DEFAULT 0
);
-- 以旧库原序首项为现任封面，升级时只在新图明显更好时更换。
INSERT INTO cover_choices
 SELECT c.id,i.asset,0 FROM collections c JOIN collection_items i ON i.collection=c.id
 WHERE c.cover IS NULL AND i.asset=(SELECT asset FROM collection_items
 WHERE collection=c.id ORDER BY original_position,asset LIMIT 1);
INSERT INTO cover_analysis(thumb,phase) SELECT id,'scan' FROM variants WHERE purpose='thumb' AND verified=1;
INSERT INTO cover_queue(collection) SELECT collection FROM cover_choices;

CREATE VIEW collection_cards AS
 SELECT c.*,coalesce(
    (SELECT asset FROM collection_items WHERE collection=c.id AND asset=c.cover),
    (SELECT b.asset FROM cover_choices b JOIN variants v ON v.asset=b.asset
     WHERE b.collection=c.id AND v.verified=1 AND v.purpose='thumb'),
    (SELECT i.asset FROM collection_items i JOIN variants v ON v.asset=i.asset AND v.purpose='thumb' AND v.verified=1
     WHERE i.collection=c.id ORDER BY i.original_position,i.asset LIMIT 1),
    (SELECT asset FROM collection_items WHERE collection=c.id ORDER BY original_position,asset LIMIT 1)
 ) AS effective FROM collections c;
PRAGMA user_version=5;
