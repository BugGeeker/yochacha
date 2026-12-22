-- A verified, unpublished bundle belongs to its open import, never to a NAS path.
CREATE TABLE fnos_ready (
  asset TEXT PRIMARY KEY REFERENCES assets(id) ON DELETE CASCADE,
  outcome TEXT NOT NULL CHECK(outcome IN ('kept','transcoded','resized','reencoded')),
  notice TEXT
);
PRAGMA user_version=28;
