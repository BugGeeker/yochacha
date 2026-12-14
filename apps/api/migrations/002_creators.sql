CREATE TABLE creators (
 id TEXT PRIMARY KEY, owner TEXT NOT NULL REFERENCES users,
 name TEXT NOT NULL COLLATE NOCASE, UNIQUE(owner,name)
);
ALTER TABLE collections ADD COLUMN creator TEXT REFERENCES creators;
ALTER TABLE collections ADD COLUMN issue INTEGER NOT NULL DEFAULT 0 CHECK(issue>=0);
CREATE INDEX creator_issues ON collections(owner,creator,issue DESC,created DESC,id DESC);
ALTER TABLE assets ADD COLUMN pending_creator TEXT NOT NULL DEFAULT '';
PRAGMA user_version=2;
