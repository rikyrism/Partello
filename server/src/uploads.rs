//! Video files people upload to play in their room.
//!
//! An upload arrives in chunks (`PUT …?offset=N`), so it fits under proxy body
//! limits (Cloudflare refuses requests over 100 MB) and can resume after a
//! dropped connection. Chunks are appended to `<id>.part`.
//!
//! A video browsers play as is (MP4, WebM) becomes `<id>.<ext>` when its last
//! byte arrives, after a check that it really is one. Anything else is an
//! ingredient, kept as `<id>.src`: a separate audio track, a subtitle file, or
//! a video in another container. [`Uploads::start_merge`] combines those with
//! ffmpeg into a new playable `<id>.mp4` (streams are copied, not re-encoded,
//! so it takes seconds) plus `<id>.vtt` subtitles. Every file is described by
//! `<id>.json`, served with range support (seeking), and deleted after
//! `UPLOAD_TTL_HOURS`.
//!
//! Files are named by random ids and only listed through the room's queue, so
//! a link works like an unlisted video: whoever has it can watch.

use std::{
    collections::{HashMap, HashSet},
    net::IpAddr,
    path::{Path, PathBuf},
    process::Stdio,
    sync::{
        Arc, Mutex, OnceLock,
        atomic::{AtomicU64, AtomicUsize, Ordering},
    },
    time::{Duration, Instant, SystemTime},
};

use axum::{http::HeaderMap, response::Response};
use serde::{Deserialize, Serialize};
use tokio::{
    io::AsyncWriteExt,
    sync::{OwnedSemaphorePermit, Semaphore, watch},
};
use uuid::Uuid;

use crate::{
    error::AppError,
    progressive::{self, Scan, Timeline},
    realtime::protocol::UploadView,
};

/// Largest chunk a client may send in one request.
pub const CHUNK_BYTES: usize = 16 * 1024 * 1024;
/// Pieces of one upload being received at once: one, plus a retry of a piece
/// whose connection hangs.
const CHUNKS_AT_ONCE: usize = 2;
/// An upload that receives nothing for this long is given up, so empty ones
/// cannot hold on to the space reserved for them.
const IDLE_PART: Duration = Duration::from_secs(10 * 60);
/// Unfinished uploads (counted from their start, so trickling bytes does not
/// keep one alive) and unused ingredients are dropped after this long.
const STALE_PART: Duration = Duration::from_secs(6 * 3600);
/// ffmpeg merges running at once on the server.
const MERGES_AT_ONCE: usize = 2;
/// Re-encoding a film keeps the CPU busy for a long time: one at a time.
const CONVERTS_AT_ONCE: usize = 1;
/// ffprobe runs at once, and how long each may take.
const PROBES_AT_ONCE: usize = 2;
const PROBE_TIMEOUT: Duration = Duration::from_secs(20);
/// Largest picture ffmpeg may open (8K) and re-encode (4K): decoding needs
/// memory for whole frames, and a tiny file can claim gigantic ones.
const MAX_PIXELS: u32 = 8192 * 4608;
const CONVERT_MAX_PIXELS: u32 = 4096 * 2304;
/// Subtitle files one video may carry (each viewer picks one).
pub const SUBTITLE_TRACKS_MAX: usize = 6;
/// Unfinished uploads at once, per person and per server.
const PENDING_PER_PERSON: usize = 2;
const PENDING_PER_ADDRESS: usize = 4;
const PENDING_TOTAL: usize = 16;
const NAME_MAX_CHARS: usize = 120;
const SUBTITLE_MAX_BYTES: u64 = 20 * 1024 * 1024;
/// A merge that runs longer than this is stopped.
const MERGE_TIMEOUT: Duration = Duration::from_secs(30 * 60);
/// Re-encoding a long film on a small server can take hours.
const CONVERT_TIMEOUT: Duration = Duration::from_secs(4 * 3600);
/// Sound codecs every browser plays inside MP4.
const BROWSER_AUDIO: [&str; 3] = ["aac", "mp3", "opus"];
/// Picture codecs every browser plays (8-bit only; 10-bit fails in most).
const BROWSER_VIDEO: [&str; 4] = ["h264", "vp8", "vp9", "av1"];
/// An unfinished video can be queued once this much of it can be watched.
const EARLY_MIN_SECS: f64 = 10.0;
/// Subtitles shift by at most this many seconds either way.
const OFFSET_MAX: f64 = 600.0;

#[derive(Clone, Debug)]
pub struct UploadConfig {
    pub dir: PathBuf,
    pub max_file_bytes: u64,
    /// Space all stored uploads together may use.
    pub max_total_bytes: u64,
    pub ttl: Duration,
    /// ffmpeg program for merging; merging is off when it does not run.
    pub ffmpeg: String,
}

/// What an uploaded file is for.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Kind {
    #[default]
    Video,
    Audio,
    Subtitle,
}

/// Saved next to a finished file.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UploadMeta {
    pub slug: String,
    pub name: String,
    pub size: u64,
    /// The original file's format (see [`format_of`]).
    pub ext: String,
    #[serde(default)]
    pub kind: Kind,
    /// Plays in browsers as `<id>.<ext>`; false for ingredients (`<id>.src`).
    #[serde(default = "yes")]
    pub ready: bool,
    /// `<id>.vtt` holds its subtitles.
    #[serde(default)]
    pub subtitles: bool,
    /// Every subtitle file: the first is `<id>.vtt`, the rest `<id>.<n>.vtt`.
    #[serde(default)]
    pub tracks: Vec<TrackMeta>,
    #[serde(default)]
    pub owner: Option<Uuid>,
    /// What is inside a video, inspected once when it arrived.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub info: Option<MediaInfo>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct TrackMeta {
    /// Language guessed from the file name or text encoding (`id`, `en`, `zh`, …).
    #[serde(default)]
    pub lang: Option<String>,
}

/// One subtitle file of an upload, for players.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SubtitleTrack {
    pub url: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub lang: Option<String>,
}

/// What ffprobe found in an uploaded video, so the uploader can be told
/// whether everyone's browser will play it.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct MediaInfo {
    pub video_codec: Option<String>,
    pub audio_codec: Option<String>,
    /// The picture decodes in every major browser.
    pub video_ok: bool,
    /// The sound plays in every major browser (or there is none).
    pub audio_ok: bool,
    /// Average bitrate: roughly what each viewer downloads per second.
    pub kbps: Option<u64>,
    pub height: Option<u32>,
    pub duration: Option<f64>,
}

/// File name part of subtitle track `n` (`vtt`, `1.vtt`, …).
fn track_ext(n: usize) -> &'static str {
    ["vtt", "1.vtt", "2.vtt", "3.vtt", "4.vtt", "5.vtt"][n.min(SUBTITLE_TRACKS_MAX - 1)]
}

fn yes() -> bool {
    true
}

impl UploadMeta {
    pub fn media_url(&self, id: Uuid) -> String {
        format!("/api/media/{id}.{}", self.ext)
    }

    pub fn subtitle_url(&self, id: Uuid) -> Option<String> {
        self.subtitles.then(|| format!("/api/media/{id}.vtt"))
    }

    /// Every subtitle file, for the player's CC menu.
    pub fn subtitle_tracks(&self, id: Uuid) -> Vec<SubtitleTrack> {
        if !self.subtitles {
            return Vec::new();
        }
        if self.tracks.is_empty() {
            return vec![SubtitleTrack {
                url: format!("/api/media/{id}.vtt"),
                lang: None,
            }];
        }
        self.tracks
            .iter()
            .enumerate()
            .map(|(n, t)| SubtitleTrack {
                url: format!("/api/media/{id}.{}", track_ext(n)),
                lang: t.lang.clone(),
            })
            .collect()
    }
}

#[derive(Debug, Serialize)]
pub struct ChunkProgress {
    pub received: u64,
    pub size: u64,
    pub done: bool,
    /// For a finished video, when the server can inspect it.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub info: Option<MediaInfo>,
    /// For an unfinished video that can already be watched up to a point.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub early: Option<EarlyView>,
}

/// Watching before the upload is complete (see [`crate::progressive`]).
#[derive(Debug, Serialize)]
pub struct EarlyView {
    /// Seconds that have arrived so far.
    pub playable: f64,
    pub duration: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub info: Option<MediaInfo>,
}

/// Nothing arrived for this long: people are told the upload has stopped.
/// Longer than one piece takes on a slow link (proxies may hold pieces back).
const STALLED: Duration = Duration::from_secs(90);
/// The uploader left the room and no more bytes came for this long.
const LEFT_IDLE: Duration = Duration::from_secs(5);

/// An unfinished video that can be watched already.
struct Early {
    timeline: Timeline,
    info: Option<MediaInfo>,
}

/// Where a merge stands, for `GET …/uploads/{id}`.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(tag = "state", rename_all = "snake_case")]
pub enum MergeStatus {
    Working {
        /// 0–1 while re-encoding, when the length is known.
        #[serde(skip_serializing_if = "Option::is_none")]
        progress: Option<f32>,
    },
    Done,
    Failed {
        message: String,
    },
}

#[derive(Debug, Deserialize)]
pub struct MergeRequest {
    pub video: Uuid,
    pub audio: Option<Uuid>,
    pub subtitle: Option<Uuid>,
    /// More subtitle files (other languages); each viewer picks one.
    #[serde(default)]
    pub subtitles: Vec<Uuid>,
    /// Re-encode the picture to H.264 so every browser shows it.
    #[serde(default)]
    pub convert: Option<Convert>,
    /// Seconds to delay the separate audio by (negative: earlier).
    #[serde(default)]
    pub audio_offset: f64,
    /// Seconds to delay the subtitles by (negative: earlier).
    #[serde(default)]
    pub subtitle_offset: f64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Convert {
    /// H.264 at up to 1080p, close to the original quality.
    Compatible,
    /// H.264 at up to 720p: much smaller, for slow connections.
    Light,
}

/// An upload in progress. Who owns it and how big it is never change, so they
/// sit outside the lock that is held while a chunk is written.
struct Slot {
    slug: String,
    owner: Uuid,
    ip: IpAddr,
    size: u64,
    created: Instant,
    /// When bytes last arrived.
    active: Mutex<Instant>,
    chunks: Arc<Semaphore>,
    /// Bytes that have arrived; viewers' downloads wait on this.
    received: watch::Sender<u64>,
    /// Set once, when the index of the video has arrived.
    early: OnceLock<Early>,
    state: tokio::sync::Mutex<Pending>,
}

impl Slot {
    fn expired(&self, idle: Duration) -> bool {
        self.created.elapsed() >= STALE_PART || self.active.lock().unwrap().elapsed() >= idle
    }

    fn playable(&self) -> Option<f64> {
        let early = self.early.get()?;
        Some(early.timeline.playable(*self.received.borrow()))
    }
}

/// Room to receive one piece of an upload (see [`Uploads::expect_chunk`]).
pub struct ChunkTicket {
    slot: Arc<Slot>,
    _permit: OwnedSemaphorePermit,
}

impl ChunkTicket {
    /// More bytes came in: the upload is alive.
    pub fn active(&self) {
        *self.slot.active.lock().unwrap() = Instant::now();
    }
}

struct Pending {
    meta: UploadMeta,
    received: u64,
    /// Whether it can play early is still open.
    scan: bool,
    cancelled: bool,
}

pub struct Uploads {
    config: Option<UploadConfig>,
    merge_enabled: bool,
    pending: Mutex<HashMap<Uuid, Arc<Slot>>>,
    merges: Mutex<HashMap<Uuid, MergeStatus>>,
    /// Files a running merge reads or writes: not swept, not merged twice.
    merging: Mutex<HashSet<Uuid>>,
    /// Space running merges are expected to fill.
    merging_bytes: AtomicU64,
    probes: Semaphore,
    converting: AtomicUsize,
    ffprobe: Option<String>,
}

/// A file format we accept: stored extension, ffmpeg demuxer, and whether
/// browsers play it without merging.
struct Format {
    ext: &'static str,
    demuxer: &'static str,
    playable: bool,
}

const fn format(ext: &'static str, demuxer: &'static str, playable: bool) -> Format {
    Format { ext, demuxer, playable }
}

/// The format of `name` when used as `kind`. Some downloads keep the sound
/// in its own `.mp4`/`.m4s`, so audio accepts those too.
fn format_of(kind: Kind, name: &str) -> Option<Format> {
    let ext = Path::new(name).extension()?.to_str()?.to_ascii_lowercase();
    Some(match (kind, ext.as_str()) {
        (Kind::Video, "mp4" | "m4v") => format("mp4", "mov", true),
        (Kind::Video, "webm") => format("webm", "matroska", true),
        (Kind::Video, "mkv") => format("mkv", "matroska", false),
        (Kind::Video, "mov") => format("mov", "mov", false),
        (Kind::Video, "m4s") => format("m4s", "mov", false),
        (Kind::Video, "flv") => format("flv", "flv", false),
        (Kind::Video, "ts") => format("ts", "mpegts", false),
        (Kind::Audio, "mp3") => format("mp3", "mp3", false),
        (Kind::Audio, "m4a" | "mp4" | "m4s") => format("m4a", "mov", false),
        (Kind::Audio, "aac") => format("aac", "aac", false),
        (Kind::Audio, "ogg" | "opus") => format("ogg", "ogg", false),
        (Kind::Subtitle, "srt") => format("srt", "srt", false),
        (Kind::Subtitle, "vtt") => format("vtt", "webvtt", false),
        (Kind::Subtitle, "ass" | "ssa") => format("ass", "ass", false),
        _ => return None,
    })
}

fn demuxer_of(kind: Kind, ext: &str) -> &'static str {
    format_of(kind, &format!("x.{ext}")).map_or("mov", |f| f.demuxer)
}

/// The file starts like the container its name claims.
fn looks_like(ext: &str, head: &[u8]) -> bool {
    match ext {
        "mp4" => head.len() >= 8 && &head[4..8] == b"ftyp",
        "webm" => head.starts_with(&[0x1A, 0x45, 0xDF, 0xA3]),
        _ => false,
    }
}

/// The title shown in the queue: the file name without its extension.
fn title(name: &str) -> String {
    let base = name.rsplit(['/', '\\']).next().unwrap_or(name);
    let stem = base.rsplit_once('.').map_or(base, |(stem, _)| stem);
    let clean: String = stem.chars().filter(|c| !c.is_control()).take(NAME_MAX_CHARS).collect();
    let clean = clean.trim();
    if clean.is_empty() { "Video".into() } else { clean.to_string() }
}

/// `<uuid>.<mp4|webm|vtt>`, the only names `/api/media/` serves.
pub fn parse_media_name(file: &str) -> Option<(Uuid, &'static str)> {
    let (id, ext) = file.split_once('.')?;
    let ext = match ext {
        "mp4" => "mp4",
        "webm" => "webm",
        other => (0..SUBTITLE_TRACKS_MAX).map(track_ext).find(|t| *t == other)?,
    };
    Some((Uuid::parse_str(id).ok()?, ext))
}

fn internal(e: impl Into<anyhow::Error>) -> AppError {
    AppError::Internal(e.into())
}

impl Uploads {
    pub fn new(config: Option<UploadConfig>) -> Self {
        if let Some(c) = &config {
            if let Err(err) = std::fs::create_dir_all(&c.dir) {
                tracing::warn!(dir = %c.dir.display(), error = %err, "upload directory unavailable");
            }
        }
        let merge_enabled = config.as_ref().is_some_and(|c| {
            std::process::Command::new(&c.ffmpeg)
                .arg("-version")
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status()
                .is_ok_and(|s| s.success())
        });
        let ffprobe = config.as_ref().map(|c| ffprobe_of(&c.ffmpeg)).filter(|p| {
            std::process::Command::new(p)
                .arg("-version")
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status()
                .is_ok_and(|s| s.success())
        });
        Self {
            converting: AtomicUsize::new(0),
            ffprobe,
            config,
            merge_enabled,
            pending: Mutex::new(HashMap::new()),
            merges: Mutex::new(HashMap::new()),
            merging: Mutex::new(HashSet::new()),
            merging_bytes: AtomicU64::new(0),
            probes: Semaphore::new(PROBES_AT_ONCE),
        }
    }

    pub fn enabled(&self) -> bool {
        self.config.is_some()
    }

    /// Separate audio, subtitles and other containers can be combined (ffmpeg runs).
    pub fn merge_enabled(&self) -> bool {
        self.merge_enabled
    }

    fn config(&self) -> Result<&UploadConfig, AppError> {
        self.config
            .as_ref()
            .ok_or_else(|| AppError::Unavailable("Uploading videos is turned off on this server".into()))
    }

    fn path(&self, id: Uuid, ext: &str) -> Result<PathBuf, AppError> {
        Ok(self.config()?.dir.join(format!("{id}.{ext}")))
    }

    /// Where a finished file lives, for serving.
    pub fn file_path(&self, id: Uuid, ext: &str) -> Option<PathBuf> {
        let path = self.path(id, ext).ok()?;
        path.is_file().then_some(path)
    }

    async fn meta(&self, id: Uuid) -> Option<UploadMeta> {
        let raw = tokio::fs::read(self.path(id, "json").ok()?).await.ok()?;
        serde_json::from_slice(&raw).ok()
    }

    async fn write_meta(&self, id: Uuid, meta: &UploadMeta) -> Result<(), AppError> {
        let json = serde_json::to_vec(meta).map_err(internal)?;
        tokio::fs::write(self.path(id, "json")?, json).await.map_err(internal)
    }

    /// Codecs, size and bitrate of a video, or `None` without ffprobe.
    async fn probe(&self, demuxer: &str, path: &Path) -> Option<MediaInfo> {
        let ffprobe = self.ffprobe.as_ref()?;
        let _permit = self.probes.acquire().await.ok()?;
        let run = tokio::process::Command::new(ffprobe)
            .args(["-v", "error", "-protocol_whitelist", "file", "-max_pixels", &MAX_PIXELS.to_string()])
            .args(["-f", demuxer])
            .args([
                "-show_entries",
                "stream=codec_type,codec_name,pix_fmt,height:format=bit_rate,duration",
            ])
            .args(["-of", "json"])
            .arg(path)
            .stdin(Stdio::null())
            .stderr(Stdio::null())
            .kill_on_drop(true)
            .output();
        let out = tokio::time::timeout(PROBE_TIMEOUT, run).await.ok()?.ok()?;
        out.status.success().then(|| media_info(&out.stdout))?
    }

    /// Starts an upload for `slug`. The caller has checked the person may add videos.
    pub async fn create(&self, slug: &str, owner: Uuid, name: &str, size: u64, kind: Kind, ip: IpAddr) -> Result<Uuid, AppError> {
        let config = self.config()?;
        let format = format_of(kind, name).ok_or_else(|| {
            AppError::validation(match kind {
                Kind::Video => "Only MP4 and WebM videos play in every browser. Convert other files to MP4 first.",
                Kind::Audio => "Audio must be an MP3, M4A, AAC, OGG or audio-only MP4 file",
                Kind::Subtitle => "Subtitles must be an SRT, VTT or ASS file",
            })
        })?;
        if !format.playable && !self.merge_enabled {
            return Err(AppError::validation(
                "Only MP4 and WebM videos play in every browser. Convert other files to MP4 first.",
            ));
        }
        if size == 0 {
            return Err(AppError::validation("That file is empty"));
        }
        let max = if kind == Kind::Subtitle {
            SUBTITLE_MAX_BYTES
        } else {
            config.max_file_bytes
        };
        if size > max {
            return Err(AppError::validation(format!(
                "That file is too big; the limit is {} MB",
                max / (1024 * 1024)
            )));
        }
        let used = stored_bytes(&config.dir).await;
        let id = Uuid::new_v4();
        let pending = Pending {
            meta: UploadMeta {
                slug: slug.to_string(),
                name: title(name),
                size,
                ext: format.ext.to_string(),
                kind,
                ready: kind == Kind::Video && format.playable,
                subtitles: false,
                tracks: Vec::new(),
                owner: Some(owner),
                info: None,
            },
            received: 0,
            scan: kind == Kind::Video && format.ext == "mp4",
            cancelled: false,
        };
        {
            // Checked and reserved under one lock, so parallel requests cannot all pass.
            let mut slots = self.pending.lock().unwrap();
            if slots.len() >= PENDING_TOTAL {
                return Err(AppError::Conflict(
                    "The server is busy with other uploads; try again in a few minutes".into(),
                ));
            }
            if slots.values().filter(|s| s.owner == owner).count() >= PENDING_PER_PERSON {
                return Err(AppError::Conflict("Finish your other uploads first".into()));
            }
            // One address must not be able to reserve all the space for itself.
            let (count, bytes) = slots
                .values()
                .filter(|s| s.ip == ip)
                .fold((0, 0), |(n, bytes), s| (n + 1, bytes + s.size));
            if count >= PENDING_PER_ADDRESS || (count > 0 && bytes + size > config.max_total_bytes / 2) {
                return Err(AppError::Conflict("Finish your other uploads first".into()));
            }
            let reserved: u64 = slots.values().map(|s| s.size).sum::<u64>() + self.merging_bytes.load(Ordering::SeqCst);
            if used + reserved + size > config.max_total_bytes {
                return Err(AppError::Conflict("The server is out of space for videos right now".into()));
            }
            slots.insert(
                id,
                Arc::new(Slot {
                    slug: slug.to_string(),
                    owner,
                    ip,
                    size,
                    created: Instant::now(),
                    active: Mutex::new(Instant::now()),
                    chunks: Arc::new(Semaphore::new(CHUNKS_AT_ONCE)),
                    received: watch::Sender::new(0),
                    early: OnceLock::new(),
                    state: tokio::sync::Mutex::new(pending),
                }),
            );
        }
        if let Err(err) = tokio::fs::File::create(self.path(id, "part")?).await {
            self.pending.lock().unwrap().remove(&id);
            return Err(internal(err));
        }
        Ok(id)
    }

    /// Whether the body of a chunk request is worth receiving, asked before
    /// reading it. `None`: [`Uploads::append`] will answer without the bytes
    /// (the file is complete, or the offset is wrong).
    pub fn expect_chunk(&self, owner: Uuid, id: Uuid, offset: u64) -> Result<Option<ChunkTicket>, AppError> {
        let Some(slot) = self.slot(id) else { return Ok(None) };
        if slot.owner != owner {
            return Err(AppError::forbidden("That upload belongs to someone else"));
        }
        if *slot.received.borrow() != offset {
            return Ok(None);
        }
        let permit = slot
            .chunks
            .clone()
            .try_acquire_owned()
            .map_err(|_| AppError::Unavailable("Still receiving the last piece of that upload".into()))?;
        Ok(Some(ChunkTicket { slot, _permit: permit }))
    }

    /// Appends one chunk at `offset`. A chunk for the wrong offset is refused
    /// with the expected one, so a client that lost a reply can resume.
    pub async fn append(&self, slug: &str, owner: Uuid, id: Uuid, offset: u64, chunk: &[u8]) -> Result<ChunkProgress, AppError> {
        let entry = self.pending.lock().unwrap().get(&id).cloned();
        let Some(entry) = entry else {
            // The reply to the last chunk got lost: the file is complete already.
            if let Some(meta) = self.meta(id).await {
                if meta.slug == slug && meta.owner.is_none_or(|o| o == owner) && offset <= meta.size {
                    return Ok(ChunkProgress {
                        received: meta.size,
                        size: meta.size,
                        done: true,
                        info: meta.info,
                        early: None,
                    });
                }
            }
            return Err(AppError::Conflict("That upload expired; start it again".into()));
        };
        if entry.owner != owner {
            return Err(AppError::forbidden("That upload belongs to someone else"));
        }
        let mut p = entry.state.lock().await;
        if p.meta.slug != slug {
            return Err(AppError::forbidden("That upload belongs to someone else"));
        }
        if p.cancelled {
            return Err(AppError::Conflict("That upload expired; start it again".into()));
        }
        if offset != p.received {
            return Err(AppError::Rejected(
                axum::http::StatusCode::CONFLICT,
                format!("expected offset {}", p.received),
            ));
        }
        if chunk.is_empty() || chunk.len() > CHUNK_BYTES || p.received + chunk.len() as u64 > p.meta.size {
            return Err(AppError::validation("That chunk does not fit the file"));
        }
        let part = self.path(id, "part")?;
        let mut file = tokio::fs::OpenOptions::new().append(true).open(&part).await.map_err(internal)?;
        file.write_all(chunk).await.map_err(internal)?;
        file.flush().await.map_err(internal)?;
        p.received += chunk.len() as u64;

        let done = p.received == p.meta.size;
        if p.scan && !done {
            match progressive::scan(&part, p.received).await {
                Ok(Scan::NeedMore) => {}
                Ok(Scan::Yes(timeline)) => {
                    p.scan = false;
                    let mut info = self.probe("mov", &part).await;
                    if let Some(i) = &mut info {
                        // ffprobe divides the bytes that are here by the full length.
                        i.kbps = Some((p.meta.size as f64 * 8.0 / 1000.0 / timeline.duration).round() as u64);
                    }
                    let _ = entry.early.set(Early { timeline, info });
                }
                Ok(Scan::No) | Err(_) => p.scan = false,
            }
        }
        entry.received.send_replace(p.received);
        let mut info = None;
        if done {
            let result = self.finish(id, &mut p.meta, &part).await;
            self.pending.lock().unwrap().remove(&id);
            result?;
            info = p.meta.info.clone();
        }
        Ok(ChunkProgress {
            received: p.received,
            size: p.meta.size,
            done,
            info,
            early: entry.early.get().filter(|_| !done).map(|e| EarlyView {
                playable: e.timeline.playable(p.received),
                duration: e.timeline.duration,
                info: e.info.clone(),
            }),
        })
    }

    async fn finish(&self, id: Uuid, meta: &mut UploadMeta, part: &Path) -> Result<(), AppError> {
        // Ingredients are checked by ffmpeg when merged (it reads them with
        // the demuxer their name promises, nothing else).
        if meta.ready && !looks_like(&meta.ext, &read_head(part).await) {
            let _ = tokio::fs::remove_file(part).await;
            return Err(AppError::validation(format!(
                "That file is not a real {} video",
                meta.ext.to_uppercase()
            )));
        }
        if meta.kind == Kind::Video {
            meta.info = self.probe(demuxer_of(Kind::Video, &meta.ext), part).await;
        }
        self.write_meta(id, meta).await?;
        let to = if meta.ready { meta.ext.as_str() } else { "src" };
        tokio::fs::rename(part, self.path(id, to)?).await.map_err(internal)
    }

    fn slot(&self, id: Uuid) -> Option<Arc<Slot>> {
        self.pending.lock().unwrap().get(&id).cloned()
    }

    /// Seconds of an unfinished video that can be watched so far; `None` when
    /// it is not being uploaded (any more).
    pub fn playable(&self, id: Uuid) -> Option<f64> {
        self.slot(id)?.playable()
    }

    /// How far an unfinished upload is; `None` when it is not being uploaded.
    pub fn progress(&self, id: Uuid) -> Option<UploadView> {
        let slot = self.slot(id)?;
        let received = *slot.received.borrow();
        Some(UploadView {
            video_id: id,
            percent: (received.saturating_mul(100) / slot.size.max(1)).min(99) as u8,
            playable: slot.playable().unwrap_or(0.0) as u32,
            stalled: slot.active.lock().unwrap().elapsed() >= STALLED,
        })
    }

    /// Uploads nothing arrives for any more, as (id, room, owner): theirs may
    /// have left the room, which ends their session and so the upload.
    pub fn quiet(&self) -> Vec<(Uuid, String, Uuid)> {
        let slots = self.pending.lock().unwrap();
        slots
            .iter()
            .filter(|(_, s)| s.active.lock().unwrap().elapsed() >= LEFT_IDLE)
            .map(|(id, s)| (*id, s.slug.clone(), s.owner))
            .collect()
    }

    /// Something to watch exists under this id.
    pub fn exists(&self, id: Uuid) -> bool {
        self.slot(id).is_some() || ["mp4", "webm"].iter().any(|e| self.file_path(id, e).is_some())
    }

    /// Serves an unfinished video to a viewer, as far as it has arrived.
    pub async fn serve_early(&self, id: Uuid, headers: &HeaderMap) -> Option<Response> {
        let slot = self.slot(id)?;
        slot.early.get()?;
        let received = slot.received.subscribe();
        let file = tokio::fs::File::open(self.path(id, "part").ok()?).await.ok()?;
        Some(progressive::serve(file, slot.size, received, headers))
    }

    /// Stops an unfinished upload of `owner` and deletes what has arrived.
    /// False when there is no such upload (it may just have finished).
    pub async fn cancel(&self, slug: &str, owner: Uuid, id: Uuid) -> Result<bool, AppError> {
        let Some(entry) = self.slot(id) else { return Ok(false) };
        if entry.owner != owner {
            return Err(AppError::forbidden("That upload belongs to someone else"));
        }
        let mut p = entry.state.lock().await;
        if p.meta.slug != slug {
            return Err(AppError::forbidden("That upload belongs to someone else"));
        }
        // The last chunk may have finished it while we waited for the lock.
        if self.pending.lock().unwrap().remove(&id).is_none() {
            return Ok(false);
        }
        p.cancelled = true;
        let _ = tokio::fs::remove_file(self.path(id, "part")?).await;
        Ok(true)
    }

    /// An upload that can be queued: finished, or far enough to start watching.
    pub async fn watchable(&self, slug: &str, id: Uuid) -> Result<UploadMeta, AppError> {
        if let Some(slot) = self.slot(id).filter(|s| s.playable().is_some_and(|p| p >= EARLY_MIN_SECS)) {
            let p = slot.state.lock().await;
            if p.meta.slug != slug {
                return Err(AppError::InvalidVideo("That upload belongs to another room".into()));
            }
            if !p.cancelled {
                return Ok(p.meta.clone());
            }
        }
        self.finished(slug, id).await
    }

    /// A finished, playable upload of this room.
    pub async fn finished(&self, slug: &str, id: Uuid) -> Result<UploadMeta, AppError> {
        let meta = self
            .meta(id)
            .await
            .filter(|m| m.ready && m.kind == Kind::Video)
            .ok_or_else(|| AppError::InvalidVideo("That upload is not finished or has expired".into()))?;
        if meta.slug != slug || self.file_path(id, &meta.ext).is_none() {
            return Err(AppError::InvalidVideo("That upload belongs to another room".into()));
        }
        Ok(meta)
    }

    /// A finished upload of `owner` in this room, of the given kind.
    async fn input(&self, slug: &str, owner: Uuid, id: Uuid, kind: Kind) -> Result<(UploadMeta, PathBuf), AppError> {
        let meta = self
            .meta(id)
            .await
            .filter(|m| m.slug == slug && m.kind == kind && m.owner.is_none_or(|o| o == owner))
            .ok_or_else(|| AppError::validation("A file to combine is missing or has expired; upload it again"))?;
        let path = self
            .file_path(id, if meta.ready { &meta.ext } else { "src" })
            .ok_or_else(|| AppError::validation("A file to combine is missing or has expired; upload it again"))?;
        Ok((meta, path))
    }

    /// Combines a video with separate audio and/or subtitles (or just puts a
    /// video from another container into MP4) in the background. Returns the
    /// id of the result; poll [`Uploads::merge_status`] for it.
    pub async fn start_merge(self: &Arc<Self>, slug: &str, owner: Uuid, req: MergeRequest) -> Result<Uuid, AppError> {
        if !self.merge_enabled {
            return Err(AppError::Unavailable("Combining files needs ffmpeg on the server".into()));
        }
        for offset in [req.audio_offset, req.subtitle_offset] {
            if !offset.is_finite() || offset.abs() > OFFSET_MAX {
                return Err(AppError::validation("Shift by at most 600 seconds"));
            }
        }
        let video = self.input(slug, owner, req.video, Kind::Video).await?;
        let audio = match req.audio {
            Some(id) => Some(self.input(slug, owner, id, Kind::Audio).await?),
            None => None,
        };
        let mut subtitle_ids: Vec<Uuid> = req.subtitle.into_iter().chain(req.subtitles.iter().copied()).collect();
        subtitle_ids.dedup();
        if subtitle_ids.len() > SUBTITLE_TRACKS_MAX {
            return Err(AppError::validation("Add at most 6 subtitle files"));
        }
        let mut subtitles = Vec::new();
        for id in &subtitle_ids {
            subtitles.push(self.input(slug, owner, *id, Kind::Subtitle).await?);
        }
        // The result is about as big as the video and the sound together.
        let config = self.config()?;
        let needed = video.0.size + audio.as_ref().map_or(0, |a| a.0.size);
        let inputs: Vec<Uuid> = [Some(req.video), req.audio]
            .into_iter()
            .flatten()
            .chain(subtitle_ids.iter().copied())
            .collect();
        let used = stored_bytes(&config.dir).await;
        let id = Uuid::new_v4();
        let space;
        {
            let mut merges = self.merges.lock().unwrap();
            let mut merging = self.merging.lock().unwrap();
            if inputs.iter().any(|i| merging.contains(i)) {
                return Err(AppError::Conflict("Those files are being combined already".into()));
            }
            if merges.values().filter(|s| matches!(s, MergeStatus::Working { .. })).count() >= MERGES_AT_ONCE {
                return Err(AppError::Conflict(
                    "The server is combining other files; try again in a few minutes".into(),
                ));
            }
            if req.convert.is_some() && self.converting.load(Ordering::SeqCst) >= CONVERTS_AT_ONCE {
                return Err(AppError::Conflict(
                    "The server is converting another video; try again when it is done".into(),
                ));
            }
            let reserved: u64 =
                self.pending.lock().unwrap().values().map(|s| s.size).sum::<u64>() + self.merging_bytes.load(Ordering::SeqCst);
            if used + reserved + needed > config.max_total_bytes {
                return Err(AppError::Conflict("The server is out of space for videos right now".into()));
            }
            space = config.max_total_bytes - used - reserved;
            self.merging_bytes.fetch_add(needed, Ordering::SeqCst);
            merges.insert(id, MergeStatus::Working { progress: None });
            if req.convert.is_some() {
                self.converting.fetch_add(1, Ordering::SeqCst);
            }
            merging.extend(inputs.iter().copied());
            merging.insert(id);
        }
        let this = self.clone();
        let slug = slug.to_string();
        tokio::spawn(async move {
            let job = Job {
                video,
                audio,
                subtitles,
                audio_offset: req.audio_offset,
                subtitle_offset: req.subtitle_offset,
                convert: req.convert,
                space,
            };
            let limit = if job.convert.is_some() { CONVERT_TIMEOUT } else { MERGE_TIMEOUT };
            let status = match tokio::time::timeout(limit, this.merge(id, &slug, owner, &job)).await {
                Ok(Ok(())) => {
                    // The ingredients are part of the result now. A video that
                    // played as it was stays: it may be in a queue already.
                    let ingredients = [Some(&job.video), job.audio.as_ref()]
                        .into_iter()
                        .flatten()
                        .chain(job.subtitles.iter());
                    for (input, ingredient) in inputs.iter().zip(ingredients) {
                        if !ingredient.0.ready {
                            this.delete(*input).await;
                        }
                    }
                    MergeStatus::Done
                }
                Ok(Err(message)) => MergeStatus::Failed { message },
                Err(_) => MergeStatus::Failed {
                    message: "Combining took too long".into(),
                },
            };
            if let MergeStatus::Failed { message } = &status {
                tracing::warn!(%id, error = %message, "merge failed");
                this.delete(id).await;
                for ext in ["mp4.part", "vtt.part"] {
                    if let Ok(p) = this.path(id, ext) {
                        let _ = tokio::fs::remove_file(p).await;
                    }
                }
            }
            this.merging_bytes.fetch_sub(needed, Ordering::SeqCst);
            if job.convert.is_some() {
                this.converting.fetch_sub(1, Ordering::SeqCst);
            }
            this.merges.lock().unwrap().insert(id, status);
            let mut merging = this.merging.lock().unwrap();
            for input in &inputs {
                merging.remove(input);
            }
            merging.remove(&id);
        });
        Ok(id)
    }

    async fn merge(&self, id: Uuid, slug: &str, owner: Uuid, job: &Job) -> Result<(), String> {
        let config = self.config().map_err(|e| e.to_string())?;
        let out = self.path(id, "mp4.part").map_err(|e| e.to_string())?;
        let (vmeta, vpath) = &job.video;
        let vdemuxer = demuxer_of(Kind::Video, &vmeta.ext);
        let vinfo = self.probe(vdemuxer, vpath).await;

        // Sound browsers cannot play (AC3, DTS, …) is turned into AAC; the
        // rest is copied, which keeps the quality and takes seconds.
        let audio_codec = match &job.audio {
            Some((ameta, apath)) => self
                .probe(demuxer_of(Kind::Audio, &ameta.ext), apath)
                .await
                .and_then(|i| i.audio_codec),
            None => vinfo.as_ref().and_then(|i| i.audio_codec.clone()),
        };
        let copy_audio = audio_codec.as_deref().is_none_or(|c| BROWSER_AUDIO.contains(&c));

        let mut args = ffmpeg_base();
        // Leave some of the processor to the rooms while re-encoding.
        let cores = std::thread::available_parallelism().map_or(2, |n| n.get());
        let threads = strs(&["-threads", &cores.saturating_sub(2).max(1).to_string()]);
        let pixels = if job.convert.is_some() { CONVERT_MAX_PIXELS } else { MAX_PIXELS };
        args.extend(strs(&["-max_pixels", &pixels.to_string()]));
        if job.convert.is_some() {
            args.extend(threads.clone());
        }
        args.extend(input(vdemuxer, vpath, 0.0));
        if let Some((ameta, apath)) = &job.audio {
            args.extend(input(demuxer_of(Kind::Audio, &ameta.ext), apath, job.audio_offset));
        }
        args.extend(["-map".into(), "0:v:0".into()]);
        args.extend(["-map".into(), if job.audio.is_some() { "1:a:0" } else { "0:a:0?" }.into()]);
        args.extend(strs(&["-sn", "-dn", "-movflags", "+faststart"]));
        let video_codec: Vec<String> = match job.convert {
            None => strs(&["-c:v", "copy"]),
            Some(convert) => {
                let (height, crf) = match convert {
                    Convert::Compatible => (1080, "21"),
                    Convert::Light => (720, "24"),
                };
                let mut v = strs(&["-c:v", "libx264", "-preset", "veryfast", "-crf", crf]);
                v.extend(strs(&["-pix_fmt", "yuv420p", "-profile:v", "high"]));
                v.extend(threads);
                v.extend(["-vf".into(), format!("scale=-2:'min({height},ih)'")]);
                v
            }
        };
        let aac = strs(&["-c:a", "aac", "-b:a", "192k", "-ac", "2"]);
        let audio_args = if copy_audio { strs(&["-c:a", "copy"]) } else { aac.clone() };
        let progress = |p: f32| {
            self.merges.lock().unwrap().insert(id, MergeStatus::Working { progress: Some(p) });
        };
        let duration = vinfo.as_ref().and_then(|i| i.duration);
        let tail = [strs(&["-fs", &job.space.to_string(), "-f", "mp4"]), vec![out.display().to_string()]].concat();
        let first = [&args[..], &video_codec, &audio_args, &tail].concat();
        if let Err(first_err) = run_progress(&config.ffmpeg, &first, duration, &progress).await {
            // Sound the MP4 box cannot carry as it is (Vorbis, some Opus).
            let second = [&args[..], &video_codec, &aac, &tail].concat();
            run_progress(&config.ffmpeg, &second, duration, &progress)
                .await
                .map_err(|second_err| {
                    tracing::debug!(first = %first_err, second = %second_err, "ffmpeg could not combine the files");
                    if job.convert.is_some() {
                        "That video could not be converted.".to_string()
                    } else {
                        "Those files could not be combined. Check that the video and audio belong together.".to_string()
                    }
                })?;
        }

        // ffmpeg stops quietly at the size limit, which would cut the film short.
        let written = tokio::fs::metadata(&out).await.map(|m| m.len()).unwrap_or(0);
        if written + (1 << 20) >= job.space {
            return Err("The server is out of space for videos right now".into());
        }

        let tracks = self.convert_subtitles(id, job, &config.ffmpeg).await?;
        tokio::fs::rename(&out, self.path(id, "mp4").map_err(|e| e.to_string())?)
            .await
            .map_err(|e| e.to_string())?;
        let size = tokio::fs::metadata(self.path(id, "mp4").map_err(|e| e.to_string())?)
            .await
            .map(|m| m.len())
            .unwrap_or(0);
        let meta = UploadMeta {
            slug: slug.to_string(),
            name: vmeta.name.clone(),
            size,
            ext: "mp4".into(),
            kind: Kind::Video,
            ready: true,
            subtitles: !tracks.is_empty(),
            tracks,
            owner: Some(owner),
            info: None,
        };
        self.write_meta(id, &meta).await.map_err(|e| e.to_string())
    }

    /// Writes `<id>.vtt` (and `<id>.<n>.vtt`) from the subtitle files, or
    /// else from text subtitles inside the video (MKV downloads often carry
    /// them). Subtitle files in other encodings (GBK Chinese, Windows-1252…)
    /// are turned into UTF-8 first, so their letters are not garbled.
    async fn convert_subtitles(&self, id: Uuid, job: &Job, ffmpeg: &str) -> Result<Vec<TrackMeta>, String> {
        let err = |e: AppError| e.to_string();
        if job.subtitles.is_empty() {
            let out = self.path(id, "vtt.part").map_err(err)?;
            let (meta, path) = &job.video;
            let mut args = ffmpeg_base();
            args.extend(input(demuxer_of(Kind::Video, &meta.ext), path, job.subtitle_offset));
            args.extend(strs(&["-map", "0:s:0", "-f", "webvtt"]));
            args.push(out.display().to_string());
            return match run(ffmpeg, &args).await {
                Ok(()) => {
                    tokio::fs::rename(&out, self.path(id, "vtt").map_err(err)?)
                        .await
                        .map_err(|e| e.to_string())?;
                    Ok(vec![TrackMeta::default()])
                }
                Err(_) => {
                    let _ = tokio::fs::remove_file(&out).await;
                    Ok(Vec::new())
                }
            };
        }
        let mut tracks = Vec::new();
        for (n, (meta, path)) in job.subtitles.iter().enumerate() {
            let raw = tokio::fs::read(path).await.map_err(|e| e.to_string())?;
            let (text, encoding) = to_utf8(&raw);
            let utf8 = self.path(id, "sub.part").map_err(err)?;
            tokio::fs::write(&utf8, text.as_bytes()).await.map_err(|e| e.to_string())?;
            let out = self.path(id, "vtt.part").map_err(err)?;
            let mut args = ffmpeg_base();
            args.extend(strs(&["-sub_charenc", "UTF-8"]));
            args.extend(input(demuxer_of(Kind::Subtitle, &meta.ext), &utf8, job.subtitle_offset));
            args.extend(strs(&["-map", "0:s:0", "-f", "webvtt"]));
            args.push(out.display().to_string());
            let result = run(ffmpeg, &args).await;
            let _ = tokio::fs::remove_file(&utf8).await;
            if let Err(e) = result {
                let _ = tokio::fs::remove_file(&out).await;
                for k in 0..n {
                    if let Ok(p) = self.path(id, track_ext(k)) {
                        let _ = tokio::fs::remove_file(p).await;
                    }
                }
                tracing::debug!(error = %e, "subtitle conversion failed");
                return Err("That subtitle file could not be read".into());
            }
            tokio::fs::rename(&out, self.path(id, track_ext(n)).map_err(err)?)
                .await
                .map_err(|e| e.to_string())?;
            tracks.push(TrackMeta {
                lang: guess_lang(&meta.name, encoding),
            });
        }
        Ok(tracks)
    }

    /// Where a merge stands. `None` when the id is unknown here.
    pub async fn merge_status(&self, slug: &str, id: Uuid) -> Option<MergeStatus> {
        let status = self.merges.lock().unwrap().get(&id).cloned();
        match status {
            Some(MergeStatus::Done) | None => self.finished(slug, id).await.ok().map(|_| MergeStatus::Done),
            other => other,
        }
    }

    async fn delete(&self, id: Uuid) {
        for ext in ["json", "src", "mp4", "webm", "sub.part"]
            .into_iter()
            .chain((0..SUBTITLE_TRACKS_MAX).map(track_ext))
        {
            if let Ok(p) = self.path(id, ext) {
                let _ = tokio::fs::remove_file(p).await;
            }
        }
    }

    /// Gives up uploads that stopped arriving, freeing the space they reserved.
    pub async fn expire_pending(&self) {
        self.expire_idle(IDLE_PART).await;
    }

    async fn expire_idle(&self, idle: Duration) {
        let expired: Vec<(Uuid, Arc<Slot>)> = {
            let slots = self.pending.lock().unwrap();
            slots
                .iter()
                .filter(|(_, s)| s.expired(idle))
                .map(|(id, s)| (*id, s.clone()))
                .collect()
        };
        for (id, slot) in expired {
            // Busy means bytes are being written right now: look again later.
            let Ok(mut p) = slot.state.try_lock() else { continue };
            if self.pending.lock().unwrap().remove(&id).is_none() {
                continue;
            }
            p.cancelled = true;
            if let Ok(part) = self.path(id, "part") {
                let _ = tokio::fs::remove_file(part).await;
            }
            tracing::info!(%id, "abandoned upload removed");
        }
    }

    /// Deletes expired files and abandoned uploads. `in_use` are uploads that
    /// a loaded room has queued or playing: they are kept, and their clock
    /// restarts, so a film never disappears halfway through.
    pub async fn sweep(&self, in_use: &HashSet<Uuid>) {
        let Some(config) = &self.config else { return };
        let now = SystemTime::now();
        self.expire_pending().await;
        self.merges.lock().unwrap().retain(|_, s| matches!(s, MergeStatus::Working { .. }));
        let live: HashSet<Uuid> = self.pending.lock().unwrap().keys().copied().collect();
        let busy = self.merging.lock().unwrap().clone();
        let Ok(mut dir) = tokio::fs::read_dir(&config.dir).await else {
            return;
        };
        while let Ok(Some(entry)) = dir.next_entry().await {
            let path = entry.path();
            let Some((stem, ext)) = path.file_name().and_then(|n| n.to_str()).and_then(|n| n.split_once('.')) else {
                continue;
            };
            let Ok(id) = Uuid::parse_str(stem) else { continue };
            if busy.contains(&id) {
                continue;
            }
            if in_use.contains(&id) {
                touch(&path);
                continue;
            }
            let age = entry
                .metadata()
                .await
                .ok()
                .and_then(|m| m.modified().ok())
                .and_then(|m| now.duration_since(m).ok())
                .unwrap_or_default();
            let expired = match ext {
                "part" | "mp4.part" | "vtt.part" | "sub.part" => !live.contains(&id) && age >= STALE_PART,
                "src" => age >= STALE_PART,
                "mp4" | "webm" | "json" => age >= config.ttl,
                e if (0..SUBTITLE_TRACKS_MAX).any(|n| track_ext(n) == e) => age >= config.ttl,
                _ => false,
            };
            if expired {
                if let Err(err) = tokio::fs::remove_file(&path).await {
                    tracing::warn!(error = %err, "could not delete an expired upload");
                } else {
                    tracing::debug!(%id, ext, "expired upload deleted");
                }
            }
        }
    }
}

struct Job {
    video: (UploadMeta, PathBuf),
    audio: Option<(UploadMeta, PathBuf)>,
    subtitles: Vec<(UploadMeta, PathBuf)>,
    audio_offset: f64,
    subtitle_offset: f64,
    convert: Option<Convert>,
    /// The result may not get bigger than this.
    space: u64,
}

/// ffprobe next to the configured ffmpeg (`/opt/bin/ffmpeg` → `/opt/bin/ffprobe`).
fn ffprobe_of(ffmpeg: &str) -> String {
    let path = Path::new(ffmpeg);
    match path.file_name().and_then(|n| n.to_str()) {
        Some(name) if name.contains("ffmpeg") => path.with_file_name(name.replace("ffmpeg", "ffprobe")).display().to_string(),
        _ => "ffprobe".into(),
    }
}

/// Reads ffprobe's JSON (`-show_entries stream=…:format=…`).
fn media_info(json: &[u8]) -> Option<MediaInfo> {
    let v: serde_json::Value = serde_json::from_slice(json).ok()?;
    let streams = v.get("streams")?.as_array()?;
    let of = |kind: &str| streams.iter().find(|s| s.get("codec_type").and_then(|t| t.as_str()) == Some(kind));
    let video = of("video");
    let audio = of("audio");
    let video_codec = video.and_then(|s| s.get("codec_name")?.as_str()).map(str::to_string);
    let audio_codec = audio.and_then(|s| s.get("codec_name")?.as_str()).map(str::to_string);
    let pix_fmt = video.and_then(|s| s.get("pix_fmt")?.as_str()).unwrap_or("");
    let deep = pix_fmt.contains("10") || pix_fmt.contains("12");
    let format = v.get("format");
    let number = |key: &str| format.and_then(|f| f.get(key)?.as_str()?.parse::<f64>().ok());
    Some(MediaInfo {
        video_ok: video_codec.as_deref().is_some_and(|c| BROWSER_VIDEO.contains(&c)) && !deep,
        audio_ok: audio_codec.as_deref().is_none_or(|c| BROWSER_AUDIO.contains(&c)),
        video_codec,
        audio_codec,
        kbps: number("bit_rate").map(|b| (b / 1000.0).round() as u64),
        height: video.and_then(|s| s.get("height")?.as_u64()).map(|h| h as u32),
        duration: number("duration").filter(|d| d.is_finite() && *d > 0.0),
    })
}

/// Text of a subtitle file as UTF-8, whatever it was saved in, and the
/// encoding it was in.
fn to_utf8(raw: &[u8]) -> (String, &'static encoding_rs::Encoding) {
    if let Some((encoding, bom)) = encoding_rs::Encoding::for_bom(raw) {
        return (encoding.decode_without_bom_handling(&raw[bom..]).0.into_owned(), encoding);
    }
    if let Ok(text) = std::str::from_utf8(raw) {
        return (text.to_string(), encoding_rs::UTF_8);
    }
    let mut detector = chardetng::EncodingDetector::new(chardetng::Iso2022JpDetection::Deny);
    detector.feed(raw, true);
    let encoding = detector.guess(None, chardetng::Utf8Detection::Deny);
    (encoding.decode_without_bom_handling(raw).0.into_owned(), encoding)
}

/// The language of a subtitle file, from tags in its name (`film.id.srt`,
/// `film [ENG].srt`, `film.chs.ass`) or else a Chinese text encoding.
fn guess_lang(name: &str, encoding: &'static encoding_rs::Encoding) -> Option<String> {
    // The stored name may have lost its extension already; extensions never match a tag.
    let lower = name.to_lowercase();
    for word in lower.split(|c: char| !c.is_alphanumeric()).rev() {
        let lang = match word {
            "id" | "ind" | "indo" | "indonesia" | "indonesian" | "bahasa" => "id",
            "en" | "eng" | "english" => "en",
            "zh" | "chi" | "zho" | "chs" | "cht" | "chinese" | "简体" | "繁体" | "中文" | "sc" | "tc" => "zh",
            "ms" | "may" | "malay" | "melayu" => "ms",
            "ja" | "jpn" | "japanese" => "ja",
            "ko" | "kor" | "korean" => "ko",
            _ => continue,
        };
        return Some(lang.into());
    }
    if [encoding_rs::GBK, encoding_rs::GB18030, encoding_rs::BIG5].contains(&encoding) {
        return Some("zh".into());
    }
    None
}

fn strs(items: &[&str]) -> Vec<String> {
    items.iter().map(|s| s.to_string()).collect()
}

/// Uploaded files are untrusted: ffmpeg may read only local files, and each
/// input is opened with the demuxer its name promises, so a "subtitle" that is
/// really a playlist cannot make ffmpeg fetch URLs or other files.
fn ffmpeg_base() -> Vec<String> {
    strs(&[
        "-nostdin",
        "-hide_banner",
        "-loglevel",
        "error",
        "-y",
        "-protocol_whitelist",
        "file",
    ])
}

fn input(demuxer: &str, path: &Path, offset: f64) -> Vec<String> {
    let mut args = Vec::new();
    if offset != 0.0 {
        args.extend(["-itsoffset".to_string(), format!("{offset:.3}")]);
    }
    args.extend(["-f".to_string(), demuxer.to_string(), "-i".to_string(), path.display().to_string()]);
    args
}

/// Runs ffmpeg and reports how far it got (0–1) when the length is known.
async fn run_progress(ffmpeg: &str, args: &[String], duration: Option<f64>, on: &(dyn Fn(f32) + Sync)) -> Result<(), String> {
    use tokio::io::{AsyncBufReadExt, AsyncReadExt, BufReader};
    let Some(total) = duration else {
        return run(ffmpeg, args).await;
    };
    let mut child = tokio::process::Command::new(ffmpeg)
        .args(["-progress", "pipe:1", "-nostats"])
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .spawn()
        .map_err(|e| e.to_string())?;
    let mut stderr = child.stderr.take().ok_or("no stderr")?;
    let errors = tokio::spawn(async move {
        let mut buf = Vec::new();
        let _ = stderr.read_to_end(&mut buf).await;
        buf
    });
    if let Some(stdout) = child.stdout.take() {
        let mut lines = BufReader::new(stdout).lines();
        while let Ok(Some(line)) = lines.next_line().await {
            if let Some(us) = line.strip_prefix("out_time_us=").and_then(|v| v.parse::<f64>().ok()) {
                on(((us / 1e6) / total).clamp(0.0, 1.0) as f32);
            }
        }
    }
    let status = child.wait().await.map_err(|e| e.to_string())?;
    let stderr = errors.await.unwrap_or_default();
    if status.success() {
        Ok(())
    } else {
        Err(String::from_utf8_lossy(&stderr).chars().take(500).collect())
    }
}

async fn run(ffmpeg: &str, args: &[String]) -> Result<(), String> {
    let out = tokio::process::Command::new(ffmpeg)
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .output()
        .await
        .map_err(|e| e.to_string())?;
    if out.status.success() {
        Ok(())
    } else {
        Err(String::from_utf8_lossy(&out.stderr).chars().take(500).collect())
    }
}

async fn read_head(path: &Path) -> Vec<u8> {
    use tokio::io::AsyncReadExt;
    let mut head = vec![0u8; 16];
    let Ok(mut file) = tokio::fs::File::open(path).await else {
        return Vec::new();
    };
    let n = file.read(&mut head).await.unwrap_or(0);
    head.truncate(n);
    head
}

/// Bytes stored, without uploads in progress (`<id>.part`): those are
/// reserved at their full size instead.
async fn stored_bytes(dir: &Path) -> u64 {
    let mut total = 0;
    if let Ok(mut entries) = tokio::fs::read_dir(dir).await {
        while let Ok(Some(entry)) = entries.next_entry().await {
            let name = entry.file_name();
            let in_progress = name.to_str().and_then(|n| n.split_once('.')).is_some_and(|(_, ext)| ext == "part");
            if !in_progress {
                total += entry.metadata().await.map(|m| m.len()).unwrap_or(0);
            }
        }
    }
    total
}

/// Restarts a file's expiry clock.
fn touch(path: &Path) {
    if let Ok(file) = std::fs::File::options().append(true).open(path) {
        let _ = file.set_modified(SystemTime::now());
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const HOME: IpAddr = IpAddr::V4(std::net::Ipv4Addr::new(192, 0, 2, 1));

    fn uploads(dir: &Path, max_file_bytes: u64) -> Arc<Uploads> {
        Arc::new(Uploads::new(Some(UploadConfig {
            dir: dir.to_path_buf(),
            max_file_bytes,
            max_total_bytes: 64 * 1024 * 1024,
            ttl: Duration::from_secs(3600),
            ffmpeg: "ffmpeg".into(),
        })))
    }

    fn temp_dir() -> PathBuf {
        let dir = std::env::temp_dir().join(format!("partello-uploads-{}", Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    const MP4: &[u8] = b"\0\0\0\x18ftypisom\0\0\0\0rest-of-the-video";

    fn ext(kind: Kind, name: &str) -> Option<(&'static str, bool)> {
        format_of(kind, name).map(|f| (f.ext, f.playable))
    }

    #[test]
    fn names_and_formats() {
        assert_eq!(ext(Kind::Video, "Film.MP4"), Some(("mp4", true)));
        assert_eq!(ext(Kind::Video, "clip.m4v"), Some(("mp4", true)));
        assert_eq!(ext(Kind::Video, "clip.webm"), Some(("webm", true)));
        assert_eq!(ext(Kind::Video, "movie.mkv"), Some(("mkv", false)));
        assert_eq!(ext(Kind::Video, "noext"), None);
        assert_eq!(ext(Kind::Video, "song.mp3"), None);
        // Some downloads keep the sound in its own .mp4.
        assert_eq!(ext(Kind::Audio, "sound-only.mp4"), Some(("m4a", false)));
        assert_eq!(ext(Kind::Audio, "song.mp3"), Some(("mp3", false)));
        assert_eq!(ext(Kind::Subtitle, "subs.ass"), Some(("ass", false)));
        assert_eq!(ext(Kind::Subtitle, "subs.mp4"), None);
        assert_eq!(title("My Movie (2026).mp4"), "My Movie (2026)");
        assert_eq!(title(".mp4"), "Video");
        assert_eq!(title("C:\\Videos\\trip.webm"), "trip");
        assert!(looks_like("mp4", MP4));
        assert!(!looks_like("mp4", b"<html>not a video</html>"));
        assert!(looks_like("webm", &[0x1A, 0x45, 0xDF, 0xA3, 0x01]));
        let id = Uuid::new_v4();
        assert_eq!(parse_media_name(&format!("{id}.mp4")), Some((id, "mp4")));
        assert_eq!(parse_media_name(&format!("{id}.vtt")), Some((id, "vtt")));
        assert_eq!(parse_media_name(&format!("{id}.2.vtt")), Some((id, "2.vtt")));
        assert_eq!(parse_media_name(&format!("{id}.9.vtt")), None);
        assert_eq!(parse_media_name(&format!("{id}.sub.part")), None);
        assert_eq!(parse_media_name(&format!("{id}.json")), None);
        assert_eq!(parse_media_name(&format!("{id}.src")), None);
        assert_eq!(parse_media_name("../etc/passwd.mp4"), None);
    }

    #[test]
    fn ffmpeg_reads_only_local_files_with_the_promised_format() {
        let mut args = ffmpeg_base();
        args.extend(input("srt", Path::new("/x/a.src"), -1.5));
        let line = args.join(" ");
        assert!(line.contains("-protocol_whitelist file"));
        assert!(line.ends_with("-itsoffset -1.500 -f srt -i /x/a.src"));
    }

    #[tokio::test]
    async fn uploads_in_chunks_and_resumes() {
        let dir = temp_dir();
        let up = uploads(&dir, 64);
        let me = Uuid::new_v4();
        let id = up
            .create("room", me, "clip.mp4", MP4.len() as u64, Kind::Video, HOME)
            .await
            .unwrap();

        let first = up.append("room", me, id, 0, &MP4[..10]).await.unwrap();
        assert_eq!((first.received, first.done), (10, false));
        // A resend of the same chunk (lost reply) is refused with the right offset.
        let err = up.append("room", me, id, 0, &MP4[..10]).await.unwrap_err();
        assert!(matches!(err, AppError::Rejected(_, ref m) if m == "expected offset 10"));
        // Someone else cannot write into it.
        assert!(up.append("room", Uuid::new_v4(), id, 10, &MP4[10..]).await.is_err());

        let last = up.append("room", me, id, 10, &MP4[10..]).await.unwrap();
        assert!(last.done);
        let meta = up.finished("room", id).await.unwrap();
        assert_eq!(meta.name, "clip");
        assert_eq!(meta.media_url(id), format!("/api/media/{id}.mp4"));
        assert_eq!(meta.subtitle_url(id), None);
        assert!(up.file_path(id, "mp4").is_some());
        assert!(up.finished("other-room", id).await.is_err());
        // The reply to the last chunk got lost and it is sent again: done, not an error.
        let again = up.append("room", me, id, 10, &MP4[10..]).await.unwrap();
        assert!(again.done);
        assert!(up.append("room", Uuid::new_v4(), id, 10, &MP4[10..]).await.is_err());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[tokio::test]
    async fn limits_pending_uploads_and_space() {
        let dir = temp_dir();
        let up = uploads(&dir, 40 * 1024 * 1024);
        let me = Uuid::new_v4();
        up.create("room", me, "a.mp4", 10, Kind::Video, HOME).await.unwrap();
        up.create("room", me, "b.mp4", 10, Kind::Video, HOME).await.unwrap();
        assert!(matches!(
            up.create("room", me, "c.mp4", 10, Kind::Video, HOME).await,
            Err(AppError::Conflict(_))
        ));
        // Space promised to pending uploads counts: 2 × 40 MB do not fit in 64 MB.
        let other = Uuid::new_v4();
        up.create("room", other, "d.mp4", 40 * 1024 * 1024, Kind::Video, IpAddr::from([192, 0, 2, 2]))
            .await
            .unwrap();
        assert!(matches!(
            up.create(
                "room",
                Uuid::new_v4(),
                "e.mp4",
                40 * 1024 * 1024,
                Kind::Video,
                IpAddr::from([192, 0, 2, 3])
            )
            .await,
            Err(AppError::Conflict(_))
        ));
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[tokio::test]
    async fn sweep_keeps_videos_in_use() {
        let dir = temp_dir();
        let up = Arc::new(Uploads::new(Some(UploadConfig {
            dir: dir.clone(),
            max_file_bytes: 64,
            max_total_bytes: 1024,
            ttl: Duration::ZERO,
            ffmpeg: "ffmpeg".into(),
        })));
        let me = Uuid::new_v4();
        let queued = put_file(&up, me, "queued.mp4", Kind::Video, MP4).await;
        let old = put_file(&up, me, "old.mp4", Kind::Video, MP4).await;
        up.sweep(&HashSet::from([queued])).await;
        assert!(up.finished("room", queued).await.is_ok());
        assert!(up.finished("room", old).await.is_err());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[tokio::test]
    async fn refuses_fakes_and_oversized_files() {
        let dir = temp_dir();
        let up = uploads(&dir, 64);
        let me = Uuid::new_v4();
        assert!(up.create("room", me, "big.mp4", 65, Kind::Video, HOME).await.is_err());
        assert!(up.create("room", me, "movie.avi", 10, Kind::Video, HOME).await.is_err());

        let fake = b"<html>surprise</html>";
        let id = up
            .create("room", me, "fake.mp4", fake.len() as u64, Kind::Video, HOME)
            .await
            .unwrap();
        assert!(up.append("room", me, id, 0, fake).await.is_err());
        assert!(up.finished("room", id).await.is_err());
        assert!(up.file_path(id, "mp4").is_none());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[tokio::test]
    async fn disabled_without_a_directory() {
        let up = Uploads::new(None);
        assert!(!up.enabled());
        assert!(matches!(
            up.create("room", Uuid::new_v4(), "a.mp4", 10, Kind::Video, HOME).await,
            Err(AppError::Unavailable(_))
        ));
    }

    async fn put_file(up: &Uploads, me: Uuid, name: &str, kind: Kind, bytes: &[u8]) -> Uuid {
        let id = up.create("room", me, name, bytes.len() as u64, kind, HOME).await.unwrap();
        assert!(up.append("room", me, id, 0, bytes).await.unwrap().done);
        id
    }

    fn ffmpeg(args: &[&str]) {
        let ok = std::process::Command::new("ffmpeg")
            .args(["-nostdin", "-loglevel", "error", "-y"])
            .args(args)
            .status()
            .unwrap()
            .success();
        assert!(ok, "ffmpeg {args:?}");
    }

    /// A silent video, its sound in a separate audio-only MP4, and ASS
    /// subtitles (how some downloads arrive) become one playable MP4
    /// with WebVTT subtitles. Needs ffmpeg; skipped without it.
    #[test]
    fn subtitles_become_utf8_and_get_a_language() {
        let (gbk, _, _) = encoding_rs::GBK.encode("1\n00:00:01,000 --> 00:00:02,000\n大家好，欢迎来看电影。我们一起看吧。\n");
        let (text, enc) = to_utf8(&gbk);
        assert!(text.contains("大家好"), "{text}");
        assert_eq!(guess_lang("film.srt", enc).as_deref(), Some("zh"));
        let (latin, _, _) = encoding_rs::WINDOWS_1252.encode("1\n00:00:01,000 --> 00:00:02,000\nCafé, déjà vu, naïve façade.\n");
        assert!(to_utf8(&latin).0.contains("déjà"));
        let mut bom = vec![0xEF, 0xBB, 0xBF];
        bom.extend_from_slice("Halo".as_bytes());
        assert_eq!(to_utf8(&bom).0, "Halo");
        let utf8 = encoding_rs::UTF_8;
        assert_eq!(guess_lang("Movie.2024.id.srt", utf8).as_deref(), Some("id"));
        assert_eq!(guess_lang("Movie [ENG].srt", utf8).as_deref(), Some("en"));
        assert_eq!(guess_lang("movie.chs.ass", utf8).as_deref(), Some("zh"));
        assert_eq!(guess_lang("movie.srt", utf8), None);
    }

    #[test]
    fn reads_what_ffprobe_says() {
        let json = br#"{"streams":[{"codec_name":"hevc","codec_type":"video","pix_fmt":"yuv420p10le","height":2160},{"codec_name":"eac3","codec_type":"audio"}],"format":{"duration":"5400.5","bit_rate":"12000000"}}"#;
        let info = media_info(json).unwrap();
        assert!(!info.video_ok && !info.audio_ok);
        assert_eq!(info.kbps, Some(12000));
        assert_eq!(info.height, Some(2160));
        let json = br#"{"streams":[{"codec_name":"h264","codec_type":"video","pix_fmt":"yuv420p"},{"codec_name":"aac","codec_type":"audio"}],"format":{}}"#;
        let info = media_info(json).unwrap();
        assert!(info.video_ok && info.audio_ok && info.duration.is_none());
        assert_eq!(ffprobe_of("/opt/bin/ffmpeg"), "/opt/bin/ffprobe");
        assert_eq!(ffprobe_of("ffmpeg"), "ffprobe");
    }

    #[tokio::test]
    async fn fixes_sound_converts_video_and_keeps_every_subtitle() {
        let dir = temp_dir();
        let up = uploads(&dir, 16 * 1024 * 1024);
        if !up.merge_enabled() || up.ffprobe.is_none() {
            eprintln!("ffmpeg/ffprobe not found; skipping");
            return;
        }
        // 10-bit H.264 with AC3 sound in MKV: browsers show neither.
        let mkv = dir.join("film.mkv");
        ffmpeg(&[
            "-f",
            "lavfi",
            "-i",
            "testsrc2=size=320x180:rate=15",
            "-f",
            "lavfi",
            "-i",
            "sine=frequency=440",
            "-t",
            "2",
            "-c:v",
            "libx264",
            "-pix_fmt",
            "yuv420p10le",
            "-c:a",
            "ac3",
            mkv.to_str().unwrap(),
        ]);
        let me = Uuid::new_v4();
        let bytes = std::fs::read(&mkv).unwrap();
        let v = up
            .create("room", me, "Film.mkv", bytes.len() as u64, Kind::Video, HOME)
            .await
            .unwrap();
        let progress = up.append("room", me, v, 0, &bytes).await.unwrap();
        let info = progress.info.expect("a finished video is inspected");
        assert!(!info.video_ok && !info.audio_ok, "{info:?}");
        assert_eq!(info.audio_codec.as_deref(), Some("ac3"));

        let (gbk, _, _) = encoding_rs::GBK.encode("1\n00:00:00,500 --> 00:00:01,500\n大家好，欢迎！\n");
        let zh = put_file(&up, me, "film.chs.srt", Kind::Subtitle, &gbk).await;
        let id_sub = put_file(
            &up,
            me,
            "film.id.srt",
            Kind::Subtitle,
            b"1\n00:00:00,500 --> 00:00:01,500\nHalo semua\n",
        )
        .await;
        let id = up
            .start_merge(
                "room",
                me,
                MergeRequest {
                    video: v,
                    audio: None,
                    subtitle: None,
                    subtitles: vec![id_sub, zh],
                    convert: Some(Convert::Light),
                    audio_offset: 0.0,
                    subtitle_offset: 0.0,
                },
            )
            .await
            .unwrap();
        let mut status = MergeStatus::Working { progress: None };
        for _ in 0..600 {
            status = up.merge_status("room", id).await.unwrap();
            if !matches!(status, MergeStatus::Working { .. }) {
                break;
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        assert_eq!(status, MergeStatus::Done);
        let meta = up.finished("room", id).await.unwrap();
        let tracks = meta.subtitle_tracks(id);
        assert_eq!(tracks.len(), 2);
        assert_eq!(tracks[0].lang.as_deref(), Some("id"));
        assert_eq!(tracks[1].lang.as_deref(), Some("zh"));
        assert!(tracks[1].url.ends_with(".1.vtt"));
        let vtt = std::fs::read_to_string(up.file_path(id, "1.vtt").unwrap()).unwrap();
        assert!(vtt.contains("大家好"), "{vtt}");
        let info = up.probe("mov", &up.file_path(id, "mp4").unwrap()).await.unwrap();
        assert!(info.video_ok && info.audio_ok, "{info:?}");
        assert_eq!(info.audio_codec.as_deref(), Some("aac"));
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[tokio::test]
    async fn merges_separate_audio_and_subtitles() {
        let dir = temp_dir();
        let up = uploads(&dir, 16 * 1024 * 1024);
        if !up.merge_enabled() {
            eprintln!("ffmpeg not found; skipping");
            return;
        }
        let video = dir.join("silent.mp4");
        let audio = dir.join("sound.mp4");
        ffmpeg(&[
            "-f",
            "lavfi",
            "-i",
            "testsrc2=size=320x180:rate=15",
            "-t",
            "3",
            "-c:v",
            "libx264",
            "-pix_fmt",
            "yuv420p",
            "-an",
            video.to_str().unwrap(),
        ]);
        ffmpeg(&[
            "-f",
            "lavfi",
            "-i",
            "sine=frequency=440",
            "-t",
            "3",
            "-c:a",
            "aac",
            "-vn",
            audio.to_str().unwrap(),
        ]);
        let ass = "[Script Info]\nScriptType: v4.00+\n\n[V4+ Styles]\nFormat: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding\nStyle: Default,Arial,20,&H00FFFFFF,&H000000FF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,1,0,2,10,10,10,1\n\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\nDialogue: 0,0:00:00.50,0:00:02.00,Default,,0,0,0,,Halo semuanya\n";

        let me = Uuid::new_v4();
        let v = put_file(&up, me, "Film.mp4", Kind::Video, &std::fs::read(&video).unwrap()).await;
        let a = put_file(&up, me, "n2608-audio.mp4", Kind::Audio, &std::fs::read(&audio).unwrap()).await;
        let s = put_file(&up, me, "615ebba8.ass", Kind::Subtitle, ass.as_bytes()).await;
        assert!(up.finished("room", a).await.is_err(), "audio alone is not a video");

        let req = || MergeRequest {
            video: v,
            audio: Some(a),
            subtitle: Some(s),
            subtitles: Vec::new(),
            convert: None,
            audio_offset: 0.0,
            subtitle_offset: 1.0,
        };
        assert!(
            up.start_merge("room", Uuid::new_v4(), req()).await.is_err(),
            "only the uploader merges"
        );
        let id = up.start_merge("room", me, req()).await.unwrap();
        assert!(
            matches!(up.start_merge("room", me, req()).await, Err(AppError::Conflict(_))),
            "the same files are combined once at a time"
        );
        let mut status = MergeStatus::Working { progress: None };
        for _ in 0..100 {
            status = up.merge_status("room", id).await.unwrap();
            if !matches!(status, MergeStatus::Working { .. }) {
                break;
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        assert_eq!(status, MergeStatus::Done);
        let meta = up.finished("room", id).await.unwrap();
        assert_eq!(meta.name, "Film");
        assert_eq!(meta.subtitle_url(id), Some(format!("/api/media/{id}.vtt")));
        let vtt = std::fs::read_to_string(up.file_path(id, "vtt").unwrap()).unwrap();
        assert!(vtt.starts_with("WEBVTT"), "{vtt}");
        assert!(vtt.contains("00:01.500 --> 00:03.000"), "shifted by a second: {vtt}");
        assert!(vtt.contains("Halo semuanya"));

        let probe = std::process::Command::new("ffprobe")
            .args(["-v", "error", "-show_entries", "stream=codec_type", "-of", "csv=p=0"])
            .arg(up.file_path(id, "mp4").unwrap())
            .output()
            .unwrap();
        let streams = String::from_utf8_lossy(&probe.stdout);
        assert!(streams.contains("video") && streams.contains("audio"), "{streams}");
        // The parts were used up; the playable video stays (it may be queued).
        assert!(up.file_path(a, "src").is_none());
        assert!(up.finished("room", v).await.is_ok());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[tokio::test]
    async fn abandoned_uploads_free_their_space() {
        let dir = std::env::temp_dir().join(format!("partello-idle-{}", Uuid::new_v4()));
        let up = uploads(&dir, 1000);
        let me = Uuid::new_v4();
        let id = up.create("room", me, "a.mp4", 900, Kind::Video, HOME).await.unwrap();
        up.expire_pending().await;
        let ticket = up.expect_chunk(me, id, 0).unwrap().expect("still expected");
        assert!(up.expect_chunk(me, id, 5).unwrap().is_none(), "wrong offset: not worth reading");
        assert!(up.expect_chunk(Uuid::new_v4(), id, 0).is_err(), "someone else's");
        let second = up.expect_chunk(me, id, 0).unwrap();
        assert!(up.expect_chunk(me, id, 0).is_err(), "a third copy of the same piece");
        drop((ticket, second));
        up.expire_idle(Duration::ZERO).await;
        assert!(up.pending.lock().unwrap().is_empty());
        assert!(!dir.join(format!("{id}.part")).exists());
        assert!(up.append("room", me, id, 0, b"x").await.is_err());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[tokio::test]
    async fn one_address_cannot_take_every_upload_slot() {
        let dir = std::env::temp_dir().join(format!("partello-addr-{}", Uuid::new_v4()));
        let up = uploads(&dir, 1000);
        for _ in 0..PENDING_PER_ADDRESS {
            up.create("room", Uuid::new_v4(), "a.mp4", 1, Kind::Video, HOME).await.unwrap();
        }
        assert!(up.create("room", Uuid::new_v4(), "a.mp4", 1, Kind::Video, HOME).await.is_err());
        let other = IpAddr::from([192, 0, 2, 2]);
        assert!(up.create("room", Uuid::new_v4(), "a.mp4", 1, Kind::Video, other).await.is_ok());
        std::fs::remove_dir_all(dir).unwrap();
    }
}
