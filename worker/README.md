# Partello on Cloudflare Workers

Runs Partello without a server of your own, within Cloudflare's free plan. The
room rules are the Rust server's own files, compiled to WebAssembly (`core/`);
`src/` holds what a Worker does differently.

| Rust server | Here |
| --- | --- |
| rooms in memory, Postgres | one Durable Object per room, with its own SQLite database |
| videos on disk | R2, deleted 18 hours after they were last used, or with their room |
| rooms kept 30 days | an empty room is deleted after an hour with its chat, queue and films (`ROOM_RETENTION_HOURS`), unless the host keeps it |
| ffmpeg | not available: MP4 and WebM only, no conversion or separate sound. SRT, VTT and ASS subtitles work |
| LiveKit calls | direct calls between browsers |

## Deploy

You need Node 22+, Rust with the `wasm32-unknown-unknown` target, and
`cargo install wasm-bindgen-cli --version 0.2.128`.

1. Turn on R2 in the Cloudflare dashboard and create a bucket named
   `partello-media`. Keep it private.
2. Install and sign in:

   ```sh
   (cd ../web && npm ci)
   npm ci
   npx wrangler login
   ```

3. `npm run deploy`. Run this again after every change; it goes live at once.
4. Optional, for search, playlists and trending: `npx wrangler secret put YOUTUBE_API_KEY`
5. Your own address: Worker → Settings → Domains & Routes → Add.

For calls on mobile networks, also set `CLOUDFLARE_TURN_KEY_ID` and
`CLOUDFLARE_TURN_API_TOKEN`.

## Limits

`vars` in `wrangler.jsonc`: size of one upload, all videos together (9.7 GB, so
that R2 stays under its free 10 GB; above that Cloudflare bills), how long videos
and rooms are kept. When the videos are full, new uploads are refused until old
ones expire. The free plan also has daily limits, which reset at 00:00 UTC.

Lyrics are translated by Workers AI and kept, so a song is paid for once. At most
150 new songs a day, and never more than 8,000 of the 10,000 free neurons
(`LIMITS` in `src/translate.ts`); after that songs have no translation until the
next day.

## Develop

`npm run build`, then `npm run dev`: storage is simulated on your computer.
Workers AI is not, so sign in first; it checks trending thumbnails and leaves out
revealing ones.
`node scripts/build.mjs --core` rebuilds only the WebAssembly.
