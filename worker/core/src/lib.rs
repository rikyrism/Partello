//! The rules of a Partello room, for a Cloudflare Worker.
//!
//! The modules marked with `#[path]` are the very files the Rust server is
//! built from, so both deployments behave the same and share their tests.
//! Everything that needs a network, a disk or a clock lives in `../src/*.ts`;
//! values cross the border as JSON.
#![allow(dead_code, unused_imports)]

mod error;
#[path = "../../../server/src/progressive.rs"]
mod progressive;
#[path = "../../../server/src/push.rs"]
mod push;
mod realtime;
#[path = "../../../server/src/room/mod.rs"]
mod room;
#[path = "../../../server/src/security.rs"]
mod security;
#[path = "../../../server/src/subtitles.rs"]
mod subtitles;
mod uploads;
#[path = "../../../server/src/validation.rs"]
mod validation;
mod vtt;
#[path = "../../../server/src/youtube.rs"]
mod youtube;
#[path = "../../../server/src/youtube_search.rs"]
mod youtube_search;

mod database {
    pub fn now_ms() -> i64 {
        js_sys::Date::now() as i64
    }
}

use serde::{Deserialize, Serialize, de::DeserializeOwned};
use serde_json::{Value, json};
use uuid::Uuid;
use wasm_bindgen::prelude::*;

use error::AppError;
use realtime::protocol::{CallMode, ClientEvent, IceServer, ServerEvent};
use room::{
    model::{ChatMessage, ReplyRef, RoomInfo, RoomRecord, RoomSettings, VoiceState},
    queue::QueueItem,
    state::{Effect, Effects, RoomLimits, RoomState, SavedState},
};

/// Errors reach TypeScript as a JSON string (see `core.ts`).
impl From<AppError> for JsValue {
    fn from(e: AppError) -> Self {
        json!({ "status": e.status().as_u16(), "code": e.code(), "message": e.to_string() })
            .to_string()
            .into()
    }
}

type Out<T> = Result<T, JsValue>;

fn internal(e: impl std::fmt::Display) -> JsValue {
    AppError::Internal(anyhow::anyhow!("{e}")).into()
}

fn read<T: DeserializeOwned>(json: &str) -> Out<T> {
    serde_json::from_str(json).map_err(internal)
}

fn write(v: &impl Serialize) -> String {
    serde_json::to_string(v).expect("serializes")
}

fn uuid(s: &str) -> Out<Uuid> {
    Uuid::parse_str(s).map_err(|_| AppError::Unauthorized.into())
}

#[derive(Serialize, Deserialize)]
struct Record {
    id: Uuid,
    slug: String,
    name: String,
    /// base64url
    host_key_hash: String,
    settings: RoomSettings,
    max_participants: u32,
    api_key_id: Option<Uuid>,
    created_at: i64,
    password_hash: Option<String>,
}

/// Records from before the film volume have `duck: light` because that was the
/// default, not because a host picked it.
fn read_record(json: &str) -> Out<Record> {
    let mut v: serde_json::Value = read(json)?;
    if let Some(settings) = v["settings"].as_object_mut()
        && !settings.contains_key("film_volume")
    {
        settings.remove("duck");
    }
    serde_json::from_value(v).map_err(internal)
}

#[derive(Deserialize)]
struct Limits {
    max_voice: u32,
    max_queue: usize,
    chat_history: usize,
    chat_max_chars: usize,
    search_enabled: bool,
}

#[derive(Deserialize)]
struct Chat {
    id: Uuid,
    participant_id: Uuid,
    display_name: String,
    body: String,
    created_at: i64,
    reply_to: Option<ReplyRef>,
}

#[derive(Deserialize)]
struct Ice {
    urls: Vec<String>,
    username: Option<String>,
    credential: Option<String>,
}

/// One effect: who gets which frame (already JSON), or a message to store.
#[derive(Serialize)]
struct Step {
    /// `all`, `except`, `to` or `chat`.
    to: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    id: Option<Uuid>,
    frame: String,
}

fn steps(effects: Effects) -> String {
    let list: Vec<Step> = effects
        .into_iter()
        .map(|e| match e {
            Effect::Broadcast(ev) => Step { to: "all", id: None, frame: write(&ev) },
            Effect::BroadcastExcept(id, ev) => Step { to: "except", id: Some(id), frame: write(&ev) },
            Effect::To(id, ev) => Step { to: "to", id: Some(id), frame: write(&ev) },
            Effect::CountSong(song) => Step { to: "song", id: None, frame: write(&song) },
            Effect::PersistChat(m) => Step { to: "chat", id: None, frame: write(&m) },
        })
        .collect();
    write(&list)
}

#[wasm_bindgen]
pub struct Room {
    s: RoomState,
}

#[wasm_bindgen]
impl Room {
    #[wasm_bindgen(constructor)]
    pub fn new(record: &str, limits: &str, history: &str, now: f64) -> Out<Room> {
        let r = read_record(record)?;
        let l: Limits = read(limits)?;
        let chat: Vec<Chat> = read(history)?;
        let record = RoomRecord {
            id: r.id,
            slug: r.slug,
            name: r.name,
            host_key_hash: unb64(&r.host_key_hash),
            settings: r.settings,
            max_participants: r.max_participants,
            api_key_id: r.api_key_id,
            created_at: r.created_at,
            password_hash: r.password_hash,
        };
        let limits = RoomLimits {
            max_voice: l.max_voice,
            max_queue: l.max_queue,
            chat_history: l.chat_history,
            chat_max_chars: l.chat_max_chars,
            search_enabled: l.search_enabled,
            call_mode: CallMode::Mesh,
            uploads: true,
            merge: false,
        };
        let history = chat
            .into_iter()
            .map(|c| ChatMessage {
                id: c.id,
                participant_id: c.participant_id,
                display_name: c.display_name,
                body: c.body,
                created_at: c.created_at,
                reply_to: c.reply_to,
                nonce: None,
            })
            .collect();
        Ok(Room { s: RoomState::new(&record, limits, history, now as i64) })
    }

    pub fn restore(&mut self, saved: &str, now: f64) -> Out<()> {
        self.s.restore(read::<SavedState>(saved)?, now as i64);
        Ok(())
    }

    pub fn save(&self, now: f64) -> String {
        write(&self.s.save(now as i64))
    }

    /// The stored record, with the current name, settings and PIN.
    pub fn record(&self) -> String {
        write(&Record {
            id: self.s.id,
            slug: self.s.slug.clone(),
            name: self.s.name.clone(),
            host_key_hash: b64(&self.s.host_key_hash),
            settings: self.s.settings,
            max_participants: self.s.max_participants,
            api_key_id: self.s.api_key_id,
            created_at: self.s.created_at,
            password_hash: self.s.password_hash.clone(),
        })
    }

    pub fn info(&self) -> String {
        write(&self.s.info())
    }

    /// What the glue needs to know between events.
    pub fn view(&self, now: f64) -> String {
        let p = &self.s.playback;
        write(&json!({
            "participants": self.s.participants().iter().map(|p| p.id).collect::<Vec<_>>(),
            "occupancy": self.s.occupancy(),
            "connected": self.s.connected_count(),
            "max_participants": self.s.max_participants,
            "queue_len": self.s.queue.len(),
            "uploads": self.s.upload_ids(),
            "status": p.status,
            "waiting": p.waiting,
            "position": p.position_at(now as i64),
            "current_upload": p.item.as_ref().filter(|i| i.media_url.is_some()).map(|i| i.video_id.clone()),
            "title": p.item.as_ref().map(|i| i.title.clone()),
        }))
    }

    /// `GET /api/v1/rooms/{slug}`.
    pub fn api_status(&self, now: f64) -> String {
        write(&json!({
            "room": self.s.info(),
            "participant_count": self.s.participants().len(),
            "now_playing": self.s.playback.item,
            "status": self.s.playback.status,
            "position": self.s.playback.position_at(now as i64),
            "queue": self.s.queue.items(),
        }))
    }

    pub fn is_member(&self, id: &str) -> bool {
        Uuid::parse_str(id).is_ok_and(|id| self.s.is_member(id))
    }

    pub fn is_host(&self, id: &str) -> bool {
        Uuid::parse_str(id).is_ok_and(|id| self.s.participant(id).is_some_and(|p| p.is_host))
    }

    pub fn name_of(&self, id: &str) -> String {
        Uuid::parse_str(id)
            .ok()
            .and_then(|id| self.s.participant(id))
            .map(|p| p.display_name.clone())
            .unwrap_or_default()
    }

    pub fn is_host_key(&self, key: &str) -> bool {
        security::digest_eq(&security::hash_secret(key), &self.s.host_key_hash)
    }

    pub fn has_pin(&self) -> bool {
        self.s.password_hash.is_some()
    }

    pub fn check_pin(&self, pin: &str) -> bool {
        self.s.password_hash.as_deref().is_none_or(|h| security::verify_password(pin, h))
    }

    pub fn can_add(&self, id: &str) -> Out<()> {
        Ok(self.s.can_add_to_queue(uuid(id)?)?)
    }

    pub fn reserve(&mut self, id: &str, name: &str, creator: bool, now: f64) -> Out<()> {
        Ok(self.s.reserve(uuid(id)?, name.to_string(), creator, now as i64)?)
    }

    pub fn connect(&mut self, id: &str, now: f64) -> Out<String> {
        Ok(steps(self.s.connect(uuid(id)?, now as i64)?))
    }

    pub fn disconnect(&mut self, id: &str, now: f64) -> Out<String> {
        Ok(steps(self.s.disconnect(uuid(id)?, now as i64)))
    }

    pub fn sweep(&mut self, now: f64, grace: f64, reservation: f64) -> String {
        steps(self.s.sweep(now as i64, grace as i64, reservation as i64))
    }

    pub fn leave(&mut self, id: &str) -> Out<String> {
        Ok(steps(self.s.leave(uuid(id)?)))
    }

    pub fn kick(&mut self, actor: &str, target: &str) -> Out<String> {
        Ok(steps(self.s.kick(uuid(actor)?, uuid(target)?)?))
    }

    pub fn snapshot(&self, id: &str, ice: &str, upload_hours: f64, room_hours: f64, now: f64) -> Out<String> {
        let ice = read::<Vec<Ice>>(ice)?
            .into_iter()
            .map(|i| IceServer { urls: i.urls, username: i.username, credential: i.credential })
            .collect();
        let mut v = serde_json::to_value(self.s.snapshot(uuid(id)?, ice, now as i64)).map_err(internal)?;
        // Subtitles work here although other merging needs ffmpeg.
        v["limits"]["subtitles"] = Value::Bool(true);
        v["limits"]["upload_hours"] = json!(upload_hours);
        v["limits"]["room_hours"] = json!(room_hours);
        Ok(v.to_string())
    }

    /// Applies a client event that needs nothing from outside. `arrived`: how
    /// many seconds of the current video are here, while it is being uploaded.
    pub fn handle(&mut self, id: &str, event: &str, arrived: Option<f64>, now: f64) -> Out<String> {
        let pid = uuid(id)?;
        let now = now as i64;
        let s = &mut self.s;
        let event: ClientEvent = serde_json::from_str(event).map_err(|_| JsValue::from(AppError::validation("Malformed event")))?;
        let fx = match event {
            ClientEvent::ChatSend { body, nonce, reply_to } => s.chat(pid, &body, nonce, reply_to, now)?,
            ClientEvent::React { emoji } => s.react(pid, &emoji)?,
            ClientEvent::PlaybackAsk { action } => s.playback_ask(pid, action)?,
            ClientEvent::GrantControl { participant_id, allowed } => s.grant_control(pid, participant_id, allowed)?,
            ClientEvent::SkipVote { item_id, vote } => s.skip_vote(pid, item_id, vote, now)?,
            ClientEvent::PlaybackControl { item_id: Some(id), .. } if !s.is_on(id) => Vec::new(),
            ClientEvent::PlaybackControl { action, position, .. } => s.playback_control_within(pid, action, position, arrived, now)?,
            ClientEvent::PlaybackDuration { item_id, duration } => s.playback_duration(pid, item_id, duration, now)?,
            ClientEvent::PlaybackEnded { item_id } => s.playback_ended(pid, item_id, now)?,
            ClientEvent::SubtitleShift { item_id, seconds } => s.subtitle_shift(pid, item_id, seconds, now)?,
            ClientEvent::QueueRemove { item_id } => s.queue_remove(pid, item_id, now)?,
            ClientEvent::QueueRestore { item_id } => s.queue_restore(pid, item_id, now)?,
            ClientEvent::QueuePlay { item_id } => s.queue_play(pid, item_id, now)?,
            ClientEvent::QueueMove { item_id, to_index } => s.queue_move(pid, item_id, to_index)?,
            ClientEvent::QueueSkip => s.queue_skip(pid, now)?,
            ClientEvent::VoiceJoin { muted, camera, leaking } => s.voice_join(pid, VoiceState { muted, camera, leaking })?,
            ClientEvent::VoiceUpdate { muted, camera, leaking } => s.voice_update(pid, VoiceState { muted, camera, leaking })?,
            ClientEvent::VoiceLeave => s.voice_leave(pid)?,
            ClientEvent::VoiceSignal { to, data } => s.voice_signal(pid, to, data).unwrap_or_default(),
            ClientEvent::HostTransfer { to } => s.host_transfer(pid, to)?,
            _ => Vec::new(),
        };
        Ok(steps(fx))
    }

    /// `[steps, version]`
    pub fn start_countdown(&mut self, id: &str, now: f64) -> Out<Vec<JsValue>> {
        let (fx, version) = self.s.start_countdown(uuid(id)?, now as i64)?;
        Ok(vec![steps(fx).into(), (version as f64).into()])
    }

    pub fn finish_countdown(&mut self, version: f64, now: f64) -> String {
        steps(self.s.finish_countdown(version as u64, now as i64))
    }

    /// Adds resolved videos; the nonce lets the sender match the result.
    pub fn queue_add(&mut self, id: &str, items: &str, nonce: Option<String>, now: f64) -> Out<String> {
        let items: Vec<QueueItem> = read(items)?;
        let (mut fx, _) = self.s.queue_add_many(uuid(id)?, items, now as i64)?;
        for effect in &mut fx {
            if let Effect::Broadcast(ServerEvent::PlaybackChanged { nonce: n, .. } | ServerEvent::QueueUpdated { nonce: n, .. }) = effect {
                *n = nonce.clone();
            }
        }
        Ok(steps(fx))
    }

    /// Answers a re-sent `queue_add` whose first reply was lost.
    pub fn queue_again(&self, id: &str, nonce: Option<String>) -> Out<String> {
        let pid = uuid(id)?;
        let event = ServerEvent::QueueUpdated { queue: self.s.queue.items(), actor_id: Some(pid), nonce };
        Ok(steps(vec![Effect::To(pid, event)]))
    }

    /// Without a participant: the developer API and a new room's first video.
    pub fn enqueue(&mut self, item: &str, play_now: bool, now: f64) -> Out<String> {
        let item = read(item)?;
        Ok(steps(if play_now {
            self.s.play_now(None, item, now as i64)
        } else {
            self.s.enqueue(None, item, now as i64)
        }))
    }

    /// `change`: name, control_mode, queue_mode, order_mode, permanent, mode, modes, sound, duck, film_volume, pin ("" removes it).
    pub fn update_settings(&mut self, id: &str, change: &str, now: f64) -> Out<String> {
        #[derive(Deserialize)]
        #[serde(deny_unknown_fields)]
        struct Change {
            name: Option<String>,
            control_mode: Option<room::model::ControlMode>,
            queue_mode: Option<room::model::QueueMode>,
            order_mode: Option<room::model::ControlMode>,
            permanent: Option<bool>,
            pin: Option<String>,
            mode: Option<room::model::RoomMode>,
            modes: Option<room::model::RoomModes>,
            sound: Option<room::model::SoundMode>,
            duck: Option<room::model::DuckLevel>,
            film_volume: Option<room::model::FilmVolume>,
        }
        let pid = uuid(id)?;
        if !self.is_host(id) {
            return Err(AppError::forbidden("Only the host can change room settings").into());
        }
        let c: Change = serde_json::from_str(change).map_err(|e| JsValue::from(AppError::validation(e.to_string())))?;
        let hash = match c.pin.as_deref() {
            None => None,
            Some("") => Some(None),
            Some(p) => Some(Some(hash_pin(p)?)),
        };
        let mut fx = self.s.update_settings(pid, c.name, c.control_mode, c.queue_mode, c.permanent, hash)?;
        fx.extend(self.s.set_mode(pid, c.mode, c.sound, c.order_mode, c.modes, now as i64)?);
        if let Some(level) = c.duck {
            fx.extend(self.s.set_duck(pid, level)?);
        }
        if let Some(volume) = c.film_volume {
            fx.extend(self.s.set_film_volume(pid, volume)?);
        }
        Ok(steps(fx))
    }

    pub fn follow_upload(&mut self, playable: Option<f64>, now: f64) -> String {
        steps(self.s.follow_upload(playable, now as i64))
    }

    pub fn drop_upload(&mut self, id: &str, now: f64) -> Out<String> {
        Ok(steps(self.s.drop_upload(uuid(id)?, now as i64)))
    }
}

fn hash_pin(pin: &str) -> Out<String> {
    let pin = validation::room_pin(pin)?;
    Ok(security::hash_password(&pin).map_err(AppError::Internal)?)
}

fn b64(b: &[u8]) -> String {
    use base64::Engine;
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(b)
}

fn unb64(s: &str) -> Vec<u8> {
    use base64::Engine;
    base64::engine::general_purpose::URL_SAFE_NO_PAD.decode(s).unwrap_or_default()
}

/// A new room: `{ record, host_key, info }`.
#[wasm_bindgen]
pub fn new_room(name: &str, settings: &str, api_key_id: Option<String>, max: u32, now: f64) -> Out<String> {
    let settings = serde_json::from_str::<RoomSettings>(settings)
        .map_err(|e| JsValue::from(AppError::validation(e.to_string())))?
        .settled();
    let host_key = security::new_secret("phk_");
    let record = Record {
        id: Uuid::new_v4(),
        slug: security::new_room_slug(),
        name: validation::room_name(name)?,
        host_key_hash: b64(&security::hash_secret(&host_key)),
        settings,
        max_participants: max,
        api_key_id: api_key_id.as_deref().map(uuid).transpose()?,
        created_at: now as i64,
        password_hash: None,
    };
    let info = RoomInfo {
        slug: record.slug.clone(),
        name: record.name.clone(),
        settings,
        max_participants: max,
        created_at: record.created_at,
        has_password: false,
    };
    Ok(json!({ "record": record, "host_key": host_key, "info": info }).to_string())
}

/// The record of a new room, locked with a PIN.
#[wasm_bindgen]
pub fn with_pin(record: &str, pin: &str) -> Out<String> {
    let mut r: Record = read(record)?;
    r.password_hash = Some(hash_pin(pin)?);
    Ok(write(&r))
}

#[wasm_bindgen]
pub fn display_name(s: &str) -> Out<String> {
    Ok(validation::display_name(s)?)
}

#[wasm_bindgen]
pub fn clean_label(s: &str) -> Out<String> {
    Ok(validation::clean_line(s, "Label", 60)?)
}

/// The event's type when the frame is valid, else nothing.
#[wasm_bindgen]
pub fn event_kind(frame: &str) -> Option<String> {
    serde_json::from_str::<ClientEvent>(frame).ok().map(|e| e.kind().to_string())
}

#[wasm_bindgen]
pub fn valid_slug(s: &str) -> bool {
    security::is_valid_slug(s)
}

#[wasm_bindgen]
pub fn new_secret(prefix: &str) -> String {
    security::new_secret(prefix)
}

#[wasm_bindgen]
pub fn hash_secret(s: &str) -> String {
    b64(&security::hash_secret(s))
}

/// `[video id, start seconds or undefined]`
#[wasm_bindgen]
pub fn video_link(url: &str) -> Out<Vec<JsValue>> {
    let v = youtube::parse_video_url(url)?;
    Ok(vec![v.video_id.into(), v.start.map_or(JsValue::UNDEFINED, JsValue::from)])
}

#[wasm_bindgen]
pub fn playlist_link(url: &str) -> Out<String> {
    Ok(youtube::parse_playlist_url(url)?)
}

#[wasm_bindgen]
pub fn search_query(q: &str) -> Out<String> {
    Ok(youtube_search::normalize_query(q)?)
}

/// Reads a YouTube Data API answer: `search`, `durations`, `playlist`,
/// `playable` or `chart`.
#[wasm_bindgen]
pub fn youtube_answer(kind: &str, body: &str) -> Out<String> {
    Ok(match kind {
        "search" => write(&youtube_search::parse_search(body)?),
        "durations" => write(&youtube_search::parse_durations(body)?),
        "playlist" => write(&youtube_search::parse_playlist_ids(body)?),
        "playable" => {
            let list: Vec<Value> = youtube_search::parse_playable(body)?
                .into_iter()
                .map(|v| json!({ "video_id": v.video_id, "title": v.title, "channel": v.channel }))
                .collect();
            write(&list)
        }
        _ => write(&youtube_search::parse_chart(body)?),
    })
}

/// How much of a film can be watched while it is being uploaded.
#[wasm_bindgen]
pub struct Film {
    timeline: Option<progressive::Timeline>,
    info: String,
}

#[wasm_bindgen]
impl Film {
    /// `moov`: the index box of an MP4, without its 8-byte (or 16-byte) header.
    #[wasm_bindgen(constructor)]
    pub fn new(moov: &[u8], size: f64) -> Film {
        let timeline = progressive::timeline(moov);
        let duration = timeline.as_ref().map(|t| t.duration);
        Film { info: write(&media_info(moov, size, duration)), timeline }
    }

    /// Whether it can play before it is complete.
    pub fn early(&self) -> bool {
        self.timeline.is_some()
    }

    pub fn duration(&self) -> f64 {
        self.timeline.as_ref().map_or(0.0, |t| t.duration)
    }

    pub fn playable(&self, received: f64) -> f64 {
        self.timeline.as_ref().map_or(0.0, |t| t.playable(received as u64))
    }

    /// What is inside, in the form the Rust server reports from ffprobe.
    pub fn info(&self) -> String {
        self.info.clone()
    }
}

/// Codecs and height from the sample descriptions.
fn media_info(moov: &[u8], size: f64, duration: Option<f64>) -> Value {
    use progressive::{be32, boxes, child};
    let (mut video, mut audio, mut height, mut deep) = (None, None, None, false);
    for (_, trak) in boxes(moov).into_iter().filter(|(k, _)| k == b"trak") {
        let stsd = child(trak, b"mdia")
            .and_then(|m| child(m, b"minf"))
            .and_then(|m| child(m, b"stbl"))
            .and_then(|s| child(s, b"stsd"));
        let Some((kind, entry)) = stsd.and_then(|s| s.get(8..)).and_then(|s| boxes(s).into_iter().next()) else {
            continue;
        };
        let name = match &kind {
            b"avc1" | b"avc3" => "h264",
            b"hvc1" | b"hev1" | b"dvh1" | b"dvhe" => "hevc",
            b"vp08" => "vp8",
            b"vp09" => "vp9",
            b"av01" => "av1",
            b"mp4v" => "mpeg4",
            b"mp4a" => "aac",
            b".mp3" => "mp3",
            b"Opus" => "opus",
            b"ac-3" => "ac3",
            b"ec-3" => "eac3",
            b"fLaC" => "flac",
            b"alac" => "alac",
            b"dtsc" | b"dtsh" | b"dtsl" | b"dtse" => "dts",
            _ => continue,
        };
        if matches!(name, "h264" | "hevc" | "vp8" | "vp9" | "av1" | "mpeg4") {
            if video.is_none() {
                video = Some(name);
                height = be32(entry, 24).map(|wh| wh & 0xffff);
                // The profile byte of avcC: High 10 and above are 10-bit or more.
                deep = entry
                    .get(78..)
                    .and_then(|b| child(b, b"avcC"))
                    .and_then(|c| c.get(1))
                    .is_some_and(|p| matches!(p, 110 | 122 | 244));
            }
        } else if audio.is_none() {
            audio = Some(name);
        }
    }
    json!({
        "video_codec": video,
        "audio_codec": audio,
        "video_ok": matches!(video, Some("h264" | "vp8" | "vp9" | "av1")) && !deep,
        "audio_ok": matches!(audio, None | Some("aac" | "mp3" | "opus")),
        "kbps": duration.map(|d| (size * 8.0 / 1000.0 / d).round()),
        "height": height,
        "duration": duration,
    })
}

/// A subtitle file as `[WebVTT, language or undefined]`.
#[wasm_bindgen]
pub fn subtitles_vtt(raw: &[u8], ext: &str, name: &str, offset: f64) -> Out<Vec<JsValue>> {
    let (text, encoding) = subtitles::to_utf8(raw);
    let text = vtt::to_vtt(&text, ext, offset)
        .ok_or_else(|| JsValue::from(AppError::validation("That subtitle file could not be read")))?;
    let lang = subtitles::guess_lang(name, encoding);
    Ok(vec![text.into(), lang.map_or(JsValue::UNDEFINED, JsValue::from)])
}

/// A VAPID key pair: `[private, public]`, from a stored private key or new.
#[wasm_bindgen]
pub fn vapid(stored: Option<String>) -> Out<Vec<String>> {
    let (v, private) = push::Vapid::from_private(stored.as_deref(), String::new())?;
    Ok(vec![private, v.public_key])
}

#[wasm_bindgen]
pub fn check_subscription(json: &str) -> Out<()> {
    let sub: push::Subscription =
        serde_json::from_str(json).map_err(|_| JsValue::from(AppError::validation("That push subscription isn't valid")))?;
    Ok(sub.validate()?)
}

/// The encrypted body and `Authorization` header of one push message.
#[wasm_bindgen]
pub struct PushMessage {
    body: Vec<u8>,
    authorization: String,
}

#[wasm_bindgen]
impl PushMessage {
    #[wasm_bindgen(constructor)]
    pub fn new(private: &str, subject: &str, subscription: &str, notice: &str) -> Out<PushMessage> {
        let sub: push::Subscription = read(subscription)?;
        let (v, _) = push::Vapid::from_private(Some(private), subject.to_string())?;
        let url = url::Url::parse(&sub.endpoint).map_err(internal)?;
        Ok(PushMessage {
            body: push::encrypt(notice.as_bytes(), &sub.keys)?,
            authorization: v.authorization(&url),
        })
    }

    pub fn body(&self) -> Vec<u8> {
        self.body.clone()
    }

    pub fn authorization(&self) -> String {
        self.authorization.clone()
    }
}
