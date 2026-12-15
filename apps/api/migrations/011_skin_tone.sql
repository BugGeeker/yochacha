ALTER TABLE users ADD COLUMN skin_tone TEXT NOT NULL DEFAULT 'off'
    CHECK (skin_tone IN ('off', 'natural', 'peach', 'sakura'));
PRAGMA user_version=11;
