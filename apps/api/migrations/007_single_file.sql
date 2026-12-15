ALTER TABLE users ADD COLUMN image_settings TEXT;
ALTER TABLE users ADD COLUMN video_settings TEXT;
ALTER TABLE users ADD COLUMN image_revision INTEGER NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN video_revision INTEGER NOT NULL DEFAULT 0;
ALTER TABLE imports ADD COLUMN processing TEXT;
ALTER TABLE imports ADD COLUMN revision INTEGER NOT NULL DEFAULT 0;
CREATE TABLE import_clock(id INTEGER PRIMARY KEY CHECK(id=1), revision INTEGER NOT NULL);
INSERT INTO import_clock VALUES(1,0);
ALTER TABLE jobs ADD COLUMN notice TEXT;

-- Never let a queued v6 cleanup remove a preferred original after upgrading.
INSERT OR IGNORE INTO staging SELECT original FROM cleanup_tasks
 WHERE original NOT IN (SELECT id FROM variants);
DROP TABLE cleanup_tasks;
UPDATE jobs SET state='done',progress=100 WHERE state='cleanup';

-- Keep object ids and wrapped keys intact. Retire files only after an owner
-- session verifies the selected object. Open batches resume without conversion.
CREATE TABLE legacy_media (
 asset TEXT PRIMARY KEY REFERENCES assets ON DELETE CASCADE,
 selected TEXT, previous TEXT, failed INTEGER NOT NULL DEFAULT 0
);
INSERT INTO legacy_media(asset,selected)
 SELECT a.id,(SELECT v.id FROM variants v WHERE v.asset=a.id AND
   (v.purpose='original' OR (v.verified=1 AND v.purpose IN ('display','reading','h264','av1')))
   ORDER BY CASE v.purpose WHEN 'original' THEN 0 WHEN 'av1' THEN 2 WHEN 'reading' THEN 2 ELSE 1 END LIMIT 1)
 FROM assets a JOIN jobs j ON a.id=j.asset
 WHERE a.visible=1 AND (j.state IN ('done','cleanup') OR NOT EXISTS (
   SELECT 1 FROM variants v WHERE v.asset=a.id AND v.purpose='original'
 ));
CREATE TABLE preview_repairs (
 asset TEXT PRIMARY KEY REFERENCES assets ON DELETE CASCADE,
 failed INTEGER NOT NULL DEFAULT 0
);
UPDATE legacy_media SET previous=(SELECT purpose FROM variants WHERE id=selected),failed=selected IS NULL;
UPDATE variants SET purpose='main' WHERE id IN (SELECT selected FROM legacy_media);
-- Paused, running and failed v6 imports still need their original job and grant.
UPDATE variants SET purpose='source' WHERE purpose='original';
UPDATE jobs SET state='done',progress=100,error=NULL WHERE asset IN (SELECT asset FROM legacy_media WHERE failed=0);
UPDATE jobs SET notice='主文件校验未通过，保留全部文件' WHERE asset IN (SELECT asset FROM legacy_media WHERE failed=1);
UPDATE assets SET visible=0 WHERE id IN (SELECT asset FROM variants WHERE purpose='source');
DROP VIEW collection_cards;
CREATE VIEW collection_cards AS
 SELECT c.*,coalesce(
   (SELECT i.asset FROM collection_items i JOIN assets a ON a.id=i.asset WHERE i.collection=c.id AND i.asset=c.cover AND a.visible=1),
   (SELECT b.asset FROM cover_choices b JOIN variants v ON v.asset=b.asset JOIN assets a ON a.id=b.asset AND a.visible=1
    WHERE b.collection=c.id AND v.verified=1 AND v.purpose='thumb'),
   (SELECT i.asset FROM collection_items i JOIN assets a ON a.id=i.asset AND a.visible=1 LEFT JOIN variants v ON v.asset=i.asset AND v.purpose='thumb' AND v.verified=1
    WHERE i.collection=c.id ORDER BY v.id IS NULL,i.original_position,i.asset LIMIT 1)
 ) AS effective FROM collections c;
PRAGMA user_version=7;
