-- A credit is an ordered link, not a separate copy of the album.
CREATE TABLE collection_creators (
 collection TEXT NOT NULL REFERENCES collections ON DELETE CASCADE,
 position INTEGER NOT NULL CHECK(position>=0),
 creator TEXT NOT NULL REFERENCES creators,
 PRIMARY KEY(collection,position),
 UNIQUE(creator,collection)
) WITHOUT ROWID;
INSERT INTO collection_creators(collection,position,creator)
 SELECT id,0,creator FROM collections WHERE creator IS NOT NULL;
DROP INDEX creator_issues;
DROP INDEX studio_creators;
ALTER TABLE collections DROP COLUMN creator;
-- Open imports from earlier versions still use pending_creator.
ALTER TABLE assets ADD COLUMN pending_creators TEXT;
CREATE INDEX pending_credit_refs ON assets(owner) WHERE pending_creators IS NOT NULL;
PRAGMA user_version=17;
