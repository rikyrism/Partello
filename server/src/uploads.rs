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
    path::{Path, PathBuf},
    process::Stdio,
    sync::{Arc, Mutex},
    time::{Duration, SystemTime},
};

use serde::{Deserialize, Serialize};
use tokio::io::AsyncWriteExt;
use uuid::Uuid;

use crate::error::AppError;

/// Largest chunk a client may send in one request.
pub const CHUNK_BYTES: usize = 16 * 1024 * 1024;
/// Unfinished uploads (counted from their start, so trickling bytes does not
/// keep one alive) and unused ingredients are dropped after this long.
const STALE_PART: Duration = Duration::from_secs(6 * 3600);
/// ffmpeg merges running at once on the server.
const MERGES_AT_ONCE: usize = 2;
/// Unfinished uploads at once, per person and per server.
const PENDING_PER_PERSON: usize = 2;
const PENDING_TOTAL: usize = 16;
const NAME_MAX_CHARS: usize = 120;
const SUBTITLE_MAX_BYTES: u64 = 20 * 1024 * 1024;
/// A merge that runs longer than this is stopped.
const MERGE_TIMEOUT: Duration = Duration::from_secs(30 * 60);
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
    #[serde(default)]
    pub owner: Option<Uuid>,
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
}

#[derive(Debug, Serialize)]
pub struct ChunkProgress {
    pub received: u64,
    pub size: u64,
    pub done: bool,
}

/// Where a merge stands, for `GET …/uploads/{id}`.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(tag = "state", rename_all = "snake_case")]
pub enum MergeStatus {
    Working,
    Done,
    Failed { message: String },
}

#[derive(Debug, Deserialize)]
pub struct MergeRequest {
    pub video: Uuid,
    pub audio: Option<Uuid>,
    pub subtitle: Option<Uuid>,
    /// Seconds to delay the separate audio by (negative: earlier).
    #[serde(default)]
    pub audio_offset: f64,
    /// Seconds to delay the subtitles by (negative: earlier).
    #[serde(default)]
    pub subtitle_offset: f64,
}

/// An upload in progress. Who owns it and how big it is never change, so they
/// sit outside the lock that is held while a chunk is written.
struct Slot {
    owner: Uuid,
    size: u64,
    created: SystemTime,
    state: tokio::sync::Mutex<Pending>,
}

struct Pending {
    meta: UploadMeta,
    received: u64,
}

pub struct Uploads {
    config: Option<UploadConfig>,
    merge_enabled: bool,
    pending: Mutex<HashMap<Uuid, Arc<Slot>>>,
    merges: Mutex<HashMap<Uuid, MergeStatus>>,
    /// Files a running merge reads or writes: not swept, not merged twice.
    merging: Mutex<HashSet<Uuid>>,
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
    let (id, ext) = file.rsplit_once('.')?;
    let ext = match ext {
        "mp4" => "mp4",
        "webm" => "webm",
        "vtt" => "vtt",
        _ => return None,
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
        Self {
            config,
            merge_enabled,
            pending: Mutex::new(HashMap::new()),
            merges: Mutex::new(HashMap::new()),
            merging: Mutex::new(HashSet::new()),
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

    /// Starts an upload for `slug`. The caller has checked the person may add videos.
    pub async fn create(&self, slug: &str, owner: Uuid, name: &str, size: u64, kind: Kind) -> Result<Uuid, AppError> {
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
                owner: Some(owner),
            },
            received: 0,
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
            let reserved: u64 = slots.values().map(|s| s.size).sum();
            if used + reserved + size > config.max_total_bytes {
                return Err(AppError::Conflict("The server is out of space for videos right now".into()));
            }
            slots.insert(
                id,
                Arc::new(Slot {
                    owner,
                    size,
                    created: SystemTime::now(),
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
        if done {
            let result = self.finish(id, &p.meta, &part).await;
            self.pending.lock().unwrap().remove(&id);
            result?;
        }
        Ok(ChunkProgress {
            received: p.received,
            size: p.meta.size,
            done,
        })
    }

    async fn finish(&self, id: Uuid, meta: &UploadMeta, part: &Path) -> Result<(), AppError> {
        // Ingredients are checked by ffmpeg when merged (it reads them with
        // the demuxer their name promises, nothing else).
        if meta.ready && !looks_like(&meta.ext, &read_head(part).await) {
            let _ = tokio::fs::remove_file(part).await;
            return Err(AppError::validation(format!(
                "That file is not a real {} video",
                meta.ext.to_uppercase()
            )));
        }
        self.write_meta(id, meta).await?;
        let to = if meta.ready { meta.ext.as_str() } else { "src" };
        tokio::fs::rename(part, self.path(id, to)?).await.map_err(internal)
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
        let subtitle = match req.subtitle {
            Some(id) => Some(self.input(slug, owner, id, Kind::Subtitle).await?),
            None => None,
        };
        // The result is about as big as the video and the sound together.
        let config = self.config()?;
        let needed = video.0.size + audio.as_ref().map_or(0, |a| a.0.size);
        let inputs: Vec<Uuid> = [Some(req.video), req.audio, req.subtitle].into_iter().flatten().collect();
        let used = stored_bytes(&config.dir).await;
        let id = Uuid::new_v4();
        {
            let mut merges = self.merges.lock().unwrap();
            let mut merging = self.merging.lock().unwrap();
            if inputs.iter().any(|i| merging.contains(i)) {
                return Err(AppError::Conflict("Those files are being combined already".into()));
            }
            if merges.values().filter(|s| **s == MergeStatus::Working).count() >= MERGES_AT_ONCE {
                return Err(AppError::Conflict(
                    "The server is combining other files; try again in a few minutes".into(),
                ));
            }
            let reserved: u64 = self.pending.lock().unwrap().values().map(|s| s.size).sum();
            if used + reserved + needed > config.max_total_bytes {
                return Err(AppError::Conflict("The server is out of space for videos right now".into()));
            }
            merges.insert(id, MergeStatus::Working);
            merging.extend(inputs.iter().copied());
            merging.insert(id);
        }
        let this = self.clone();
        let slug = slug.to_string();
        tokio::spawn(async move {
            let job = Job {
                video,
                audio,
                subtitle,
                audio_offset: req.audio_offset,
                subtitle_offset: req.subtitle_offset,
            };
            let status = match tokio::time::timeout(MERGE_TIMEOUT, this.merge(id, &slug, owner, &job)).await {
                Ok(Ok(())) => {
                    // The ingredients are part of the result now. A video that
                    // played as it was stays: it may be in a queue already.
                    let ingredients = [Some(&job.video), job.audio.as_ref(), job.subtitle.as_ref()];
                    for (input, ingredient) in inputs.iter().zip(ingredients.into_iter().flatten()) {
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
                for ext in ["mp4.part", "vtt.part", "mp4", "vtt"] {
                    if let Ok(p) = this.path(id, ext) {
                        let _ = tokio::fs::remove_file(p).await;
                    }
                }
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

        let mut args = ffmpeg_base();
        args.extend(input(demuxer_of(Kind::Video, &vmeta.ext), vpath, 0.0));
        if let Some((ameta, apath)) = &job.audio {
            args.extend(input(demuxer_of(Kind::Audio, &ameta.ext), apath, job.audio_offset));
        }
        args.extend(["-map".into(), "0:v:0".into()]);
        args.extend(["-map".into(), if job.audio.is_some() { "1:a:0" } else { "0:a:0?" }.into()]);
        args.extend(["-sn".into(), "-dn".into(), "-movflags".into(), "+faststart".into()]);
        // Copying keeps the quality and takes seconds; sound the MP4 box
        // cannot carry (Vorbis, some Opus) is turned into AAC instead.
        let copy = [&args[..], &strs(&["-c", "copy", "-f", "mp4"]), &[out.display().to_string()]].concat();
        if let Err(first) = run(&config.ffmpeg, &copy).await {
            let aac = [
                &args[..],
                &strs(&["-c:v", "copy", "-c:a", "aac", "-b:a", "192k", "-f", "mp4"]),
                &[out.display().to_string()],
            ]
            .concat();
            run(&config.ffmpeg, &aac).await.map_err(|second| {
                tracing::debug!(%first, %second, "ffmpeg could not combine the files");
                "Those files could not be combined. Check that the video and audio belong together.".to_string()
            })?;
        }

        let subtitles = self.convert_subtitles(id, job, &config.ffmpeg).await?;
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
            subtitles,
            owner: Some(owner),
        };
        self.write_meta(id, &meta).await.map_err(|e| e.to_string())
    }

    /// Writes `<id>.vtt` from the subtitle file, or else from text subtitles
    /// inside the video (MKV downloads often carry them). False when there are none.
    async fn convert_subtitles(&self, id: Uuid, job: &Job, ffmpeg: &str) -> Result<bool, String> {
        let out = self.path(id, "vtt.part").map_err(|e| e.to_string())?;
        let mut args = ffmpeg_base();
        match &job.subtitle {
            Some((meta, path)) => args.extend(input(demuxer_of(Kind::Subtitle, &meta.ext), path, job.subtitle_offset)),
            None => {
                let (meta, path) = &job.video;
                args.extend(input(demuxer_of(Kind::Video, &meta.ext), path, job.subtitle_offset));
            }
        }
        args.extend(strs(&["-map", "0:s:0", "-f", "webvtt"]));
        args.push(out.display().to_string());
        match run(ffmpeg, &args).await {
            Ok(()) => {
                let vtt = self.path(id, "vtt").map_err(|e| e.to_string())?;
                tokio::fs::rename(&out, vtt).await.map_err(|e| e.to_string())?;
                Ok(true)
            }
            Err(_) if job.subtitle.is_none() => {
                let _ = tokio::fs::remove_file(&out).await;
                Ok(false)
            }
            Err(err) => {
                tracing::debug!(error = %err, "subtitle conversion failed");
                Err("That subtitle file could not be read".into())
            }
        }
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
        for ext in ["json", "src", "mp4", "webm", "vtt"] {
            if let Ok(p) = self.path(id, ext) {
                let _ = tokio::fs::remove_file(p).await;
            }
        }
    }

    /// Deletes expired files and abandoned uploads. `in_use` are uploads that
    /// a loaded room has queued or playing: they are kept, and their clock
    /// restarts, so a film never disappears halfway through.
    pub async fn sweep(&self, in_use: &HashSet<Uuid>) {
        let Some(config) = &self.config else { return };
        let now = SystemTime::now();
        self.pending
            .lock()
            .unwrap()
            .retain(|_, s| now.duration_since(s.created).unwrap_or_default() < STALE_PART);
        self.merges.lock().unwrap().retain(|_, s| *s == MergeStatus::Working);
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
                "part" | "mp4.part" | "vtt.part" => !live.contains(&id) && age >= STALE_PART,
                "src" => age >= STALE_PART,
                "mp4" | "webm" | "vtt" | "json" => age >= config.ttl,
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
    subtitle: Option<(UploadMeta, PathBuf)>,
    audio_offset: f64,
    subtitle_offset: f64,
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
        let id = up.create("room", me, "clip.mp4", MP4.len() as u64, Kind::Video).await.unwrap();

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
        up.create("room", me, "a.mp4", 10, Kind::Video).await.unwrap();
        up.create("room", me, "b.mp4", 10, Kind::Video).await.unwrap();
        assert!(matches!(
            up.create("room", me, "c.mp4", 10, Kind::Video).await,
            Err(AppError::Conflict(_))
        ));
        // Space promised to pending uploads counts: 2 × 40 MB do not fit in 64 MB.
        let other = Uuid::new_v4();
        up.create("room", other, "d.mp4", 40 * 1024 * 1024, Kind::Video).await.unwrap();
        assert!(matches!(
            up.create("room", Uuid::new_v4(), "e.mp4", 40 * 1024 * 1024, Kind::Video).await,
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
        assert!(up.create("room", me, "big.mp4", 65, Kind::Video).await.is_err());
        assert!(up.create("room", me, "movie.avi", 10, Kind::Video).await.is_err());

        let fake = b"<html>surprise</html>";
        let id = up.create("room", me, "fake.mp4", fake.len() as u64, Kind::Video).await.unwrap();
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
            up.create("room", Uuid::new_v4(), "a.mp4", 10, Kind::Video).await,
            Err(AppError::Unavailable(_))
        ));
    }

    async fn put_file(up: &Uploads, me: Uuid, name: &str, kind: Kind, bytes: &[u8]) -> Uuid {
        let id = up.create("room", me, name, bytes.len() as u64, kind).await.unwrap();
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
        let mut status = MergeStatus::Working;
        for _ in 0..100 {
            status = up.merge_status("room", id).await.unwrap();
            if status != MergeStatus::Working {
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
}
