-- Who may change the order of the queue (until now: whoever controls playback),
-- and whether the host may switch between watching and music.
ALTER TABLE rooms
    ADD COLUMN order_mode TEXT NOT NULL DEFAULT 'host_only' CHECK (order_mode IN ('host_only', 'everyone')),
    ADD COLUMN modes TEXT NOT NULL DEFAULT 'both' CHECK (modes IN ('both', 'watch', 'music'));
UPDATE rooms SET order_mode = control_mode;
