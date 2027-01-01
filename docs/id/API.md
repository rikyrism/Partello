# API Developer Partello (`/api/v1`)

[English](../API.md) · Bahasa Indonesia

API ini memungkinkan produk lain (situs, bot Discord/Telegram, aplikasi) membuka room Partello dan mengatur videonya. Skema lengkap ada di [openapi.yaml](../openapi.yaml), dan halaman panduan interaktifnya di `/developers` pada aplikasi.

## Autentikasi

1. Buat key: `POST /api/v1/keys` dengan `{"label":"Bot saya"}`, atau lewat halaman `/developers`. Key (`ptk_…`) **hanya ditampilkan sekali**; server menyimpan hash SHA-256-nya saja.
2. Kirim `Authorization: Bearer ptk_…` **dari server Anda**. Jangan menaruh key di kode browser.
3. Batas: 60 request/menit per key; pembuatan key 5/jam per IP.
4. Satu key hanya bisa mengakses room yang ia buat. Room milik key lain dijawab 404.

## Endpoint

| Method | Path | Fungsi |
| --- | --- | --- |
| `POST` | `/api/v1/keys` | Membuat API key |
| `POST` | `/api/v1/rooms` | Membuat room (opsional langsung memutar `video_url`) |
| `GET` | `/api/v1/rooms/{slug}` | Status: yang diputar, posisi, antrean, jumlah peserta |
| `POST` | `/api/v1/rooms/{slug}/play` | Mengganti video yang diputar sekarang |
| `POST` | `/api/v1/rooms/{slug}/queue` | Menambah 1–50 video ke antrean |

## Pengaturan room

`settings` pada `POST /api/v1/rooms` bersifat opsional, begitu juga setiap field-nya. Objek yang sama dikembalikan sebagai `room.settings` (RoomInfo) di setiap respons yang berisi room.

| Field | Nilai | Default | Arti |
| --- | --- | --- | --- |
| `control_mode` | `host_only` / `everyone` | `host_only` | Siapa yang boleh play, pause, seek, dan skip |
| `queue_mode` | `everyone` / `host_only` | `everyone` | Siapa yang boleh menambah video |
| `order_mode` | `host_only` / `everyone` | `host_only` | Siapa yang boleh mengubah urutan antrean (geser); host dan orang yang diberi kontrol selalu boleh |
| `permanent` | `true` / `false` | `false` | Simpan room selamanya: room tidak pernah dihapus karena tidak aktif (`ROOM_RETENTION_DAYS`), sehingga link-nya tetap berlaku |
| `mode` | `watch` / `music` | `watch` | `music` menjadikan room sesi jam: layar menampilkan piringan hitam dengan lirik berjalan |
| `modes` | `both` / `watch` / `music` | `both` | Mode yang bisa dipilih host; kalau hanya satu, room tetap di mode itu |
| `sound` | `host` / `everyone` | `host` | Pada mode `music`: lagu hanya berbunyi di perangkat host, atau di perangkat semua orang |
| `duck` | `off` / `light` / `strong` | `off` | Seberapa pelan film dan video saat ada yang bicara di call, di semua perangkat |
| `film_volume` | `0`–`100` | `100` | Volume film dan video dalam persen, di semua perangkat; suara di call tidak berubah |

Perubahan berikutnya dilakukan oleh host room di aplikasi (dialog pengaturan, "Keep this room forever"), yang memanggil `PATCH /api/rooms/{slug}/settings` dengan session token host. Body-nya menerima `name`, `control_mode`, `queue_mode`, `order_mode`, `permanent`, `mode`, `modes`, `sound`, dan `pin` (string kosong menghapus PIN), masing-masing opsional; balasannya RoomInfo yang sudah diperbarui, dan semua orang di room menerima `room_settings_changed`.

## Notifikasi push (aplikasi web)

Tombol lonceng "beri tahu saya" di aplikasi memakai tiga endpoint di luar `/api/v1`. Endpoint ini tidak memakai API key: dua endpoint room memakai session token peserta (`Authorization: Bearer pts_…`, dari `POST /api/rooms/{slug}/join`). Cara notifikasi dikirim dijelaskan di [ARCHITECTURE.md](ARCHITECTURE.md#notifikasi-push).

| Method | Path | Fungsi |
| --- | --- | --- |
| `GET` | `/api/trending` | Chart YouTube hari ini per genre: `{"region","fetched_at","genres":[{"name","videos":[{"id","title","channel","thumb","duration"}]}]}`; `genres` kosong jika server belum punya daftar |
| `GET` | `/api/push/key` | `{"public_key": "…"}`: public key VAPID server (base64url) untuk `PushManager.subscribe({ applicationServerKey })` |
| `POST` | `/api/rooms/{slug}/push` | Body `{"subscription": <PushSubscription.toJSON()>, "lang": "id"}` (`lang`: `en`, `id`, atau `zh`). Beri tahu browser ini saat ada yang mulai nonton di room; dijawab 204. Subscribe lagi memperbarui key dan bahasanya |
| `DELETE` | `/api/rooms/{slug}/push` | Body `{"endpoint": "…"}`. Hentikan notifikasi untuk room ini; dijawab 204 |

- Hanya endpoint `https` di layanan push browser (Google FCM, Mozilla, Apple, Windows) yang diterima; selain itu `validation_failed` (422).
- Paling banyak satu notifikasi per room setiap 10 menit, ditulis dalam `lang` (selain `id` atau `zh` berarti bahasa Inggris). Satu room menyimpan maksimal 200 subscription; lebih dari itu, yang paling lama dibuang.
- `POST` dihitung dalam batas per IP yang sama dengan bergabung ke room. Jika push tidak aktif di server, `GET /api/push/key` dan `POST` menjawab `unavailable` (503).

## Video upload (aplikasi web)

Room bisa memutar file video yang di-upload orang, selain YouTube. Fitur ini mati kecuali server punya `UPLOAD_DIR` (lihat [DEPLOYMENT.md](DEPLOYMENT.md#2-konfigurasi-produksi)); `limits.uploads` dan `limits.merge` di `room_state_sync` memberi tahu apa yang tersedia. Endpoint ini memakai session token peserta (`Authorization: Bearer pts_…`), dan membuat upload atau merge butuh peserta itu terhubung lewat WebSocket dan boleh menambah video (`queue_mode`).

| Method | Path | Kegunaan |
| --- | --- | --- |
| `POST` | `/api/rooms/{slug}/uploads` | Body `{"name","size","kind"}` (`kind`: `video` (default), `audio`, `subtitle`). Dijawab 201 `{"id","chunk_size"}` |
| `PUT` | `/api/rooms/{slug}/uploads/{id}?offset=N` | Byte mentah (`application/octet-stream`) mulai byte `N`, maksimal `chunk_size` (16 MiB). Dijawab `{"received","size","done"}`; chunk terakhir sebuah video juga membawa `info` bila server punya ffprobe: `{"video_codec","audio_codec","video_ok","audio_ok","kbps","height","duration"}` (`video_ok`/`audio_ok`: bisa diputar semua browser utama) |
| `POST` | `/api/rooms/{slug}/uploads/merge` | Body `{"video","audio?","subtitle?","subtitles?","convert?","audio_offset?","subtitle_offset?"}` (id upload; `subtitles`: maksimal 6 file subtitle, satu per bahasa; `convert`: `compatible` meng-encode ulang gambar ke H.264 sampai 1080p, `light` ke 720p; offset dalam detik, ±600, positif = lebih lambat). Dijawab 202 `{"id"}` dan menggabungkan bagian-bagiannya di background |
| `GET` | `/api/rooms/{slug}/uploads/{id}` | Status merge: `{"state":"working","progress?"}` (`progress` 0–1 saat konversi), `{"state":"done"}` atau `{"state":"failed","message"}` |
| `DELETE` | `/api/rooms/{slug}/uploads/{id}` | Membatalkan upload yang belum selesai (hanya pemiliknya). Dijawab 204; room yang sedang menontonnya lanjut ke video berikutnya |
| `GET` | `/api/media/{id}.{mp4,webm,vtt}` | File yang sudah jadi, dengan range request. Tanpa token: id acak itulah kuncinya |

- **Potongan.** Potongan menjaga setiap request di bawah batas body proxy (Cloudflare menolak di atas 100 MB). Potongan di offset yang salah dijawab 409 dengan pesan `expected offset N`; lanjutkan dari `N`. Mengirim ulang potongan terakhir dari upload yang sudah selesai (balasannya hilang) dijawab `done: true` lagi. Klien Partello mengirim potongan 8 MiB dan mengulang potongan yang tidak bergerak selama 45 detik.
- **Format.** Video yang langsung bisa diputar: `.mp4`, `.m4v`, `.webm`. Dengan ffmpeg di server (`limits.merge`), juga `.mkv`, `.mov`, `.m4s`, `.flv`, `.ts` (harus di-merge ke MP4 dulu), audio terpisah (`.mp3`, `.m4a`, `.aac`, `.ogg`, `.opus`, `.mp4`/`.m4s` khusus audio) dan subtitle (`.srt`, `.vtt`, `.ass`, `.ssa`, maksimal 20 MB). Merge menyalin stream ke MP4 (suara yang tidak bisa diputar browser, seperti AC3 atau DTS, diubah ke AAC) dan mengubah subtitle ke WebVTT, setelah file berencoding lain (GBK, Big5, Windows-1252…) diubah ke UTF-8. File subtitle tambahan disajikan sebagai `<id>.1.vtt` … `<id>.5.vtt` dan didaftarkan di `subtitle_tracks` item antrean (`[{"url","lang?"}]`, bahasanya ditebak dari tag seperti `.id.srt`); tanpa file subtitle, track subtitle di dalam video dipakai jika ada.
- **Memutar.** Setelah video siap, kirim `queue_add_upload` lewat WebSocket ([WEBSOCKET.md](WEBSOCKET.md)). Item antrean dari upload punya `media_url` (dan `subtitle_url` jika ada subtitle); `video_id` berisi id upload.
- **Menonton sebelum upload selesai.** MP4 yang indeksnya (`moov`) ada di depan data media bisa diputar sambil sisanya masuk, asal codec-nya bisa diputar semua browser. Balasan potongan lalu membawa `early`: `{"playable","duration","info"}` (`playable`: detik yang sudah masuk), dan `queue_add_upload` diterima. Klien Partello memindahkan indeks ke depan sebelum mengirim, dan mulai di sekitar 25% jika upload cukup cepat untuk tetap di depan. Room tidak pernah melewati bagian yang sudah ada: room menunggu (`playback.waiting`) dan lanjut sendiri. WebM, MKV, dan file yang perlu di-merge atau dikonversi tetap baru bisa diputar setelah lengkap.
- **Batas.** 10 upload baru atau merge per peserta per jam, dan 20 per IP; 2 upload belum selesai per peserta, 4 per IP dan 16 di server; 2 potongan sekaligus per upload; 2 merge berjalan bersamaan (1 konversi; konversi boleh berjalan 4 jam), dan file yang sama hanya di-merge sekali dalam satu waktu; `UPLOAD_MAX_MB` per file dan `UPLOAD_TOTAL_MAX_GB` di disk (ruang yang dijanjikan untuk upload yang belum selesai dan hasil merge ikut dihitung). Upload yang tidak menerima apa pun selama 10 menit dianggap batal, dan tidak boleh lebih lama dari 6 jam; file yang sudah jadi `UPLOAD_TTL_HOURS` setelah terakhir ada di antrean room yang sedang dimuat. Setelah merge, bagian-bagian terpisahnya dihapus; video yang sudah bisa diputar apa adanya tetap disimpan.
- **Error.** `unavailable` (503) jika upload atau ffmpeg mati; `validation_failed` (422) untuk format, ukuran atau offset yang salah; `conflict` (409) jika server sibuk atau kehabisan ruang; `forbidden` (403) untuk upload milik orang lain; `invalid_video` (422) untuk id yang tidak dikenal, belum selesai, kedaluwarsa atau dari room lain.

## Contoh

```bash
KEY=ptk_xxx
BASE=http://localhost:8080

# Room yang langsung memutar video, semua orang boleh mengontrol, disimpan selamanya
curl -s -X POST $BASE/api/v1/rooms \
  -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \
  -d '{"name":"Nobar trailer","video_url":"https://youtu.be/aqz-KE-bpKQ","settings":{"control_mode":"everyone","permanent":true},"pin":"0420"}'
# → { "room": {...}, "invite_url": ".../r/k7Qm2xPa9Rt4", "host_key": "phk_…", "host_url": ".../r/k7Qm2xPa9Rt4#host=phk_…" }

curl -s -X POST $BASE/api/v1/rooms/k7Qm2xPa9Rt4/queue \
  -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \
  -d '{"items":[{"url":"https://youtu.be/9bZkp7q19f0"},{"url":"https://youtu.be/kJQP7kiw5Fk"}]}'

curl -s $BASE/api/v1/rooms/k7Qm2xPa9Rt4 -H "Authorization: Bearer $KEY"
```

- `invite_url`: bagikan ke semua penonton.
- `pin` (opsional): 4 angka yang wajib diisi penonton; `host_url` tidak memerlukannya.
- `host_url`: berikan hanya kepada orang yang akan menjadi host. Fragmen `#host=` dibaca browser, disimpan, lalu dihapus dari address bar, dan tidak pernah dikirim sebagai bagian request HTTP.

## Error

```json
{ "error": { "code": "invalid_video", "message": "The owner of this video doesn't allow playing it on other sites" } }
```

| HTTP | `code` |
| --- | --- |
| 400 / 415 | `validation_failed` (JSON rusak / content-type salah) |
| 401 | `unauthorized` |
| 403 | `forbidden` |
| 404 | `room_not_found` |
| 409 | `room_full`, `conflict` |
| 422 | `validation_failed`, `invalid_video` |
| 429 | `rate_limited` |
| 503 | `unavailable` |
