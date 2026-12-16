ALTER TABLE users ADD COLUMN fnos_import INTEGER NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN fnos_epoch INTEGER NOT NULL DEFAULT 0;

CREATE TABLE fnos_tasks (
 id TEXT PRIMARY KEY, owner TEXT NOT NULL REFERENCES users ON DELETE CASCADE,
 request TEXT NOT NULL, created INTEGER NOT NULL, expires INTEGER NOT NULL,
 state TEXT NOT NULL, total INTEGER NOT NULL, error TEXT, UNIQUE(owner,request)
);
ALTER TABLE imports ADD COLUMN fnos_task TEXT REFERENCES fnos_tasks;
CREATE INDEX task_batches ON imports(fnos_task,state);
CREATE TABLE fnos_items (
 asset TEXT PRIMARY KEY, task TEXT NOT NULL REFERENCES fnos_tasks ON DELETE CASCADE,
 ordinal INTEGER NOT NULL, root TEXT NOT NULL, path TEXT NOT NULL, stamp TEXT NOT NULL,
 reason TEXT, retried INTEGER NOT NULL DEFAULT 0, submitted INTEGER NOT NULL DEFAULT 0, UNIQUE(task,ordinal)
);
CREATE TABLE fnos_groups (
 task TEXT NOT NULL REFERENCES fnos_tasks ON DELETE CASCADE,
 grouping TEXT NOT NULL, collection TEXT NOT NULL, PRIMARY KEY(task,grouping)
);
PRAGMA user_version=18;
