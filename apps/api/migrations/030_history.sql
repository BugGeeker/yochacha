-- SQLite indexes end in rowid, matching the history page's same-second tie break.
-- Existing rows are filled in short transactions after the library goes live.
ALTER TABLE jobs ADD COLUMN history_owner TEXT;
CREATE INDEX recent_jobs ON jobs(history_owner,updated) WHERE state='done';
CREATE TRIGGER completed_insert AFTER INSERT ON jobs WHEN NEW.state='done' BEGIN
 UPDATE jobs SET history_owner=(SELECT owner FROM assets WHERE id=NEW.asset) WHERE asset=NEW.asset;
END;
CREATE TRIGGER completed_update AFTER UPDATE OF state ON jobs WHEN NEW.state='done' BEGIN
 UPDATE jobs SET history_owner=(SELECT owner FROM assets WHERE id=NEW.asset) WHERE asset=NEW.asset;
END;

-- Keep the manifest's identity for imports referencing it and request deduplication.
-- 0 = listed, 1 = draining children, 2 = identity only.
ALTER TABLE fnos_tasks ADD COLUMN retired INTEGER NOT NULL DEFAULT 0 CHECK(retired IN (0,1,2));
CREATE INDEX recent_fnos ON fnos_tasks(owner,created) WHERE retired=0;
CREATE INDEX draining_fnos ON fnos_tasks(owner) WHERE retired=1;
ALTER TABLE fnos_items ADD COLUMN processed INTEGER NOT NULL DEFAULT 0 CHECK(processed IN (0,1));
CREATE INDEX processed_items ON fnos_items(task) WHERE processed=1;
-- Preserve receipts on both history eviction and gallery deletion (FK cascade).
-- A missing job on its own is never evidence of successful processing.
CREATE TRIGGER completed_delete AFTER DELETE ON jobs WHEN OLD.state='done' BEGIN
 UPDATE fnos_items SET processed=1 WHERE asset=OLD.asset AND submitted=1;
END;
-- A retained import with expired file history needs only the submitted total
-- and original ordering of its batches. Recount surviving assets on demand.
CREATE TABLE fnos_summary(
 task TEXT PRIMARY KEY REFERENCES fnos_tasks ON DELETE CASCADE,
 submitted INTEGER NOT NULL CHECK(submitted>=0),
 offsets TEXT NOT NULL CHECK(json_valid(offsets) AND json_type(offsets)='object'),
 draining INTEGER NOT NULL DEFAULT 1 CHECK(draining IN (0,1))
);
CREATE INDEX draining_summaries ON fnos_summary(task) WHERE draining=1;
PRAGMA user_version=30;
