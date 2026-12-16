CREATE TABLE studios (
 id TEXT PRIMARY KEY, owner TEXT NOT NULL REFERENCES users,
 name TEXT NOT NULL COLLATE NOCASE, UNIQUE(owner,name)
);
ALTER TABLE collections ADD COLUMN studio TEXT REFERENCES studios;
CREATE INDEX studio_issues ON collections(owner,studio,issue DESC,created DESC,id DESC);

-- A draft can select an existing studio or propose a new name. Do not
-- create directory entries until commit, or lose the selection on resume.
ALTER TABLE assets ADD COLUMN pending_studio_id TEXT REFERENCES studios;
ALTER TABLE assets ADD COLUMN pending_studio TEXT;
ALTER TABLE assets ADD COLUMN pending_issue INTEGER NOT NULL DEFAULT 0 CHECK(pending_issue BETWEEN 0 AND 4294967295);
CREATE INDEX pending_studio_ref ON assets(pending_studio_id) WHERE pending_studio_id IS NOT NULL;
PRAGMA user_version=15;
