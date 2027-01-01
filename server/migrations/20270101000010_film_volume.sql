-- The film's own volume, set by the host for everyone. Giving way to voices is
-- now something the host chooses; 'light' was only ever the default.
ALTER TABLE rooms
    ADD COLUMN film_volume SMALLINT NOT NULL DEFAULT 100 CHECK (film_volume BETWEEN 0 AND 100),
    ALTER COLUMN duck SET DEFAULT 'off';
UPDATE rooms SET duck = 'off' WHERE duck = 'light';
