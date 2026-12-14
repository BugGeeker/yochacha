ALTER TABLE settings ADD COLUMN video_position TEXT NOT NULL DEFAULT 'first' CHECK(video_position IN ('first','last'));
ALTER TABLE collections ADD COLUMN order_mode TEXT NOT NULL DEFAULT 'global' CHECK(order_mode IN ('global','manual','original'));
ALTER TABLE collection_items ADD COLUMN original_position INTEGER NOT NULL DEFAULT 0;
UPDATE collection_items SET original_position=position;
CREATE INDEX collection_original ON collection_items(collection,original_position);
PRAGMA user_version=3;
