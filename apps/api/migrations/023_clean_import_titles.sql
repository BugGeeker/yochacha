ALTER TABLE settings ADD COLUMN clean_import_titles INTEGER NOT NULL DEFAULT 1 CHECK(clean_import_titles IN (0,1));
PRAGMA user_version=23;
