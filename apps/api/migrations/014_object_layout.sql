-- Older servers would treat every sharded file as missing. Fence them out
-- before the first sharded write or rename, even when the tables are unchanged.
PRAGMA user_version=14;
