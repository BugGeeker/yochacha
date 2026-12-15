-- Match the descending cursor, including IDs tied on the same timestamp.
DROP INDEX owner_assets;
CREATE INDEX owner_assets ON assets(owner,visible,created DESC,id DESC);
DROP INDEX owner_collections;
CREATE INDEX owner_collections ON collections(owner,created DESC,id DESC);

-- Keep the original-position prefix used by cover assessment.
DROP INDEX collection_original;
CREATE INDEX collection_original ON collection_items(collection,original_position,asset);
CREATE INDEX collection_manual ON collection_items(collection,position,asset);

CREATE INDEX tags_by_name ON tags(owner,name);
CREATE INDEX collection_cover_ref ON collections(cover) WHERE cover IS NOT NULL;
CREATE INDEX share_keys_asset ON share_keys(asset);
PRAGMA user_version=12;
