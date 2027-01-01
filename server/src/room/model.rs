//! Room, participant, and chat types shared by the store, REST, and realtime layers.

use serde::{Deserialize, Serialize};
use uuid::Uuid;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum ControlMode {
    /// Only the host can play, pause, seek, or skip.
    #[default]
    HostOnly,
    Everyone,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum QueueMode {
    /// Anyone can add; people remove their own items; the host removes anything.
    #[default]
    Everyone,
    HostOnly,
}

/// What the room is for.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum RoomMode {
    #[default]
    Watch,
    /// A jam session: a record player with lyrics, and the music stops when
    /// the queue runs out.
    Music,
}

impl RoomMode {
    pub fn as_str(self) -> &'static str {
        match self {
            RoomMode::Watch => "watch",
            RoomMode::Music => "music",
        }
    }
    pub fn parse(s: &str) -> Self {
        if s == "music" { RoomMode::Music } else { RoomMode::Watch }
    }
}

/// Which modes the host allows: with one, nobody can switch.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum RoomModes {
    #[default]
    Both,
    Watch,
    Music,
}

impl RoomModes {
    pub fn as_str(self) -> &'static str {
        match self {
            RoomModes::Both => "both",
            RoomModes::Watch => "watch",
            RoomModes::Music => "music",
        }
    }
    pub fn parse(s: &str) -> Self {
        match s {
            "watch" => RoomModes::Watch,
            "music" => RoomModes::Music,
            _ => RoomModes::Both,
        }
    }
    /// The only mode, when there is just one.
    pub fn only(self) -> Option<RoomMode> {
        match self {
            RoomModes::Both => None,
            RoomModes::Watch => Some(RoomMode::Watch),
            RoomModes::Music => Some(RoomMode::Music),
        }
    }
}

/// Whose devices play the songs in music mode.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum SoundMode {
    /// One speaker for the whole place; other devices are silent remotes.
    #[default]
    Host,
    Everyone,
}

impl SoundMode {
    pub fn as_str(self) -> &'static str {
        match self {
            SoundMode::Host => "host",
            SoundMode::Everyone => "everyone",
        }
    }
    pub fn parse(s: &str) -> Self {
        if s == "everyone" { SoundMode::Everyone } else { SoundMode::Host }
    }
}

/// How much the film gives way to voices in the call.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum DuckLevel {
    #[default]
    Off,
    Light,
    Strong,
}

impl DuckLevel {
    pub fn as_str(self) -> &'static str {
        match self {
            DuckLevel::Off => "off",
            DuckLevel::Light => "light",
            DuckLevel::Strong => "strong",
        }
    }
    pub fn parse(s: &str) -> Self {
        match s {
            "light" => DuckLevel::Light,
            "strong" => DuckLevel::Strong,
            _ => DuckLevel::Off,
        }
    }
}

/// The film's volume in percent, 0 to 100, on every device.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "u8", into = "u8")]
pub struct FilmVolume(u8);

impl Default for FilmVolume {
    fn default() -> Self {
        FilmVolume(100)
    }
}

impl TryFrom<u8> for FilmVolume {
    type Error = &'static str;
    fn try_from(percent: u8) -> Result<Self, Self::Error> {
        if percent > 100 {
            return Err("film_volume goes from 0 to 100");
        }
        Ok(FilmVolume(percent))
    }
}

impl From<FilmVolume> for u8 {
    fn from(volume: FilmVolume) -> u8 {
        volume.0
    }
}

impl ControlMode {
    pub fn as_str(self) -> &'static str {
        match self {
            ControlMode::HostOnly => "host_only",
            ControlMode::Everyone => "everyone",
        }
    }
    pub fn parse(s: &str) -> Self {
        if s == "everyone" {
            ControlMode::Everyone
        } else {
            ControlMode::HostOnly
        }
    }
}

impl QueueMode {
    pub fn as_str(self) -> &'static str {
        match self {
            QueueMode::HostOnly => "host_only",
            QueueMode::Everyone => "everyone",
        }
    }
    pub fn parse(s: &str) -> Self {
        if s == "host_only" {
            QueueMode::HostOnly
        } else {
            QueueMode::Everyone
        }
    }
}

/// Missing fields fall back to their defaults, so clients may send a partial object.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(default)]
pub struct RoomSettings {
    pub control_mode: ControlMode,
    pub queue_mode: QueueMode,
    /// Who may change the order of the queue.
    pub order_mode: ControlMode,
    /// Kept forever (never purged for inactivity), so the link stays valid.
    pub permanent: bool,
    pub mode: RoomMode,
    pub modes: RoomModes,
    pub sound: SoundMode,
    pub duck: DuckLevel,
    pub film_volume: FilmVolume,
}

impl RoomSettings {
    /// A room with one mode is in that mode.
    pub fn settled(mut self) -> Self {
        self.mode = self.modes.only().unwrap_or(self.mode);
        self
    }
}

/// A room as stored in the database.
#[derive(Debug, Clone)]
pub struct RoomRecord {
    pub id: Uuid,
    pub slug: String,
    pub name: String,
    pub host_key_hash: Vec<u8>,
    pub settings: RoomSettings,
    pub max_participants: u32,
    pub api_key_id: Option<Uuid>,
    pub created_at: i64,
    /// Argon2id PHC string of the room PIN, when set.
    pub password_hash: Option<String>,
}

/// Public room metadata.
#[derive(Debug, Clone, Serialize)]
pub struct RoomInfo {
    pub slug: String,
    pub name: String,
    pub settings: RoomSettings,
    pub max_participants: u32,
    pub created_at: i64,
    pub has_password: bool,
}

impl From<&RoomRecord> for RoomInfo {
    fn from(r: &RoomRecord) -> Self {
        Self {
            slug: r.slug.clone(),
            name: r.name.clone(),
            settings: r.settings,
            max_participants: r.max_participants,
            created_at: r.created_at,
            has_password: r.password_hash.is_some(),
        }
    }
}

#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq, Default)]
pub struct VoiceState {
    pub muted: bool,
    pub camera: bool,
    /// The film can be heard in this person's microphone.
    pub leaking: bool,
}

/// What everyone in the room sees about a participant.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Participant {
    pub id: Uuid,
    pub display_name: String,
    pub is_host: bool,
    /// The host let this person control playback.
    #[serde(default)]
    pub can_control: bool,
    /// False while the participant is inside the reconnect grace window.
    pub connected: bool,
    pub joined_at: i64,
    /// `None` when not in the call.
    pub voice: Option<VoiceState>,
}

#[derive(Debug, Clone, Serialize)]
pub struct ChatMessage {
    pub id: Uuid,
    pub participant_id: Uuid,
    pub display_name: String,
    pub body: String,
    pub created_at: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reply_to: Option<ReplyRef>,
    /// Echo of the sender's client nonce so it can reconcile its optimistic copy.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub nonce: Option<String>,
}

/// A quoted excerpt of the message a reply answers.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct ReplyRef {
    pub id: Uuid,
    pub participant_id: Uuid,
    pub display_name: String,
    pub body: String,
}

/// A song played in music mode in any room, and how often someone chose it.
/// Says nothing about who or where.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Song {
    pub video_id: String,
    pub title: String,
    pub author: Option<String>,
    pub thumbnail_url: String,
    pub plays: u32,
    /// Unix milliseconds.
    pub last_at: i64,
}
