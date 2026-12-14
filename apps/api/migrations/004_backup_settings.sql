ALTER TABLE settings ADD COLUMN backup_retention_days INTEGER NOT NULL DEFAULT 7 CHECK(backup_retention_days BETWEEN 1 AND 3650);
PRAGMA user_version=4;
