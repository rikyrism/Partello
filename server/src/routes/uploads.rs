//! Uploading a video file in chunks, and serving finished files (see `crate::uploads`).

use axum::{
    Json,
    body::Bytes,
    extract::{ConnectInfo, Path, Request, State},
    http::{HeaderMap, HeaderValue, StatusCode, header},
    response::{IntoResponse, Response},
};
use serde::{Deserialize, Serialize};
use std::net::SocketAddr;
use tower::ServiceExt;
use tower_http::services::ServeFile;
use uuid::Uuid;

use crate::{
    AppState,
    error::{ApiJson, ApiQuery, AppError, AppResult},
    uploads::{CHUNK_BYTES, ChunkProgress, Kind, MergeRequest, MergeStatus, parse_media_name},
};

use super::rooms::{bearer, ip};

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
    if !app.limiters.uploads.check(&session.participant_id) || !app.limiters.upload_ips.check(&ip(&app, &headers, peer)) {
        return Err(AppError::RateLimited);
    }
    let id = app
        .hub
        .uploads
        .create(&slug, session.participant_id, &req.name, req.size, req.kind)
        .await?;
    Ok((
        StatusCode::CREATED,
        Json(CreatedUpload {
            id,
            chunk_size: CHUNK_BYTES,
        }),
    ))
}

pub async fn chunk(
    State(app): State<AppState>,
    Path((slug, id)): Path<(String, Uuid)>,
    ApiQuery(q): ApiQuery<ChunkQuery>,
    headers: HeaderMap,
    body: Bytes,
) -> AppResult<Json<ChunkProgress>> {
    let token = bearer(&headers).ok_or(AppError::Unauthorized)?;
    let session = app.hub.authenticate(&slug, token)?;
    let progress = app.hub.uploads.append(&slug, session.participant_id, id, q.offset, &body).await?;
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

/// A finished upload, with range requests so players can seek.
pub async fn media(State(app): State<AppState>, Path(file): Path<String>, req: Request) -> Response {
    let Some(path) = parse_media_name(&file).and_then(|(id, ext)| app.hub.uploads.file_path(id, ext)) else {
        return StatusCode::NOT_FOUND.into_response();
    };
    let Ok(mut res) = ServeFile::new(path).oneshot(req).await;
    let headers = res.headers_mut();
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("private, max-age=86400"));
    headers.insert(header::X_CONTENT_TYPE_OPTIONS, HeaderValue::from_static("nosniff"));
    res.into_response()
}
