ALTER TABLE settings ADD COLUMN privacy_action TEXT NOT NULL DEFAULT 'hide' CHECK(privacy_action IN ('hide','blur'));
PRAGMA user_version=21;
