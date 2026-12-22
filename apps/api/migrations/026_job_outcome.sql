-- Old jobs do not record whether a same-format output was actually encoded.
ALTER TABLE jobs ADD COLUMN outcome TEXT
  CHECK(outcome IN ('kept','transcoded','resized','reencoded'));
PRAGMA user_version=26;
