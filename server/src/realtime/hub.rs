//! The hub owns every live room on this instance and the sessions that may
//! connect to them. It turns [`Effect`]s from the room state machine into
//! WebSocket frames and database writes.
//!
//! Locking: one `std::sync::Mutex` per room, held only for synchronous work
//! (state transition + `try_send` to bounded channels). Nothing awaits while a
//! room lock is held. Slow consumers whose channel is full are disconnected
//! instead of buffering without bound.

use std::{
    collections::{HashMap, VecDeque},
    net::IpAddr,
    sync::{
        Arc, Mutex,
        atomic::{AtomicU16, AtomicU64, Ordering},
    },
    time::Duration,
};

use axum::extract::ws::{Message, Utf8Bytes};
use tokio::sync::{Notify, mpsc};
use uuid::Uuid;

use super::{
    protocol::{CallMode, ClientEvent, ServerEvent, UploadView},
    ws::Limits,
};
use crate::{
    config::Config,
    database::{Store, now_ms},
    error::AppError,
    ice::IceProvider,
    push::{Delivery, Notice, Pusher, Subscription, Vapid},
    rate_limit::KeyedLimiter,
    room::{
        model::{
            ChatMessage, ControlMode, DuckLevel, FilmVolume, QueueMode, RoomInfo, RoomMode, RoomModes, RoomRecord, RoomSettings, Song,
            SoundMode, VoiceState,
        },
        playback::PlayStatus,
        queue::QueueItem,
        state::{COUNTDOWN_MS, Effect, Effects, HOST_HANDOFF_MS, RoomLimits, RoomState, SavedState},
    },
    security,
    sfu::Sfu,
    uploads::Uploads,
    validation,
    youtube::{self, YoutubeClient},
    youtube_search::SearchClient,
};

/// Seats reserved by a REST join but never connected are released after this.
const RESERVATION_TTL_MS: i64 = 60_000;
pub const CHANNEL_CAPACITY: usize = 256;
/// How many songs the shared list shows.
const SONGS_SHOWN: usize = 200;
/// Chat messages kept per room in the database (people see the newest 100).
const CHAT_STORED_MAX: usize = 2000;

#[derive(Clone, Debug)]
pub struct Session {
    pub slug: String,
    pub participant_id: Uuid,
    pub display_name: String,
    pub is_creator: bool,
    pub expires_at: i64,
    /// The random name of the browser it joined from, used for kick bans.
    pub device: Option<String>,
    /// Hash of its token: its key among the live sessions.
    key: Vec<u8>,
}

/// Wrong PINs a room tolerates before its PIN stops working until the host
/// sets a new one. With 10,000 possible PINs this caps a guesser's odds at 0.2%.
pub const PIN_LOCK_AFTER: u32 = 20;
/// How long a kicked person's device may not rejoin that room.
pub const KICK_BAN_MS: i64 = 15 * 60 * 1000;

/// Tabs one session may have open at once; more would multiply its rate limits.
pub const MAX_CONNECTIONS_PER_PARTICIPANT: usize = 3;

/// Asks a connection task to close with a specific WebSocket close code.
#[derive(Default)]
pub struct KillSwitch {
    notify: Notify,
    code: AtomicU16,
}

impl KillSwitch {
    pub fn trigger(&self, code: u16) {
        self.code.store(code, Ordering::SeqCst);
        self.notify.notify_one();
    }

    pub async fn triggered(&self) -> u16 {
        self.notify.notified().await;
        self.code.load(Ordering::SeqCst)
    }
}

struct Conn {
    id: u64,
    tx: mpsc::Sender<Message>,
    kill: Arc<KillSwitch>,
}

struct LiveInner {
    state: RoomState,
    conns: HashMap<Uuid, Vec<Conn>>,
    empty_since: Option<i64>,
    /// Set (under this lock) when maintenance drops the room from the map, so
    /// anyone still holding the Arc retries with a fresh load.
    unloaded: bool,
    /// Event budgets by participant, shared by their tabs and kept while they
    /// reconnect, so neither multiplies them.
    budgets: HashMap<Uuid, Arc<Mutex<Limits>>>,
    /// Devices of kicked people and when their ban ends (ms). Not addresses:
    /// a whole office may share one.
    bans: HashMap<String, i64>,
    /// Recent queue_add requests by (participant, nonce), so a request the
    /// client re-sends after a dropped connection is not added twice.
    adds: VecDeque<((Uuid, String), AddState)>,
    /// The upload progress people were last told.
    uploads_told: Vec<UploadView>,
    /// The video or queue changed since the last save.
    dirty: bool,
    /// When subscribers were last told someone started watching (ms).
    last_push: i64,
    room_id: Uuid,
    sfu: Option<Arc<Sfu>>,
    store: Store,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum AddState {
    InFlight,
    Done,
}

const RECENT_ADDS: usize = 256;

pub struct LiveRoom {
    pub slug: String,
    pub id: Uuid,
    inner: Mutex<LiveInner>,
    /// Chat messages stored since this room was loaded.
    chat_stored: AtomicU64,
}

impl LiveRoom {
    pub(super) fn budget(&self, pid: Uuid) -> Arc<Mutex<Limits>> {
        self.inner.lock().unwrap().budgets.entry(pid).or_default().clone()
    }
}

pub struct JoinOutcome {
    pub token: String,
    pub participant_id: Uuid,
    pub is_host_key_valid: bool,
    pub room: RoomInfo,
}

pub struct Hub {
    pub store: Store,
    config: Arc<Config>,
    youtube: YoutubeClient,
    search: Arc<SearchClient>,
    ice: IceProvider,
    sfu: Option<Arc<Sfu>>,
    /// Web Push, once its key is loaded (see [`Hub::init_push`]).
    push: std::sync::OnceLock<Arc<Pusher>>,
    started_at: i64,
    rooms: Mutex<HashMap<String, Arc<LiveRoom>>>,
    sessions: Mutex<HashMap<Vec<u8>, Session>>,
    load_lock: tokio::sync::Mutex<()>,
    next_conn_id: AtomicU64,
    /// Argon2 needs ~19 MiB per run; cap how many run at once.
    argon: Arc<tokio::sync::Semaphore>,
    /// … and how many may run or wait, so a flood is refused, not queued.
    argon_queue: Arc<tokio::sync::Semaphore>,
    /// Wrong PINs per room since its PIN was last set. Kept here, not in the
    /// live room, so letting a room go idle does not reset the count.
    pin_failures: Mutex<HashMap<Uuid, u32>>,
    /// PIN guesses per room and address (only rooms that really have a PIN).
    pin_limiter: KeyedLimiter<(Uuid, IpAddr)>,
    pub uploads: Arc<Uploads>,
}

/// What a `queue_add*` event asks for.
enum AddRequest<'a> {
    Video(&'a str),
    Playlist(&'a str),
    Upload(Uuid),
}

fn encode(event: &ServerEvent) -> Message {
    let json = serde_json::to_string(event).expect("server events always serialize");
    Message::Text(Utf8Bytes::from(json))
}

impl LiveInner {
    fn send_to(&mut self, pid: Uuid, msg: &Message) {
        if let Some(conns) = self.conns.get_mut(&pid) {
            conns.retain(|c| match c.tx.try_send(msg.clone()) {
                Ok(()) => true,
                Err(mpsc::error::TrySendError::Full(_)) => {
                    tracing::warn!(participant = %pid, conn = c.id, "slow consumer disconnected");
                    c.kill.trigger(super::ws::close::TOO_SLOW);
                    false
                }
                Err(mpsc::error::TrySendError::Closed(_)) => false,
            });
        }
    }

    /// Delivers effects and returns chat messages that still need persisting.
    fn dispatch(&mut self, effects: Effects) -> Vec<ChatMessage> {
        let mut persist = Vec::new();
        for effect in effects {
            match effect {
                Effect::Broadcast(ev) => {
                    match &ev {
                        ServerEvent::PlaybackChanged { .. } | ServerEvent::QueueUpdated { .. } => self.dirty = true,
                        // Whoever leaves the room leaves its call too, even if
                        // their LiveKit connection is still up (kicked people).
                        ServerEvent::ParticipantLeft { participant_id, .. } => self.evict_from_call(*participant_id),
                        _ => {}
                    }
                    let msg = encode(&ev);
                    let ids: Vec<Uuid> = self.conns.keys().copied().collect();
                    for pid in ids {
                        self.send_to(pid, &msg);
                    }
                }
                Effect::BroadcastExcept(skip, ev) => {
                    let msg = encode(&ev);
                    let ids: Vec<Uuid> = self.conns.keys().copied().filter(|p| *p != skip).collect();
                    for pid in ids {
                        self.send_to(pid, &msg);
                    }
                }
                Effect::To(pid, ev) => self.send_to(pid, &encode(&ev)),
                Effect::PersistChat(m) => persist.push(m),
                Effect::CountSong(song) => {
                    let store = self.store.clone();
                    tokio::spawn(async move {
                        if let Err(err) = store.count_song(&song).await {
                            tracing::warn!(error = %err, "counting a song failed");
                        }
                    });
                }
            }
        }
        persist
    }

    fn evict_from_call(&self, pid: Uuid) {
        if let Some(sfu) = self.sfu.clone() {
            let room_id = self.room_id;
            tokio::spawn(async move { sfu.remove(room_id, pid).await });
        }
    }
}

impl Hub {
    /// The songs rooms choose most, over all rooms.
    pub async fn top_songs(&self) -> Result<Vec<Song>, AppError> {
        Ok(self.store.top_songs(SONGS_SHOWN).await?)
    }

    pub fn new(store: Store, config: Arc<Config>, search: Arc<SearchClient>) -> Self {
        Self {
            store,
            youtube: YoutubeClient::new(config.youtube_oembed),
            search,
            ice: IceProvider::new(config.ice.clone()),
            sfu: config.livekit.clone().map(|lk| Arc::new(Sfu::new(lk))),
            push: std::sync::OnceLock::new(),
            started_at: now_ms(),
            rooms: Mutex::new(HashMap::new()),
            sessions: Mutex::new(HashMap::new()),
            load_lock: tokio::sync::Mutex::new(()),
            next_conn_id: AtomicU64::new(1),
            argon: Arc::new(tokio::sync::Semaphore::new(4)),
            argon_queue: Arc::new(tokio::sync::Semaphore::new(32)),
            pin_failures: Mutex::new(HashMap::new()),
            pin_limiter: KeyedLimiter::new(10, Duration::from_secs(300)),
            uploads: Arc::new(Uploads::new(config.uploads.clone())),
            config,
        }
    }

    fn limits(&self) -> RoomLimits {
        let l = &self.config.limits;
        RoomLimits {
            max_voice: l.max_voice_participants,
            max_queue: l.max_queue_len,
            chat_history: l.chat_history_len,
            chat_max_chars: l.chat_max_chars,
            search_enabled: self.config.youtube_api_key.is_some(),
            call_mode: if self.sfu.is_some() { CallMode::Sfu } else { CallMode::Mesh },
            uploads: self.uploads.enabled(),
            merge: self.uploads.merge_enabled(),
        }
    }

    pub fn live_room_count(&self) -> usize {
        self.rooms.lock().unwrap().len()
    }

    pub fn is_live(&self, slug: &str) -> bool {
        self.rooms.lock().unwrap().contains_key(slug)
    }

    // ------------------------------------------------------------ rooms

    /// Creates and persists a room. Returns the record and the plaintext host key
    /// (shown to the creator once, stored only as a hash).
    pub async fn create_room(
        &self,
        name: &str,
        settings: RoomSettings,
        api_key_id: Option<Uuid>,
        pin: Option<&str>,
    ) -> Result<(RoomRecord, String), AppError> {
        let name = validation::room_name(name)?;
        let password_hash = match pin {
            Some(p) => Some(self.hash_pin(validation::room_pin(p)?).await?),
            None => None,
        };
        let host_key = security::new_secret("phk_");
        for _ in 0..5 {
            let record = RoomRecord {
                id: Uuid::new_v4(),
                slug: security::new_room_slug(),
                name: name.clone(),
                host_key_hash: security::hash_secret(&host_key),
                settings: settings.settled(),
                max_participants: self.config.limits.max_participants,
                api_key_id,
                created_at: now_ms(),
                password_hash: password_hash.clone(),
            };
            if self.store.insert_room(&record).await? {
                tracing::info!(room = %record.slug, "room created");
                return Ok((record, host_key));
            }
        }
        Err(AppError::Internal(anyhow::anyhow!("could not allocate a unique room slug")))
    }

    /// Returns the live room, loading it from the database on first use.
    pub async fn load(&self, slug: &str) -> Result<Arc<LiveRoom>, AppError> {
        if !security::is_valid_slug(slug) {
            return Err(AppError::RoomNotFound);
        }
        if let Some(room) = self.rooms.lock().unwrap().get(slug) {
            return Ok(room.clone());
        }
        let _guard = self.load_lock.lock().await;
        if let Some(room) = self.rooms.lock().unwrap().get(slug) {
            return Ok(room.clone());
        }
        let record = self.store.room_by_slug(slug).await?.ok_or(AppError::RoomNotFound)?;
        let history = self.store.recent_chat(record.id, self.config.limits.chat_history_len).await?;
        let mut state = RoomState::new(&record, self.limits(), history, now_ms());
        if let Some(json) = self.store.room_state(record.id).await? {
            match serde_json::from_str::<SavedState>(&json) {
                Ok(saved) => state.restore(saved, now_ms()),
                Err(err) => tracing::warn!(room = %slug, error = %err, "ignoring unreadable saved room state"),
            }
        }
        let room = Arc::new(LiveRoom {
            slug: record.slug.clone(),
            id: record.id,
            chat_stored: AtomicU64::new(0),
            inner: Mutex::new(LiveInner {
                state,
                conns: HashMap::new(),
                empty_since: Some(now_ms()),
                unloaded: false,
                budgets: HashMap::new(),
                bans: HashMap::new(),
                adds: VecDeque::new(),
                uploads_told: Vec::new(),
                dirty: false,
                last_push: 0,
                room_id: record.id,
                sfu: self.sfu.clone(),
                store: self.store.clone(),
            }),
        });
        self.rooms.lock().unwrap().insert(slug.to_string(), room.clone());
        tracing::debug!(room = %slug, "room loaded into memory");
        Ok(room)
    }

    /// Metadata plus how many people are in the room right now.
    /// Metadata, how many people are visibly in the room, and whether every
    /// seat (reservations included) is taken.
    pub async fn room_summary(&self, slug: &str) -> Result<(RoomInfo, usize, bool), AppError> {
        if !security::is_valid_slug(slug) {
            return Err(AppError::RoomNotFound);
        }
        let live = self.rooms.lock().unwrap().get(slug).cloned();
        if let Some(room) = live {
            let inner = room.inner.lock().unwrap();
            let full = inner.state.occupancy() >= inner.state.max_participants as usize;
            return Ok((inner.state.info(), inner.state.participants().len(), full));
        }
        let record = self.store.room_by_slug(slug).await?.ok_or(AppError::RoomNotFound)?;
        Ok((RoomInfo::from(&record), 0, false))
    }

    // ------------------------------------------------------------ sessions

    pub async fn join(
        &self,
        slug: &str,
        display_name: &str,
        host_key: Option<&str>,
        pin: Option<&str>,
        ip: IpAddr,
        device: Option<&str>,
    ) -> Result<JoinOutcome, AppError> {
        let display_name = validation::display_name(display_name)?;
        let room = self.load(slug).await?;
        // PIN rooms: the host key bypasses the PIN, everyone else must match it.
        let (stored_hash, holds_host_key) = {
            let mut inner = room.inner.lock().unwrap();
            let holds = host_key.is_some_and(|k| security::digest_eq(&security::hash_secret(k), &inner.state.host_key_hash));
            let now = now_ms();
            inner.bans.retain(|_, until| *until > now);
            if !holds && device.is_some_and(|d| inner.bans.contains_key(d)) {
                return Err(AppError::forbidden("The host removed you from this room. Try again later."));
            }
            (inner.state.password_hash.clone(), holds)
        };
        if let (Some(hash), false) = (stored_hash, holds_host_key) {
            let attempt = pin.ok_or(AppError::PinRequired)?.to_string();
            if !self.pin_limiter.check(&(room.id, ip)) {
                return Err(AppError::RateLimited);
            }
            // Counted before checking, so guesses sent at the same time cannot
            // all slip past the limit; a right PIN gives its count back.
            {
                let mut failures = self.pin_failures.lock().unwrap();
                let count = failures.entry(room.id).or_default();
                if *count >= PIN_LOCK_AFTER {
                    return Err(AppError::PinLocked);
                }
                *count += 1;
            }
            let forgive = || {
                if let Some(count) = self.pin_failures.lock().unwrap().get_mut(&room.id) {
                    *count = count.saturating_sub(1);
                }
            };
            let _permits = self.argon_turn().await.inspect_err(|_| forgive())?;
            let ok = tokio::task::spawn_blocking(move || security::verify_password(&attempt, &hash))
                .await
                .map_err(|e| AppError::Internal(e.into()))?;
            if !ok {
                return Err(AppError::WrongPin);
            }
            forgive();
        }
        drop(room);
        let participant_id = Uuid::new_v4();
        let (info, is_creator) = loop {
            let room = self.load(slug).await?;
            let mut inner = room.inner.lock().unwrap();
            if inner.unloaded {
                continue; // raced with maintenance; load a fresh copy
            }
            let is_creator = host_key
                .map(|k| security::digest_eq(&security::hash_secret(k), &inner.state.host_key_hash))
                .unwrap_or(false);
            inner.state.reserve(participant_id, display_name.clone(), is_creator, now_ms())?;
            inner.empty_since = None;
            break (inner.state.info(), is_creator);
        };
        let token = security::new_secret("pts_");
        let key = security::hash_secret(&token);
        let session = Session {
            slug: slug.to_string(),
            participant_id,
            display_name,
            is_creator,
            expires_at: now_ms() + self.config.limits.session_ttl.as_millis() as i64,
            device: device.map(str::to_string),
            key: key.clone(),
        };
        self.sessions.lock().unwrap().insert(key, session);
        Ok(JoinOutcome {
            token,
            participant_id,
            is_host_key_valid: is_creator,
            room: info,
        })
    }

    /// Waits for a turn to run Argon2; refused when too many are waiting.
    async fn argon_turn(&self) -> Result<[tokio::sync::OwnedSemaphorePermit; 2], AppError> {
        let place = self
            .argon_queue
            .clone()
            .try_acquire_owned()
            .map_err(|_| AppError::Unavailable("The server is busy; try again in a moment".into()))?;
        let turn = self.argon.clone().acquire_owned().await.map_err(|e| AppError::Internal(e.into()))?;
        Ok([place, turn])
    }

    /// Argon2 is deliberately slow and memory-hungry: run it on the blocking
    /// pool, a few at a time.
    async fn hash_pin(&self, pin: String) -> Result<String, AppError> {
        let _permits = self.argon_turn().await?;
        tokio::task::spawn_blocking(move || security::hash_password(&pin))
            .await
            .map_err(|e| AppError::Internal(e.into()))?
            .map_err(AppError::Internal)
    }

    pub fn authenticate(&self, slug: &str, token: &str) -> Result<Session, AppError> {
        let sessions = self.sessions.lock().unwrap();
        let session = sessions.get(&security::hash_secret(token)).ok_or(AppError::Unauthorized)?;
        if session.slug != slug || session.expires_at < now_ms() {
            return Err(AppError::Unauthorized);
        }
        Ok(session.clone())
    }

    /// Whether this participant may add videos to the room right now.
    pub async fn check_can_add(&self, slug: &str, pid: Uuid) -> Result<(), AppError> {
        let room = self.load(slug).await?;
        let inner = room.inner.lock().unwrap();
        inner.state.can_add_to_queue(pid)
    }

    fn revoke(&self, participant_id: Uuid) {
        self.sessions.lock().unwrap().retain(|_, s| s.participant_id != participant_id);
    }

    // ------------------------------------------------------------ connections

    /// Registers an authenticated connection and sends it the full room state.
    pub async fn attach(
        &self,
        session: &Session,
        tx: mpsc::Sender<Message>,
        kill: Arc<KillSwitch>,
    ) -> Result<(Arc<LiveRoom>, u64), AppError> {
        let pid = session.participant_id;
        let conn_id = self.next_conn_id.fetch_add(1, Ordering::Relaxed);
        let ice = self.ice.servers(pid).await;
        loop {
            let room = self.load(&session.slug).await?;
            let mut inner = room.inner.lock().unwrap();
            if inner.unloaded {
                continue; // raced with maintenance; load a fresh copy
            }
            // Checked under the room lock, which a kick holds while it revokes
            // sessions: a kicked person cannot slip back in with this one, nor
            // with a spare one from the same device.
            let now = now_ms();
            let banned = !session.is_creator
                && session
                    .device
                    .as_ref()
                    .and_then(|d| inner.bans.get(d))
                    .is_some_and(|until| *until > now)
                && !inner.state.participants().iter().any(|p| p.id == pid);
            if banned || !self.sessions.lock().unwrap().contains_key(&session.key) {
                return Err(AppError::Unauthorized);
            }
            // At the cap, the oldest connection goes: on flaky mobile networks
            // it is usually a dead socket the server has not noticed yet.
            if let Some(conns) = inner.conns.get_mut(&pid) {
                while conns.len() >= MAX_CONNECTIONS_PER_PARTICIPANT {
                    let oldest = conns.remove(0);
                    oldest.kill.trigger(super::ws::close::TOO_MANY_CONNECTIONS);
                }
            }
            if !inner.state.is_member(pid) {
                // Session outlived the seat (long disconnect, room reloaded): rejoin transparently.
                inner.state.reserve(pid, session.display_name.clone(), session.is_creator, now)?;
            }
            let was_quiet = inner.state.connected_count() == 0;
            let effects = inner.state.connect(pid, now)?;
            let arrived = effects
                .iter()
                .any(|e| matches!(e, Effect::BroadcastExcept(_, ServerEvent::ParticipantJoined { .. })));
            if was_quiet && arrived && self.should_push(&mut inner, now) {
                let playing = inner.state.playback.item.as_ref().map(|i| i.title.clone());
                self.notify_room(
                    inner.room_id,
                    &room.slug,
                    inner.state.name.clone(),
                    session.display_name.clone(),
                    playing,
                );
            }
            inner.empty_since = None;
            let snapshot = encode(&inner.state.snapshot(pid, ice, now));
            // The channel is fresh, so this cannot fail for capacity.
            let _ = tx.try_send(snapshot);
            if !inner.uploads_told.is_empty() {
                let _ = tx.try_send(encode(&ServerEvent::UploadProgress {
                    uploads: inner.uploads_told.clone(),
                }));
            }
            inner.conns.entry(pid).or_default().push(Conn { id: conn_id, tx, kill });
            inner.dispatch(effects);
            drop(inner);
            return Ok((room, conn_id));
        }
    }

    pub fn detach(self: &Arc<Self>, room: &Arc<LiveRoom>, pid: Uuid, conn_id: u64) {
        let mut inner = room.inner.lock().unwrap();
        if let Some(conns) = inner.conns.get_mut(&pid) {
            conns.retain(|c| c.id != conn_id);
            if conns.is_empty() {
                inner.conns.remove(&pid);
            }
        }
        let effects = inner.state.disconnect(pid, now_ms());
        inner.dispatch(effects);
        drop(inner);

        // Hand host controls on if a host does not come back soon, and remove
        // the participant if they do not come back within the grace window.
        let grace = self.config.limits.reconnect_grace;
        for after in [Duration::from_millis(HOST_HANDOFF_MS as u64), grace] {
            let hub = self.clone();
            let room = room.clone();
            tokio::spawn(async move {
                tokio::time::sleep(after + Duration::from_millis(50)).await;
                hub.sweep_room(&room, now_ms());
            });
        }
    }

    fn sweep_room(&self, room: &LiveRoom, now: i64) {
        let mut inner = room.inner.lock().unwrap();
        let grace = self.config.limits.reconnect_grace.as_millis() as i64;
        let effects = inner.state.sweep(now, grace, RESERVATION_TTL_MS);
        inner.dispatch(effects);
        let LiveInner { budgets, state, .. } = &mut *inner;
        budgets.retain(|pid, b| state.is_member(*pid) || Arc::strong_count(b) > 1);
        if inner.state.is_empty() && inner.empty_since.is_none() {
            inner.empty_since = Some(now);
        }
    }

    pub fn leave(&self, room: &LiveRoom, pid: Uuid) {
        let mut inner = room.inner.lock().unwrap();
        let effects = inner.state.leave(pid);
        inner.dispatch(effects);
        // Close any other tabs of this participant, telling them they left.
        if let Some(conns) = inner.conns.remove(&pid) {
            for c in conns {
                c.kill.trigger(super::ws::close::LEFT);
            }
        }
        if inner.state.is_empty() {
            inner.empty_since = Some(now_ms());
        }
        drop(inner);
        self.revoke(pid);
    }

    /// Host removes `target`: everyone is told, their tabs close, their sessions end.
    pub fn kick(&self, room: &LiveRoom, actor: Uuid, target: Uuid) -> Result<(), AppError> {
        let mut inner = room.inner.lock().unwrap();
        let effects = inner.state.kick(actor, target)?;
        inner.dispatch(effects);
        // Revoke while still holding the room lock, so a connection that is
        // authenticating right now cannot re-reserve the seat; and keep the
        // device out of this room for a while.
        let devices: Vec<String> = {
            let mut sessions = self.sessions.lock().unwrap();
            let devices: Vec<String> = sessions
                .values()
                .filter(|s| s.participant_id == target)
                .filter_map(|s| s.device.clone())
                .collect();
            // Spare sessions of the same device go too, but not other tabs
            // that are in the room as someone else.
            let here: Vec<Uuid> = inner.state.participants().iter().map(|p| p.id).collect();
            sessions.retain(|_, s| {
                let same_device = s.device.as_ref().is_some_and(|d| devices.contains(d));
                let spare = s.slug == room.slug && same_device && !s.is_creator && !here.contains(&s.participant_id);
                s.participant_id != target && !spare
            });
            devices
        };
        let until = now_ms() + KICK_BAN_MS;
        for device in devices {
            inner.bans.insert(device, until);
        }
        if let Some(conns) = inner.conns.remove(&target) {
            for c in conns {
                let _ = c.tx.try_send(encode(&ServerEvent::Error {
                    code: "kicked".into(),
                    message: "The host removed you from this room".into(),
                    nonce: None,
                }));
                c.kill.trigger(super::ws::close::KICKED);
            }
        }
        drop(inner);
        tracing::info!(room = %room.slug, %actor, %target, "participant kicked");
        Ok(())
    }

    /// Applies one client event. Errors are reported back to the sender only.
    pub async fn handle(&self, room: &Arc<LiveRoom>, pid: Uuid, event: ClientEvent) -> Result<(), AppError> {
        if let ClientEvent::StartCountdown = event {
            return self.start_countdown(room, pid);
        }
        if let ClientEvent::QueueAdd { url, nonce } = &event {
            return self.queue_add(room, pid, AddRequest::Video(url), nonce.clone()).await;
        }
        if let ClientEvent::QueueAddPlaylist { url, nonce } = &event {
            return self.queue_add(room, pid, AddRequest::Playlist(url), nonce.clone()).await;
        }
        if let ClientEvent::QueueAddUpload { upload_id, nonce } = &event {
            return self.queue_add(room, pid, AddRequest::Upload(*upload_id), nonce.clone()).await;
        }
        if let ClientEvent::Kick { participant_id } = event {
            return self.kick(room, pid, participant_id);
        }
        let now = now_ms();
        let persist = {
            let mut inner = room.inner.lock().unwrap();
            let room_id = inner.room_id;
            let s = &mut inner.state;
            let arrived = match (&event, &s.playback.item) {
                (ClientEvent::PlaybackControl { .. }, Some(item)) if item.media_url.is_some() => {
                    Uuid::parse_str(&item.video_id).ok().and_then(|id| self.uploads.playable(id))
                }
                _ => None,
            };
            let effects = match event {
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
                ClientEvent::VoiceJoin { muted, camera, leaking } => {
                    let mut fx = s.voice_join(pid, VoiceState { muted, camera, leaking })?;
                    // Admitted to the call: hand out the key to its SFU room.
                    if let (Some(sfu), Some(me)) = (&self.sfu, s.participant(pid)) {
                        let token = sfu.join_token(room_id, pid, &me.display_name);
                        fx.push(Effect::To(
                            pid,
                            ServerEvent::CallToken {
                                url: sfu.url().to_string(),
                                token,
                            },
                        ));
                    }
                    fx
                }
                ClientEvent::VoiceUpdate { muted, camera, leaking } => s.voice_update(pid, VoiceState { muted, camera, leaking })?,
                ClientEvent::VoiceLeave => {
                    let fx = s.voice_leave(pid)?;
                    inner.evict_from_call(pid);
                    fx
                }
                // Signals racing a peer leaving the call are dropped quietly:
                // the sender learns about the departure from presence events.
                ClientEvent::VoiceSignal { to, data } => s.voice_signal(pid, to, data).unwrap_or_default(),
                ClientEvent::HostTransfer { to } => s.host_transfer(pid, to)?,
                // Handled by the connection loop.
                ClientEvent::Auth { .. }
                | ClientEvent::Ping { .. }
                | ClientEvent::Leave
                | ClientEvent::QueueAdd { .. }
                | ClientEvent::QueueAddPlaylist { .. }
                | ClientEvent::QueueAddUpload { .. }
                | ClientEvent::StartCountdown
                | ClientEvent::Kick { .. } => Vec::new(),
            };
            inner.dispatch(effects)
        };
        for msg in persist {
            if let Err(err) = self.store.insert_chat(room.id, &msg).await {
                // The message was delivered live; losing it from history is acceptable.
                tracing::warn!(room = %room.slug, error = %err, "failed to persist chat message");
            }
            if room.chat_stored.fetch_add(1, Ordering::Relaxed) % 200 == 0 {
                if let Err(err) = self.store.trim_chat(room.id, CHAT_STORED_MAX).await {
                    tracing::warn!(room = %room.slug, error = %err, "failed to trim stored chat");
                }
            }
        }
        Ok(())
    }

    /// Pauses, shows everyone 3-2-1, then plays from the same spot.
    fn start_countdown(&self, room: &Arc<LiveRoom>, pid: Uuid) -> Result<(), AppError> {
        let version = {
            let mut inner = room.inner.lock().unwrap();
            let (effects, version) = inner.state.start_countdown(pid, now_ms())?;
            inner.dispatch(effects);
            version
        };
        let room = room.clone();
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_millis(COUNTDOWN_MS as u64)).await;
            let mut inner = room.inner.lock().unwrap();
            let effects = inner.state.finish_countdown(version, now_ms());
            inner.dispatch(effects);
        });
        Ok(())
    }

    pub async fn resolve_video(&self, url: &str, added_by: Uuid, added_by_name: String) -> Result<QueueItem, AppError> {
        let parsed = youtube::parse_video_url(url)?;
        let meta = self.youtube.metadata(&parsed.video_id).await?;
        Ok(QueueItem {
            id: Uuid::new_v4(),
            video_id: parsed.video_id,
            title: meta.title,
            author: meta.author,
            thumbnail_url: meta.thumbnail_url,
            start: parsed.start,
            added_by,
            added_by_name,
            media_url: None,
            subtitle_url: None,
            subtitle_tracks: Vec::new(),
        })
    }

    /// An upload of this room (finished, or watchable already), as a queue item.
    async fn resolve_upload(&self, slug: &str, id: Uuid, added_by: Uuid, added_by_name: String) -> Result<QueueItem, AppError> {
        let meta = self.uploads.watchable(slug, id).await?;
        Ok(QueueItem {
            id: Uuid::new_v4(),
            video_id: id.to_string(),
            media_url: Some(meta.media_url(id)),
            subtitle_url: meta.subtitle_url(id),
            subtitle_tracks: meta.subtitle_tracks(id),
            title: meta.name,
            author: None,
            thumbnail_url: String::new(),
            start: None,
            added_by,
            added_by_name,
        })
    }

    /// Up to this many videos of a playlist go into the queue at once.
    const PLAYLIST_MAX: usize = 50;

    async fn resolve_playlist(&self, url: &str, added_by: Uuid, added_by_name: String, max: usize) -> Result<Vec<QueueItem>, AppError> {
        let list_id = youtube::parse_playlist_url(url)?;
        let videos = self.search.playlist(&list_id, max.min(Self::PLAYLIST_MAX)).await?;
        if videos.is_empty() {
            return Err(AppError::InvalidVideo("That playlist has no videos that can play here".into()));
        }
        Ok(videos
            .into_iter()
            .map(|v| QueueItem {
                id: Uuid::new_v4(),
                thumbnail_url: format!("https://i.ytimg.com/vi/{}/mqdefault.jpg", v.video_id),
                video_id: v.video_id,
                title: v.title,
                author: Some(v.channel).filter(|c| !c.is_empty()),
                start: None,
                added_by,
                added_by_name: added_by_name.clone(),
                media_url: None,
                subtitle_url: None,
                subtitle_tracks: Vec::new(),
            })
            .collect())
    }

    async fn queue_add(&self, room: &LiveRoom, pid: Uuid, request: AddRequest<'_>, nonce: Option<String>) -> Result<(), AppError> {
        let nonce = nonce.filter(|n| n.len() <= super::protocol::NONCE_MAX);
        let key = nonce.clone().map(|n| (pid, n));
        // Check permission before the network round trip, and again after it.
        let name = {
            let mut inner = room.inner.lock().unwrap();
            if let Some(key) = &key {
                match inner.adds.iter().find(|(k, _)| k == key).map(|(_, s)| *s) {
                    // A re-send of a request still being processed: the original answers.
                    Some(AddState::InFlight) => return Ok(()),
                    // Already added; the reply was lost with the old connection.
                    Some(AddState::Done) => {
                        let event = ServerEvent::QueueUpdated {
                            queue: inner.state.queue.items(),
                            actor_id: Some(pid),
                            nonce,
                        };
                        inner.dispatch(vec![Effect::To(pid, event)]);
                        return Ok(());
                    }
                    None => {}
                }
            }
            inner.state.can_add_to_queue(pid)?;
            if let Some(key) = &key {
                if inner.adds.len() >= RECENT_ADDS {
                    inner.adds.pop_front();
                }
                inner.adds.push_back((key.clone(), AddState::InFlight));
            }
            let room_left = self.config.limits.max_queue_len.saturating_sub(inner.state.queue.len()) + 1;
            (
                inner.state.participant(pid).map(|p| p.display_name.clone()).unwrap_or_default(),
                room_left,
            )
        };
        let (name, room_left) = name;
        let finish = |room: &LiveRoom, done: bool| {
            if let Some(key) = &key {
                let mut inner = room.inner.lock().unwrap();
                if let Some(pos) = inner.adds.iter().position(|(k, _)| k == key) {
                    if done {
                        inner.adds[pos].1 = AddState::Done;
                    } else {
                        inner.adds.remove(pos);
                    }
                }
            }
        };
        let items = match request {
            AddRequest::Playlist(url) => self.resolve_playlist(url, pid, name, room_left).await,
            AddRequest::Video(url) => self.resolve_video(url, pid, name).await.map(|item| vec![item]),
            AddRequest::Upload(id) => self.resolve_upload(&room.slug, id, pid, name).await.map(|item| vec![item]),
        };
        let items = match items {
            Ok(items) => items,
            Err(err) => {
                finish(room, false);
                return Err(err);
            }
        };
        let mut inner = room.inner.lock().unwrap();
        let mut effects = match inner.state.queue_add_many(pid, items, now_ms()) {
            Ok((fx, _)) => fx,
            Err(err) => {
                drop(inner);
                finish(room, false);
                return Err(err);
            }
        };
        // Echo the nonce so the sender can match this result to its request.
        for effect in &mut effects {
            if let Effect::Broadcast(ServerEvent::PlaybackChanged { nonce: n, .. } | ServerEvent::QueueUpdated { nonce: n, .. }) = effect {
                *n = nonce.clone();
            }
        }
        inner.dispatch(effects);
        drop(inner);
        finish(room, true);
        Ok(())
    }

    // ------------------------------------------------------------ push notifications

    /// Loads (or creates once and stores) the VAPID key push subscriptions are tied to.
    pub async fn init_push(&self) -> Result<(), AppError> {
        let stored = match &self.config.vapid_private_key {
            Some(key) => key.clone(),
            None => {
                let (_, fresh) = Vapid::from_private(None, String::new())?;
                self.store.setting_or_insert("vapid_private_key", &fresh).await?
            }
        };
        let (vapid, _) = Vapid::from_private(Some(&stored), self.config.vapid_subject.clone())?;
        let _ = self.push.set(Arc::new(Pusher::new(vapid)));
        Ok(())
    }

    pub fn push_public_key(&self) -> Option<String> {
        self.push.get().map(|p| p.vapid.public_key.clone())
    }

    pub async fn subscribe_push(&self, slug: &str, token: &str, sub: Subscription, lang: &str) -> Result<(), AppError> {
        self.authenticate(slug, token)?;
        if self.push.get().is_none() {
            return Err(AppError::Unavailable("Notifications aren't set up on this server".into()));
        }
        sub.validate()?;
        let room = self.load(slug).await?;
        let lang = match lang {
            "id" | "zh" => lang,
            _ => "en",
        };
        self.store.add_push(room.id, &sub, lang).await?;
        Ok(())
    }

    pub async fn unsubscribe_push(&self, slug: &str, token: &str, endpoint: &str) -> Result<(), AppError> {
        self.authenticate(slug, token)?;
        let room = self.load(slug).await?;
        self.store.remove_push(room.id, endpoint).await?;
        Ok(())
    }

    /// At most one "someone started watching" per room every 10 minutes, and
    /// none right after this server started (everyone is reconnecting then).
    fn should_push(&self, inner: &mut LiveInner, now: i64) -> bool {
        const EVERY_MS: i64 = 10 * 60 * 1000;
        const STARTUP_QUIET_MS: i64 = 2 * 60 * 1000;
        if self.push.get().is_none() || now - self.started_at < STARTUP_QUIET_MS || now - inner.last_push < EVERY_MS {
            return false;
        }
        inner.last_push = now;
        true
    }

    fn notify_room(&self, room_id: Uuid, slug: &str, room_name: String, who: String, playing: Option<String>) {
        let Some(pusher) = self.push.get().cloned() else {
            return;
        };
        let store = self.store.clone();
        let slug = slug.to_string();
        tokio::spawn(async move {
            let subs = match store.push_subscriptions(room_id).await {
                Ok(s) => s,
                Err(err) => {
                    tracing::warn!(error = %err, "could not load push subscriptions");
                    return;
                }
            };
            let mut sent = 0;
            for (sub, lang) in subs {
                let notice = started_notice(&slug, &room_name, &who, playing.as_deref(), &lang);
                match pusher.send(&sub, &notice).await {
                    Delivery::Sent => sent += 1,
                    Delivery::Gone => {
                        let _ = store.remove_push(room_id, &sub.endpoint).await;
                    }
                    Delivery::Failed => {}
                }
            }
            tracing::info!(room = %slug, sent, "room start notifications sent");
        });
    }

    // ------------------------------------------------------------ host actions over REST

    pub async fn update_settings(&self, slug: &str, token: &str, change: SettingsChange) -> Result<RoomInfo, AppError> {
        let SettingsChange {
            name,
            control_mode,
            queue_mode,
            order_mode,
            permanent,
            pin,
            mode,
            modes,
            sound,
            duck,
            film_volume,
        } = change;
        let session = self.authenticate(slug, token)?;
        let room = self.load(slug).await?;
        let is_host = room
            .inner
            .lock()
            .unwrap()
            .state
            .participant(session.participant_id)
            .is_some_and(|p| p.is_host);
        if !is_host {
            return Err(AppError::forbidden("Only the host can change room settings"));
        }
        let password_hash = match pin.as_deref() {
            None => None,
            Some("") => Some(None),
            Some(p) => Some(Some(self.hash_pin(validation::room_pin(p)?).await?)),
        };
        let pin_changed = password_hash.is_some();
        let (info, stored_hash) = {
            let mut inner = room.inner.lock().unwrap();
            let effects = inner
                .state
                .update_settings(session.participant_id, name, control_mode, queue_mode, permanent, password_hash)?;
            inner.dispatch(effects);
            let effects = inner
                .state
                .set_mode(session.participant_id, mode, sound, order_mode, modes, now_ms())?;
            inner.dispatch(effects);
            if let Some(level) = duck {
                let effects = inner.state.set_duck(session.participant_id, level)?;
                inner.dispatch(effects);
            }
            if let Some(volume) = film_volume {
                let effects = inner.state.set_film_volume(session.participant_id, volume)?;
                inner.dispatch(effects);
            }
            if pin_changed {
                self.pin_failures.lock().unwrap().remove(&room.id);
            }
            (inner.state.info(), inner.state.password_hash.clone())
        };
        self.store
            .update_room(room.id, &info.name, info.settings, stored_hash.as_deref())
            .await?;
        Ok(info)
    }

    // ------------------------------------------------------------ developer API

    async fn owned_room(&self, slug: &str, api_key_id: Uuid) -> Result<Arc<LiveRoom>, AppError> {
        let room = self.load(slug).await?;
        let owner = room.inner.lock().unwrap().state.api_key_id;
        if owner != Some(api_key_id) {
            // Same answer as a missing room: do not reveal rooms owned by others.
            return Err(AppError::RoomNotFound);
        }
        Ok(room)
    }

    pub async fn api_enqueue(&self, slug: &str, api_key_id: Uuid, urls: &[String], play_now: bool) -> Result<ApiRoomStatus, AppError> {
        let room = self.owned_room(slug, api_key_id).await?;
        let mut items = Vec::with_capacity(urls.len());
        for url in urls {
            items.push(self.resolve_video(url, Uuid::nil(), "API".into()).await?);
        }
        {
            let mut inner = room.inner.lock().unwrap();
            let now = now_ms();
            for (i, item) in items.into_iter().enumerate() {
                let effects = if play_now && i == 0 {
                    inner.state.play_now(None, item, now)
                } else {
                    inner.state.enqueue(None, item, now)
                };
                inner.dispatch(effects);
            }
        }
        self.api_status(slug, api_key_id).await
    }

    /// Starts a freshly created room with an already resolved video.
    pub async fn seed_item(&self, slug: &str, item: QueueItem) -> Result<(), AppError> {
        let room = self.load(slug).await?;
        let mut inner = room.inner.lock().unwrap();
        let effects = inner.state.enqueue(None, item, now_ms());
        inner.dispatch(effects);
        Ok(())
    }

    pub async fn api_status(&self, slug: &str, api_key_id: Uuid) -> Result<ApiRoomStatus, AppError> {
        let room = self.owned_room(slug, api_key_id).await?;
        let inner = room.inner.lock().unwrap();
        let now = now_ms();
        Ok(ApiRoomStatus {
            room: inner.state.info(),
            participant_count: inner.state.participants().len(),
            now_playing: inner.state.playback.item.clone(),
            status: inner.state.playback.status,
            position: inner.state.playback.position_at(now),
            queue: inner.state.queue.items(),
        })
    }

    // ------------------------------------------------------------ housekeeping

    /// Deletes expired uploads, keeping the ones a loaded room still uses.
    pub async fn sweep_uploads(&self) {
        let rooms: Vec<Arc<LiveRoom>> = self.rooms.lock().unwrap().values().cloned().collect();
        let mut in_use = std::collections::HashSet::new();
        for room in rooms {
            let inner = room.inner.lock().unwrap();
            let state = &inner.state;
            let items = state.queue.items().into_iter().chain(state.playback.item.clone());
            for item in items.filter(|i| i.media_url.is_some()) {
                if let Ok(id) = Uuid::parse_str(&item.video_id) {
                    in_use.insert(id);
                }
            }
        }
        self.uploads.sweep(&in_use).await;
    }

    /// Holds or continues every room whose video is still being uploaded.
    pub fn follow_uploads(&self) {
        let rooms: Vec<Arc<LiveRoom>> = self.rooms.lock().unwrap().values().cloned().collect();
        let now = now_ms();
        for room in rooms {
            let mut inner = room.inner.lock().unwrap();
            let uploads: Vec<UploadView> = inner
                .state
                .upload_ids()
                .into_iter()
                .filter_map(|id| self.uploads.progress(id))
                .collect();
            if uploads != inner.uploads_told {
                inner.uploads_told = uploads.clone();
                inner.dispatch(vec![Effect::Broadcast(ServerEvent::UploadProgress { uploads })]);
            }
            let playback = &inner.state.playback;
            let Some(id) = playback
                .item
                .as_ref()
                .filter(|i| i.media_url.is_some() && (playback.status == PlayStatus::Playing || playback.waiting))
                .and_then(|i| Uuid::parse_str(&i.video_id).ok())
            else {
                continue;
            };
            let playable = self.uploads.playable(id);
            let effects = if playable.is_none() && playback.waiting && !self.uploads.exists(id) {
                // It expired half-way, or the server restarted.
                inner.state.drop_upload(id, now)
            } else {
                inner.state.follow_upload(playable, now)
            };
            inner.dispatch(effects);
        }
    }

    /// Ends uploads whose uploader is no longer in the room, so nobody waits
    /// for (or watches half of) a film that will never arrive.
    pub async fn drop_left_uploads(&self) {
        for (id, slug, owner) in self.uploads.quiet() {
            let room = self.rooms.lock().unwrap().get(&slug).cloned();
            let gone = room.is_some_and(|r| !r.inner.lock().unwrap().state.is_member(owner));
            if gone && self.cancel_upload(&slug, owner, id).await.is_ok() {
                tracing::info!(%id, "upload ended: its uploader left the room");
            }
        }
    }

    pub async fn cancel_upload(&self, slug: &str, pid: Uuid, id: Uuid) -> Result<(), AppError> {
        if !self.uploads.cancel(slug, pid, id).await? {
            return Ok(());
        }
        let room = self.rooms.lock().unwrap().get(slug).cloned();
        if let Some(room) = room {
            let mut inner = room.inner.lock().unwrap();
            let effects = inner.state.drop_upload(id, now_ms());
            inner.dispatch(effects);
        }
        Ok(())
    }

    /// Periodic maintenance: sweep presence, unload idle rooms, expire sessions,
    /// mark active rooms in the database.
    pub async fn maintenance(self: &Arc<Self>) {
        // Save before deciding what to unload, so nothing unsaved is dropped.
        self.flush().await;
        let now = now_ms();
        let idle_ms = self.config.limits.idle_room_ttl.as_millis() as i64;
        let rooms: Vec<Arc<LiveRoom>> = self.rooms.lock().unwrap().values().cloned().collect();
        let mut active = Vec::new();
        let mut unload = Vec::new();
        for room in rooms {
            self.sweep_room(&room, now);
            self.check_call(&room);
            let inner = room.inner.lock().unwrap();
            if !inner.state.is_empty() {
                active.push(room.id);
            } else if inner.empty_since.is_some_and(|t| now - t >= idle_ms) {
                unload.push(room.slug.clone());
            }
        }
        if !unload.is_empty() {
            let mut map = self.rooms.lock().unwrap();
            for slug in &unload {
                // Re-check under the map lock: someone may have joined meanwhile.
                let removable = map.get(slug).is_some_and(|r| {
                    let mut inner = r.inner.lock().unwrap();
                    // A change since the flush above waits for the next round.
                    let empty = inner.state.is_empty() && !inner.dirty;
                    if empty {
                        inner.unloaded = true;
                    }
                    empty
                });
                if removable {
                    map.remove(slug);
                    tracing::debug!(room = %slug, "idle room unloaded");
                }
            }
        }
        self.sessions.lock().unwrap().retain(|_, s| s.expires_at > now);
        if let Err(err) = self.store.touch_rooms(&active).await {
            tracing::warn!(error = %err, "failed to mark rooms active");
        }
    }

    /// Removes people from the room's LiveKit call who are not in the room: a
    /// kicked person's call token stays valid for a while after the kick.
    fn check_call(&self, room: &Arc<LiveRoom>) {
        let Some(sfu) = self.sfu.clone() else { return };
        if !room.inner.lock().unwrap().state.participants().iter().any(|p| p.voice.is_some()) {
            return;
        }
        let room = room.clone();
        tokio::spawn(async move {
            for id in sfu.participants(room.id).await {
                let member = room.inner.lock().unwrap().state.is_member(id);
                if !member {
                    sfu.remove(room.id, id).await;
                }
            }
        });
    }

    /// Saves the video and queue of every room that changed since the last save.
    pub async fn flush(&self) {
        let rooms: Vec<Arc<LiveRoom>> = self.rooms.lock().unwrap().values().cloned().collect();
        for room in rooms {
            let json = {
                let mut inner = room.inner.lock().unwrap();
                if !inner.dirty {
                    continue;
                }
                inner.dirty = false;
                serde_json::to_string(&inner.state.save(now_ms())).expect("room state serializes")
            };
            if let Err(err) = self.store.save_room_state(room.id, &json).await {
                tracing::warn!(room = %room.slug, error = %err, "failed to save room state");
                room.inner.lock().unwrap().dirty = true; // try again next time
            }
        }
    }

    /// Deletes rooms nobody used within the retention window.
    pub async fn purge_inactive_rooms(&self) -> Result<u64, AppError> {
        let cutoff = now_ms() - self.config.limits.room_retention.as_millis() as i64;
        let deleted = self.store.delete_inactive_rooms(cutoff).await?;
        if deleted > 0 {
            tracing::info!(deleted, "purged inactive rooms");
        }
        Ok(deleted)
    }
}

/// A host's settings change; `None` fields stay as they are.
#[derive(Debug, Default, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SettingsChange {
    pub name: Option<String>,
    pub control_mode: Option<ControlMode>,
    pub queue_mode: Option<QueueMode>,
    pub order_mode: Option<ControlMode>,
    /// Keep the room (and its link) forever.
    pub permanent: Option<bool>,
    /// New 4-digit PIN; an empty string removes it.
    pub pin: Option<String>,
    pub mode: Option<RoomMode>,
    pub modes: Option<RoomModes>,
    pub sound: Option<SoundMode>,
    pub duck: Option<DuckLevel>,
    pub film_volume: Option<FilmVolume>,
}

#[derive(serde::Serialize)]
pub struct ApiRoomStatus {
    pub room: RoomInfo,
    pub participant_count: usize,
    pub now_playing: Option<QueueItem>,
    pub status: PlayStatus,
    pub position: f64,
    pub queue: Vec<QueueItem>,
}

/// "Riky started watching" in the subscriber's language.
fn started_notice(slug: &str, room_name: &str, who: &str, playing: Option<&str>, lang: &str) -> Notice {
    // Video titles carry " | Official Trailer | Channel"; keep the first part.
    let title = playing.map(|t| t.split('|').next().unwrap_or(t).trim().to_string());
    let body = match (lang, title) {
        ("id", Some(t)) => format!("{who} sedang nonton {t}. Ketuk untuk gabung."),
        ("id", None) => format!("{who} mulai nonton bareng. Ketuk untuk gabung."),
        ("zh", Some(t)) => format!("{who} 正在看《{t}》。点按加入。"),
        ("zh", None) => format!("{who} 开了一场一起看。点按加入。"),
        (_, Some(t)) => format!("{who} is watching {t}. Tap to join."),
        (_, None) => format!("{who} started a watch party. Tap to join."),
    };
    Notice {
        title: room_name.to_string(),
        body,
        url: format!("/r/{slug}"),
        tag: format!("room-{slug}"),
    }
}

#[cfg(test)]
mod notice_tests {
    use super::*;

    #[test]
    fn notices_speak_the_subscribers_language() {
        let n = started_notice(
            "k7Qm2xPa9Rt4",
            "Friday night",
            "Riky",
            Some("Wildwood | Official Trailer | Studio"),
            "id",
        );
        assert_eq!(n.title, "Friday night");
        assert_eq!(n.body, "Riky sedang nonton Wildwood. Ketuk untuk gabung.");
        assert_eq!(n.url, "/r/k7Qm2xPa9Rt4");
        let n = started_notice("k7Qm2xPa9Rt4", "Friday night", "Riky", None, "en");
        assert_eq!(n.body, "Riky started a watch party. Tap to join.");
        let n = started_notice("k7Qm2xPa9Rt4", "Friday night", "Riky", Some("Wildwood | Trailer"), "zh");
        assert_eq!(n.body, "Riky 正在看《Wildwood》。点按加入。");
    }
}
