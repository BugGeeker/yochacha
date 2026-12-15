-- -1 is unpublished, 0 is an image, 1 is a video. The index supports both
-- video preferences by seeking each group separately, including empty groups.
ALTER TABLE collection_items ADD COLUMN media_class INTEGER NOT NULL DEFAULT -1;
UPDATE collection_items SET media_class=(
 SELECT CASE WHEN visible=1 THEN kind='video' ELSE -1 END FROM assets WHERE id=asset
);
CREATE INDEX collection_by_media ON collection_items(collection,media_class,original_position,asset);
CREATE TRIGGER membership_media AFTER INSERT ON collection_items BEGIN
 UPDATE collection_items SET media_class=(
   SELECT CASE WHEN visible=1 THEN kind='video' ELSE -1 END FROM assets WHERE id=NEW.asset
 ) WHERE collection=NEW.collection AND asset=NEW.asset;
END;
CREATE TRIGGER published_media AFTER UPDATE OF visible,kind ON assets
 WHEN NEW.visible<>OLD.visible OR NEW.kind<>OLD.kind BEGIN
 UPDATE collection_items SET media_class=CASE WHEN NEW.visible=1 THEN NEW.kind='video' ELSE -1 END
 WHERE asset=NEW.id;
END;

-- Preserve the previous fallback order without sorting every member when
-- the first visible item already has a verified thumbnail.
DROP VIEW collection_cards;
CREATE VIEW collection_cards AS
 SELECT c.*,coalesce(
   (SELECT i.asset FROM collection_items i JOIN assets a ON a.id=i.asset WHERE i.collection=c.id AND i.asset=c.cover AND a.visible=1),
   (SELECT b.asset FROM cover_choices b JOIN variants v ON v.asset=b.asset JOIN assets a ON a.id=b.asset AND a.visible=1
    WHERE b.collection=c.id AND v.verified=1 AND v.purpose='thumb'),
   (SELECT i.asset FROM collection_items i INDEXED BY collection_original WHERE i.collection=c.id AND i.media_class>=0
    AND EXISTS(SELECT 1 FROM variants v WHERE v.asset=i.asset AND v.purpose='thumb' AND v.verified=1)
    ORDER BY i.original_position,i.asset LIMIT 1),
   (SELECT i.asset FROM collection_items i INDEXED BY collection_original WHERE i.collection=c.id AND i.media_class>=0
    ORDER BY i.original_position,i.asset LIMIT 1)
 ) AS effective FROM collections c;
PRAGMA user_version=13;
