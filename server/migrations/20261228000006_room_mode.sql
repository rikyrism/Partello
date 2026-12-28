-- Watching together, or a jam session with music; and whose devices play it.
ALTER TABLE rooms
    ADD COLUMN mode TEXT NOT NULL DEFAULT 'watch' CHECK (mode IN ('watch', 'music')),
    ADD COLUMN sound TEXT NOT NULL DEFAULT 'host' CHECK (sound IN ('host', 'everyone'));
