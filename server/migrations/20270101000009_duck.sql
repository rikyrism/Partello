-- How much films and videos give way to voices in the call, for everyone.
ALTER TABLE rooms
    ADD COLUMN duck TEXT NOT NULL DEFAULT 'light' CHECK (duck IN ('off', 'light', 'strong'));
