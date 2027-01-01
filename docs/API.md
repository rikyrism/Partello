# Partello developer API (`/api/v1`)

English · [Bahasa Indonesia](id/API.md)

This API lets other products (websites, Discord/Telegram bots, apps) open a Partello room and control its video. The full schema is in [openapi.yaml](openapi.yaml), and the interactive guide is at `/developers` in the app.

## Authentication

1. Create a key: `POST /api/v1/keys` with `{"label":"My bot"}`, or through the `/developers` page. The key (`ptk_…`) is **shown only once**; the server stores only its SHA-256 hash.
2. Send `Authorization: Bearer ptk_…` **from your server**. Do not put the key in browser code.
3. Limits: 60 requests/minute per key; key creation 5/hour per IP.
4. A key can only access the rooms it created. Rooms owned by another key answer 404.

## Endpoints

| Method | Path | Purpose |
| --- | --- | --- |
| `POST` | `/api/v1/keys` | Create an API key |
| `POST` | `/api/v1/rooms` | Create a room (optionally playing `video_url` right away) |
| `GET` | `/api/v1/rooms/{slug}` | Status: what is playing, position, queue, participant count |
| `POST` | `/api/v1/rooms/{slug}/play` | Replace the video that is playing now |
| `POST` | `/api/v1/rooms/{slug}/queue` | Add 1–50 videos to the queue |

## Room settings

`settings` in `POST /api/v1/rooms` is optional, and so is each of its fields. The same object comes back as `room.settings` (RoomInfo) in every response that contains a room.

| Field | Values | Default | Meaning |
| --- | --- | --- | --- |
| `control_mode` | `host_only` / `everyone` | `host_only` | Who may play, pause, seek, and skip |
| `queue_mode` | `everyone` / `host_only` | `everyone` | Who may add videos |
| `order_mode` | `host_only` / `everyone` | `host_only` | Who may change the order of the queue (drag and drop); the host and people given control always may |
| `permanent` | `true` / `false` | `false` | Keep the room forever: it is never deleted for inactivity (`ROOM_RETENTION_DAYS`), so the link keeps working |
| `mode` | `watch` / `music` | `watch` | `music` turns the room into a jam session: the screen shows a record player with timed lyrics |
| `modes` | `both` / `watch` / `music` | `both` | Which modes the host may switch between; with one, the room stays in it |
| `sound` | `host` / `everyone` | `host` | In `music` mode: songs play only on the host's device, or on everyone's |
| `duck` | `off` / `light` / `strong` | `off` | How much films and videos give way to voices in the call, on every device |
| `film_volume` | `0`–`100` | `100` | Volume of films and videos in percent, on every device; voices in the call are not changed |

Later changes are made by the room's host in the app (settings dialog, "Keep this room forever"), which calls `PATCH /api/rooms/{slug}/settings` with the host's session token. Its body takes any of `name`, `control_mode`, `queue_mode`, `order_mode`, `permanent`, `mode`, `modes`, `sound`, and `pin` (an empty string removes the PIN); it answers with the updated RoomInfo, and everyone in the room receives `room_settings_changed`.

## Push notifications (web app)

The app's "notify me" bell uses three endpoints outside `/api/v1`. They take no API key: the two room endpoints use the participant's session token (`Authorization: Bearer pts_…`, from `POST /api/rooms/{slug}/join`). See [ARCHITECTURE.md](ARCHITECTURE.md#push-notifications) for how notifications are sent.

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/api/trending` | Today's YouTube chart per genre: `{"region","fetched_at","genres":[{"name","videos":[{"id","title","channel","thumb","duration"}]}]}`; `genres` is empty when the server has no list |
| `GET` | `/api/push/key` | `{"public_key": "…"}`: the server's VAPID public key (base64url) for `PushManager.subscribe({ applicationServerKey })` |
| `POST` | `/api/rooms/{slug}/push` | Body `{"subscription": <PushSubscription.toJSON()>, "lang": "en"}` (`lang`: `en`, `id` or `zh`). Notify this browser when someone starts watching in the room; answers 204. Subscribing again updates the keys and language |
| `DELETE` | `/api/rooms/{slug}/push` | Body `{"endpoint": "…"}`. Stop notifications for this room; answers 204 |

- Only `https` endpoints at browser push services (Google FCM, Mozilla, Apple, Windows) are accepted; anything else is `validation_failed` (422).
- At most one notification per room every 10 minutes, written in `lang` (anything other than `id` or `zh` means English). A room keeps at most 200 subscriptions; past that the oldest are dropped.
- `POST` counts against the same per-IP limit as joining a room. When push is not set up on the server, `GET /api/push/key` and `POST` answer `unavailable` (503).

## Uploaded videos (web app)

Rooms can play video files people upload, next to YouTube. This is off unless the server has `UPLOAD_DIR` (see [DEPLOYMENT.md](DEPLOYMENT.md#2-production-configuration)); `limits.uploads` and `limits.merge` in `room_state_sync` say what is available. The endpoints take the participant's session token (`Authorization: Bearer pts_…`), and creating an upload or a merge needs that participant to be connected over the WebSocket and allowed to add videos (`queue_mode`).

| Method | Path | Purpose |
| --- | --- | --- |
| `POST` | `/api/rooms/{slug}/uploads` | Body `{"name","size","kind"}` (`kind`: `video` (default), `audio`, `subtitle`). Answers 201 `{"id","chunk_size"}` |
| `PUT` | `/api/rooms/{slug}/uploads/{id}?offset=N` | Raw bytes (`application/octet-stream`) starting at byte `N`, at most `chunk_size` (16 MiB). Answers `{"received","size","done"}`; the last chunk of a video also carries `info` when the server has ffprobe: `{"video_codec","audio_codec","video_ok","audio_ok","kbps","height","duration"}` (`video_ok`/`audio_ok`: every major browser plays it) |
| `POST` | `/api/rooms/{slug}/uploads/merge` | Body `{"video","audio?","subtitle?","subtitles?","convert?","audio_offset?","subtitle_offset?"}` (upload ids; `subtitles`: up to 6 subtitle files, one per language; `convert`: `compatible` re-encodes the picture to H.264 up to 1080p, `light` to 720p; offsets in seconds, ±600, positive = later). Answers 202 `{"id"}` and combines the parts in the background |
| `GET` | `/api/rooms/{slug}/uploads/{id}` | Merge status: `{"state":"working","progress?"}` (`progress` 0–1 while converting), `{"state":"done"}` or `{"state":"failed","message"}` |
| `DELETE` | `/api/rooms/{slug}/uploads/{id}` | Cancels an unfinished upload (its owner only). Answers 204; a room already watching it moves on |
| `GET` | `/api/media/{id}.{mp4,webm,vtt}` | A finished file, with range requests. No token: the random id is the capability |

- **Chunks.** Pieces keep every request under proxy body limits (Cloudflare refuses over 100 MB). A chunk at the wrong offset answers 409 with the message `expected offset N`; continue from `N`. Resending the last chunk of a finished upload (its reply got lost) answers `done: true` again. The Partello client sends 8 MiB pieces and retries a piece that makes no progress for 45 seconds.
- **Formats.** Videos that play as they are: `.mp4`, `.m4v`, `.webm`. With ffmpeg on the server (`limits.merge`), also `.mkv`, `.mov`, `.m4s`, `.flv`, `.ts` (they must be merged into MP4 first), separate audio (`.mp3`, `.m4a`, `.aac`, `.ogg`, `.opus`, audio-only `.mp4`/`.m4s`) and subtitles (`.srt`, `.vtt`, `.ass`, `.ssa`, at most 20 MB). A merge copies the streams into MP4 (sound browsers can't play, such as AC3 or DTS, becomes AAC) and turns subtitles into WebVTT, first converting files saved in other encodings (GBK, Big5, Windows-1252…) to UTF-8. Extra subtitle files are served as `<id>.1.vtt` … `<id>.5.vtt` and listed in the queue item's `subtitle_tracks` (`[{"url","lang?"}]`, the language guessed from tags like `.id.srt`); with no subtitle file it uses a subtitle track inside the video, if any.
- **Playing.** When the video is ready, send `queue_add_upload` over the WebSocket ([WEBSOCKET.md](WEBSOCKET.md)). Queue items of uploads have `media_url` (and `subtitle_url` when there are subtitles); `video_id` is the upload id.
- **Watching before the upload is done.** An MP4 whose index (`moov`) comes before the media data can play while the rest arrives, if every browser plays its codecs. The reply to a piece then carries `early`: `{"playable","duration","info"}` (`playable`: seconds that have arrived), and `queue_add_upload` is accepted. The Partello client moves the index to the front before sending and starts at about 25% if the upload is fast enough to stay ahead. The room never goes past what is here: it waits (`playback.waiting`) and goes on by itself. WebM, MKV and files that need merging or converting still play only when complete.
- **Limits.** 10 new uploads or merges per participant per hour, and 20 per IP; 2 unfinished uploads per participant, 4 per IP and 16 on the server; 2 pieces of one upload at a time; 2 merges running at once (1 conversion; a conversion may run 4 hours), and the same files are merged once at a time; `UPLOAD_MAX_MB` per file and `UPLOAD_TOTAL_MAX_GB` on disk (space promised to unfinished uploads and to a merge's result counts). An upload that receives nothing for 10 minutes is given up, and none may take longer than 6 hours; finished files `UPLOAD_TTL_HOURS` after they were last in a loaded room's queue. After a merge the separate parts are deleted; a video that already played as it was is kept.
- **Errors.** `unavailable` (503) when uploads or ffmpeg are off; `validation_failed` (422) for a wrong format, size or offset; `conflict` (409) when the server is busy or out of space; `forbidden` (403) for someone else's upload; `invalid_video` (422) for an id that is unknown, unfinished, expired or from another room.

## Example

```bash
KEY=ptk_xxx
BASE=http://localhost:8080

# A room that starts playing right away, everyone may control it, kept forever
curl -s -X POST $BASE/api/v1/rooms \
  -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \
  -d '{"name":"Trailer night","video_url":"https://youtu.be/aqz-KE-bpKQ","settings":{"control_mode":"everyone","permanent":true},"pin":"0420"}'
# → { "room": {...}, "invite_url": ".../r/k7Qm2xPa9Rt4", "host_key": "phk_…", "host_url": ".../r/k7Qm2xPa9Rt4#host=phk_…" }

curl -s -X POST $BASE/api/v1/rooms/k7Qm2xPa9Rt4/queue \
  -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \
  -d '{"items":[{"url":"https://youtu.be/9bZkp7q19f0"},{"url":"https://youtu.be/kJQP7kiw5Fk"}]}'

curl -s $BASE/api/v1/rooms/k7Qm2xPa9Rt4 -H "Authorization: Bearer $KEY"
```

- `invite_url`: share with all viewers.
- `pin` (optional): 4 digits viewers must enter; `host_url` does not need it.
- `host_url`: give it only to the person who will be host. The `#host=` fragment is read by the browser, stored, then removed from the address bar, and is never sent as part of an HTTP request.

## Errors

```json
{ "error": { "code": "invalid_video", "message": "The owner of this video doesn't allow playing it on other sites" } }
```

| HTTP | `code` |
| --- | --- |
| 400 / 415 | `validation_failed` (malformed JSON / wrong content type) |
| 401 | `unauthorized` |
| 403 | `forbidden` |
| 404 | `room_not_found` |
| 409 | `room_full`, `conflict` |
| 422 | `validation_failed`, `invalid_video` |
| 429 | `rate_limited` |
| 503 | `unavailable` |
