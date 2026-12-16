-- A category describes content, independently of the file's kind.
CREATE TABLE library_categories(
 id TEXT PRIMARY KEY, owner TEXT NOT NULL REFERENCES users ON DELETE CASCADE,
 name TEXT NOT NULL COLLATE NOCASE, presentation TEXT NOT NULL
 CHECK(presentation IN ('photo','comic','book','periodical')),
 UNIQUE(owner,name)
);
ALTER TABLE collections ADD COLUMN category TEXT;
ALTER TABLE assets ADD COLUMN category TEXT;
ALTER TABLE assets ADD COLUMN publication_year INTEGER;
ALTER TABLE assets ADD COLUMN edition INTEGER;
ALTER TABLE assets ADD COLUMN pdf_pages INTEGER;
ALTER TABLE assets ADD COLUMN pending_album_category TEXT;
ALTER TABLE assets ADD COLUMN pending_key TEXT;
ALTER TABLE assets ADD COLUMN pending_cover INTEGER NOT NULL DEFAULT 0;
ALTER TABLE assets ADD COLUMN pending_audience TEXT;
CREATE INDEX assets_category ON assets(owner,category,visible,created DESC,id);
CREATE INDEX collections_category ON collections(owner,category,created DESC,id);
CREATE TABLE pdf_positions(
 reader TEXT NOT NULL REFERENCES users ON DELETE CASCADE,
 asset TEXT NOT NULL REFERENCES assets ON DELETE CASCADE,
 version TEXT NOT NULL, page INTEGER NOT NULL CHECK(page>0),
 fraction REAL NOT NULL CHECK(fraction BETWEEN 0 AND 1),
 rtl INTEGER NOT NULL, revision INTEGER NOT NULL,
 PRIMARY KEY(reader,asset)
);
CREATE INDEX position_asset ON pdf_positions(asset);
-- This derived key is independent of original order and manual edits. The
-- same index backs forward, reverse and around-page cursor requests.
ALTER TABLE assets ADD COLUMN pending_manual INTEGER NOT NULL DEFAULT 0;
ALTER TABLE collection_items ADD COLUMN series_position INTEGER NOT NULL DEFAULT 0;
CREATE INDEX collection_series ON collection_items(collection,series_position,asset) WHERE media_class>=0;
CREATE VIEW collection_layout AS
 SELECT c.id,coalesce(k.presentation,c.category) presentation
 FROM collections c LEFT JOIN library_categories k ON k.owner=c.owner AND k.id=c.category;
CREATE VIEW publication_keys AS
 SELECT i.collection,i.asset,
 CASE
   WHEN l.presentation='comic' AND a.edition>0 THEN a.edition
   WHEN l.presentation='periodical' AND (a.publication_year>0 OR a.edition>0)
    THEN -coalesce(a.publication_year,0)*4294967296-coalesce(a.edition,0)
   ELSE 1000000000000000+i.original_position
 END AS seq
 FROM collection_items i JOIN assets a ON a.id=i.asset
 JOIN collection_layout l ON l.id=i.collection;
CREATE TRIGGER publication_attached AFTER INSERT ON collection_items
 WHEN (SELECT presentation FROM collection_layout WHERE id=NEW.collection) IN ('comic','periodical')
 BEGIN
 UPDATE collection_items SET series_position=(SELECT seq FROM publication_keys WHERE collection=NEW.collection AND asset=NEW.asset)
 WHERE collection=NEW.collection AND asset=NEW.asset;
END;
-- fnOS retries can insert a missing volume between existing members.
CREATE TRIGGER publication_reordered AFTER UPDATE OF original_position ON collection_items
 WHEN NEW.original_position<>OLD.original_position AND
      (SELECT presentation FROM collection_layout WHERE id=NEW.collection) IN ('comic','periodical')
 BEGIN
 UPDATE collection_items SET series_position=(SELECT seq FROM publication_keys WHERE collection=NEW.collection AND asset=NEW.asset)
 WHERE collection=NEW.collection AND asset=NEW.asset;
END;
CREATE TRIGGER publication_changed AFTER UPDATE OF edition,publication_year ON assets
 WHEN NEW.edition IS NOT OLD.edition OR NEW.publication_year IS NOT OLD.publication_year
 BEGIN
 UPDATE collection_items SET series_position=(SELECT seq FROM publication_keys p WHERE p.collection=collection_items.collection AND p.asset=NEW.id)
 WHERE asset=NEW.id;
 UPDATE collections SET revision=revision+1 WHERE id IN (SELECT collection FROM collection_items WHERE asset=NEW.id);
END;
CREATE TRIGGER publication_layout AFTER UPDATE OF category ON collections
 WHEN NEW.category IS NOT OLD.category
 BEGIN
 UPDATE collection_items SET series_position=(SELECT seq FROM publication_keys p WHERE p.collection=NEW.id AND p.asset=collection_items.asset)
 WHERE collection=NEW.id;
END;
PRAGMA user_version=20;
