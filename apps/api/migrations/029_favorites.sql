-- A null name marks the one built-in folder. Its public label follows the UI locale.
CREATE TABLE favorite_folders (
 id TEXT PRIMARY KEY, owner TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 name TEXT COLLATE NOCASE, revision INTEGER NOT NULL DEFAULT 0,
 CHECK ((id=owner) = (name IS NULL)), UNIQUE(owner,name)
);
INSERT INTO favorite_folders(id,owner) SELECT id,id FROM users;
CREATE TRIGGER favorite_account AFTER INSERT ON users BEGIN
 INSERT INTO favorite_folders(id,owner) VALUES(NEW.id,NEW.id);
END;

-- seq orders saves even within one second. Removing a reference never removes its target.
CREATE TABLE favorites (
 seq INTEGER PRIMARY KEY,
 folder TEXT NOT NULL REFERENCES favorite_folders(id) ON DELETE CASCADE,
 asset TEXT REFERENCES assets(id) ON DELETE CASCADE,
 collection TEXT REFERENCES collections(id) ON DELETE CASCADE,
 grant_id TEXT REFERENCES shares(id) ON DELETE CASCADE,
 CHECK ((asset IS NULL) <> (collection IS NULL)),
 UNIQUE(folder,asset), UNIQUE(folder,collection)
);
CREATE INDEX favorite_recent ON favorites(folder,seq DESC);
CREATE INDEX favorite_asset ON favorites(asset) WHERE asset IS NOT NULL;
CREATE INDEX favorite_collection ON favorites(collection) WHERE collection IS NOT NULL;
CREATE INDEX favorite_grant ON favorites(grant_id) WHERE grant_id IS NOT NULL;
CREATE TRIGGER favorite_member AFTER DELETE ON collection_items BEGIN
 DELETE FROM favorites WHERE asset=OLD.asset AND grant_id IN
 (SELECT id FROM shares WHERE collection=OLD.collection);
END;

-- The same authorization predicate protects counts, covers, search and membership.
CREATE VIEW visible_favorites AS
 SELECT f.*,d.owner,coalesce(f.asset,f.collection) target,
 coalesce(a.kind,'collection') kind,coalesce(a.title,c.title) title
 FROM favorite_folders d JOIN favorites f ON f.folder=d.id
 LEFT JOIN assets a ON a.id=f.asset
 LEFT JOIN collections c ON c.id=f.collection
 LEFT JOIN shares s ON s.id=f.grant_id
 WHERE (f.asset IS NULL OR (a.visible=1 AND a.kind IN ('image','video')))
 AND ((f.grant_id IS NULL AND coalesce(a.owner,c.owner)=d.owner)
 OR (s.recipient=d.owner AND (s.collection=f.collection OR EXISTS(
 SELECT 1 FROM collection_items i WHERE i.collection=s.collection AND i.asset=f.asset))));

-- Cascades (including revocation and original deletion) also invalidate open sessions.
CREATE TRIGGER favorite_removed AFTER DELETE ON favorites BEGIN
 UPDATE favorite_folders SET revision=revision+1
 WHERE id=(SELECT owner FROM favorite_folders WHERE id=OLD.folder);
END;
CREATE TRIGGER favorite_revoked AFTER DELETE ON shares BEGIN
 UPDATE favorite_folders SET revision=revision+1 WHERE id=OLD.recipient;
END;
-- Keep a saved collection reference live when its title, cover or membership changes.
CREATE TRIGGER favorite_album AFTER UPDATE OF title,cover,revision ON collections BEGIN
 UPDATE favorite_folders SET revision=revision+1 WHERE id IN
 (SELECT d.owner FROM favorites f JOIN favorite_folders d ON d.id=f.folder WHERE f.collection=NEW.id);
END;
PRAGMA user_version=29;
