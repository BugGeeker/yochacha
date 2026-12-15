ALTER TABLE settings ADD COLUMN performance TEXT NOT NULL DEFAULT 'auto' CHECK(performance IN ('auto','eco','balanced','fast','custom'));
ALTER TABLE settings ADD COLUMN workers INTEGER NOT NULL DEFAULT 2 CHECK(workers BETWEEN 1 AND 8);
PRAGMA user_version=9;
