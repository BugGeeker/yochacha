-- Only the browser holds the random secret. A digest locates the record.
CREATE TABLE login_sessions (
 token TEXT PRIMARY KEY NOT NULL,
 owner TEXT NOT NULL REFERENCES users ON DELETE CASCADE,
 epoch INTEGER NOT NULL, secure INTEGER NOT NULL, remembered INTEGER NOT NULL,
 issued INTEGER NOT NULL, expires INTEGER NOT NULL,
 sealed_master BLOB
);
CREATE INDEX login_owner ON login_sessions(owner);
CREATE INDEX login_expiry ON login_sessions(expires);
-- Every account-level revocation, including recovery, advances this counter.
CREATE TRIGGER revoke_login_sessions AFTER UPDATE OF epoch ON users
WHEN OLD.epoch <> NEW.epoch BEGIN
 DELETE FROM login_sessions WHERE owner=OLD.id;
END;
PRAGMA user_version=19;
