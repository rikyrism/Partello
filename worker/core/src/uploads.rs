use serde::{Deserialize, Serialize};

/// Mirrors `server/src/uploads.rs`: one subtitle file of an upload, for players.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SubtitleTrack {
    pub url: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub lang: Option<String>,
}
