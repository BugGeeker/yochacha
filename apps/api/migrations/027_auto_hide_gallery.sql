ALTER TABLE settings ADD COLUMN auto_hide_gallery INTEGER NOT NULL DEFAULT 1 CHECK(auto_hide_gallery IN (0,1));
PRAGMA user_version=27;
