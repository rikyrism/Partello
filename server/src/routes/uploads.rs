//! Uploading a video file in chunks, and serving finished files (see `crate::uploads`).

use axum::{
    Json,
    body::Body,
    extract::{ConnectInfo, Path, Request, State},
    http::{HeaderMap, HeaderValue, StatusCode, header},
    response::{IntoResponse, Response},
};
use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use std::{net::SocketAddr, time::Duration};
use tower::ServiceExt;
use tower_http::services::ServeFile;
use uuid::Uuid;

use crate::{
    AppState,
    error::{ApiJson, ApiQuery, AppError, AppResult},
    uploads::{CHUNK_BYTES, ChunkProgress, ChunkTicket, Kind, MergeRequest, MergeStatus, parse_media_name},
};

use super::rooms::{bearer, ip};

/// A piece whose bytes stop arriving for this long is dropped.
const BODY_IDLE: Duration = Duration::from_secs(30);

#[derive(Deserialize)]
pub struct CreateUpload {
    /// The file's name; its extension picks the format (`.mp4`, `.m4v`, `.webm`).
    pub name: String,
    /// Size in bytes.
    pub size: u64,
    /// `video` (default), or `audio`/`subtitle` to combine with one.
    #[serde(default)]
    pub kind: Kind,
}

#[derive(Serialize)]
pub struct CreatedUpload {
    pub id: Uuid,
    /// Send the file in pieces no larger than this.
    pub chunk_size: usize,
}

#[derive(Deserialize)]
pub struct ChunkQuery {
    pub offset: u64,
}

pub async fn create(
    State(app): State<AppState>,
    Path(slug): Path<String>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    ApiJson(req): ApiJson<CreateUpload>,
) -> AppResult<(StatusCode, Json<CreatedUpload>)> {
    let token = bearer(&headers).ok_or(AppError::Unauthorized)?;
    let session = app.hub.authenticate(&slug, token)?;
    if !app.hub.uploads.enabled() {
        return Err(AppError::Unavailable("Uploading videos is turned off on this server".into()));
    }
    app.hub.check_can_add(&slug, session.participant_id).await?;
    let client = ip(&app, &headers, peer);
    if !app.limiters.uploads.check(&session.participant_id) || !app.limiters.upload_ips.check(&client) {
        return Err(AppError::RateLimited);
    }
    let id = app
        .hub
        .uploads
        .create(&slug, session.participant_id, &req.name, req.size, req.kind, client)
        .await?;
    Ok((
        StatusCode::CREATED,
        Json(CreatedUpload {
            id,
            chunk_size: CHUNK_BYTES,
        }),
    ))
}

/// Receives a piece, but only after the caller proved who they are: buffering
/// first would let anyone fill the server's memory. Without a ticket the bytes
/// are read and thrown away, so the client gets its answer, not a reset.
async fn receive(body: Body, ticket: Option<&ChunkTicket>) -> AppResult<Vec<u8>> {
    let mut stream = body.into_data_stream();
    let mut out = Vec::new();
    let mut total = 0;
    loop {
        let frame = tokio::time::timeout(BODY_IDLE, stream.next())
            .await
            .map_err(|_| AppError::Unavailable("The connection stalled; send that piece again".into()))?;
        let Some(frame) = frame else { return Ok(out) };
        let bytes = frame.map_err(|_| AppError::validation("That chunk did not arrive completely"))?;
        total += bytes.len();
        if total > CHUNK_BYTES {
            return Err(AppError::validation("That chunk does not fit the file"));
        }
        if let Some(ticket) = ticket {
            ticket.active();
            out.extend_from_slice(&bytes);
        }
    }
}

pub async fn chunk(
    State(app): State<AppState>,
    Path((slug, id)): Path<(String, Uuid)>,
    ApiQuery(q): ApiQuery<ChunkQuery>,
    headers: HeaderMap,
    body: Body,
) -> AppResult<Json<ChunkProgress>> {
    let token = bearer(&headers).ok_or(AppError::Unauthorized)?;
    let session = app.hub.authenticate(&slug, token)?;
    let ticket = app.hub.uploads.expect_chunk(session.participant_id, id, q.offset)?;
    let piece = receive(body, ticket.as_ref()).await?;
    let progress = app.hub.uploads.append(&slug, session.participant_id, id, q.offset, &piece).await?;
    Ok(Json(progress))
}

#[derive(Serialize)]
pub struct MergeStarted {
    pub id: Uuid,
}

/// Combines uploaded parts (video + separate audio/subtitles) into one playable file.
pub async fn merge(
    State(app): State<AppState>,
    Path(slug): Path<String>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    ApiJson(req): ApiJson<MergeRequest>,
) -> AppResult<(StatusCode, Json<MergeStarted>)> {
    let token = bearer(&headers).ok_or(AppError::Unauthorized)?;
    let session = app.hub.authenticate(&slug, token)?;
    app.hub.check_can_add(&slug, session.participant_id).await?;
    if !app.limiters.uploads.check(&session.participant_id) || !app.limiters.upload_ips.check(&ip(&app, &headers, peer)) {
        return Err(AppError::RateLimited);
    }
    let id = app.hub.uploads.start_merge(&slug, session.participant_id, req).await?;
    Ok((StatusCode::ACCEPTED, Json(MergeStarted { id })))
}

/// Whether a merge has finished (`working`, `done`, or `failed` with a message).
pub async fn status(
    State(app): State<AppState>,
    Path((slug, id)): Path<(String, Uuid)>,
    headers: HeaderMap,
) -> AppResult<Json<MergeStatus>> {
    let token = bearer(&headers).ok_or(AppError::Unauthorized)?;
    app.hub.authenticate(&slug, token)?;
    let status = app
        .hub
        .uploads
        .merge_status(&slug, id)
        .await
        .ok_or_else(|| AppError::InvalidVideo("That upload is not finished or has expired".into()))?;
    Ok(Json(status))
}

/// Cancels an unfinished upload; a room already watching it moves on.
pub async fn cancel(State(app): State<AppState>, Path((slug, id)): Path<(String, Uuid)>, headers: HeaderMap) -> AppResult<StatusCode> {
    let token = bearer(&headers).ok_or(AppError::Unauthorized)?;
    let session = app.hub.authenticate(&slug, token)?;
    app.hub.cancel_upload(&slug, session.participant_id, id).await?;
    Ok(StatusCode::NO_CONTENT)
}

/// An upload (finished, or as far as it has arrived), with range requests so
/// players can seek.
pub async fn media(State(app): State<AppState>, Path(file): Path<String>, req: Request) -> Response {
    let Some((id, ext)) = parse_media_name(&file) else {
        return StatusCode::NOT_FOUND.into_response();
    };
    let uploads = &app.hub.uploads;
    let mut early = None;
    if ext == "mp4" && uploads.file_path(id, ext).is_none() {
        early = uploads.serve_early(id, req.headers()).await;
    }
    let mut res = match early {
        Some(res) => res,
        // Looked up again: the upload may have finished a moment ago.
        None => {
            let Some(path) = uploads.file_path(id, ext) else {
                return StatusCode::NOT_FOUND.into_response();
            };
            let Ok(res) = ServeFile::new(path).oneshot(req).await;
            res.into_response()
        }
    };
    let headers = res.headers_mut();
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("private, max-age=86400"));
    // The file only gains a date when its upload completes; a player that
    // started earlier must not take that for a different file.
    headers.remove(header::LAST_MODIFIED);
    headers.insert(header::X_CONTENT_TYPE_OPTIONS, HeaderValue::from_static("nosniff"));
    res
}
