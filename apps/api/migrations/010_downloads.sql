CREATE TABLE zip_crc (
 version TEXT PRIMARY KEY REFERENCES variants(id) ON DELETE CASCADE,
 crc INTEGER NOT NULL CHECK(crc BETWEEN 0 AND 4294967295)
);
CREATE TABLE zip_downloads (
 id TEXT PRIMARY KEY,
 account TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 collection TEXT NOT NULL REFERENCES collections(id) ON DELETE CASCADE,
 grant_id TEXT REFERENCES shares(id) ON DELETE CASCADE,
 request TEXT NOT NULL, manifest TEXT NOT NULL, expires INTEGER NOT NULL,
 UNIQUE(account,request)
);
CREATE INDEX zip_expiry ON zip_downloads(expires);
PRAGMA user_version=10;
