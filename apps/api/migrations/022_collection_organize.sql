-- Short-lived receipts let a retry recover a committed split even if the
-- source was kept intact. No titles, credentials or file data are retained.
CREATE TABLE organize_receipts (
 owner TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 operation TEXT NOT NULL, digest BLOB NOT NULL, result TEXT NOT NULL,
 expires INTEGER NOT NULL, PRIMARY KEY(owner,operation)
);
CREATE INDEX organize_expiry ON organize_receipts(expires);
-- Checking for an outstanding append should not scan the whole library.
CREATE INDEX organize_appends ON assets(grouping,batch) WHERE grouping GLOB 'existing:*';
CREATE INDEX organize_fnos ON fnos_groups(collection,task);
PRAGMA user_version=22;
