-- Songs played in music mode in any room, for the shared "Most played" list.
CREATE TABLE songs (
    video_id      TEXT PRIMARY KEY,
    title         TEXT NOT NULL,
    author        TEXT,
    thumbnail_url TEXT NOT NULL,
    plays         INTEGER NOT NULL,
    last_at       TIMESTAMPTZ NOT NULL
);
CREATE INDEX songs_last_at ON songs (last_at);
