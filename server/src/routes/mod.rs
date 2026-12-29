//! HTTP routing.

pub mod developer;
pub mod health;
pub mod rooms;
pub mod uploads;

use axum::{
    Router,
    extract::{DefaultBodyLimit, State},
    http::{HeaderName, HeaderValue, Method, StatusCode, Uri, header},
    response::{Html, IntoResponse, Response},
    routing::{get, patch, post},
};
use tower_http::{
    cors::{AllowOrigin, CorsLayer},
    request_id::{MakeRequestUuid, PropagateRequestIdLayer, SetRequestIdLayer},
    services::ServeDir,
    set_header::SetResponseHeaderLayer,
    trace::TraceLayer,
};

use crate::{AppState, realtime::ws::ws_handler, room::model::RoomMode};

const BODY_LIMIT: usize = 16 * 1024;
const OPENAPI: &str = include_str!("../../../docs/openapi.yaml");

/// Content Security Policy for the web app: the only third parties are the
/// YouTube player (script + iframe) and its thumbnail CDN. WebSocket origins
/// are listed explicitly because older Safari does not match `wss:` to `'self'`.
fn csp(app: &AppState) -> String {
    let sockets: Vec<String> = app
        .config
        .allowed_origins
        .iter()
        .filter_map(|o| {
            o.strip_prefix("https://")
                .map(|h| format!("wss://{h}"))
                .or_else(|| o.strip_prefix("http://").map(|h| format!("ws://{h}")))
        })
        .collect();
    // The LiveKit SFU, when calls go through one, is another socket origin.
    let sfu = app
        .config
        .livekit
        .as_ref()
        .and_then(|lk| url::Url::parse(&lk.url).ok())
        .map(|u| u.origin().ascii_serialization())
        .unwrap_or_default();
    let sfu_https = sfu.replacen("wss://", "https://", 1).replacen("ws://", "http://", 1);
    format!(
        "default-src 'self'; script-src 'self' 'wasm-unsafe-eval' https://www.youtube.com https://s.ytimg.com; \
         frame-src https://www.youtube.com https://www.youtube-nocookie.com; \
         img-src 'self' data: blob: https://i.ytimg.com; media-src 'self' blob:; \
         style-src 'self' 'unsafe-inline'; font-src 'self'; connect-src 'self' https://lrclib.net {} {sfu} {sfu_https}; \
         object-src 'none'; base-uri 'self'; frame-ancestors 'none'",
        sockets.join(" ")
    )
}

/// Hashed build assets never change; HTML must always be revalidated so a
/// deploy never leaves browsers pointing at deleted bundles.
async fn cache_headers(req: axum::extract::Request, next: axum::middleware::Next) -> axum::response::Response {
    let immutable = req.uri().path().starts_with("/assets/");
    let mut res = next.run(req).await;
    let is_html = res
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .is_some_and(|v| v.starts_with("text/html"));
    let value = if immutable && res.status().is_success() {
        Some("public, max-age=31536000, immutable")
    } else if is_html {
        Some("no-cache")
    } else {
        None
    };
    if let Some(v) = value {
        res.headers_mut().insert(header::CACHE_CONTROL, HeaderValue::from_static(v));
    }
    res
}

/// The description in `index.html`.
const ABOUT: &str = "Videos in sync, with chat, voice and camera. No sign-up.";

/// The web app's page. Link previews need full addresses, which only the
/// running server knows; a room link is announced as an invitation.
async fn page(State(app): State<AppState>, uri: Uri) -> Response {
    let Some(dir) = &app.config.static_dir else {
        return StatusCode::NOT_FOUND.into_response();
    };
    let Ok(html) = tokio::fs::read_to_string(dir.join("index.html")).await else {
        return StatusCode::NOT_FOUND.into_response();
    };
    let mut html = html.replace("__ORIGIN__", &app.config.public_base_url);
    if let Some(slug) = uri.path().strip_prefix("/r/") {
        let music = matches!(app.hub.room_summary(slug).await, Ok((room, ..)) if room.settings.mode == RoomMode::Music);
        let (title, about) = if music {
            (
                "You're invited to a jam session",
                "Add songs from your phone and follow the lyrics together. No sign-up.",
            )
        } else {
            ("You're invited to watch together", ABOUT)
        };
        html = html
            .replace(
                "og:title\" content=\"Watch together. Wherever.\"",
                &format!("og:title\" content=\"{title}\""),
            )
            .replace(
                &format!("og:description\" content=\"{ABOUT}\""),
                &format!("og:description\" content=\"{about}\""),
            );
    }
    Html(html).into_response()
}

pub fn router(app: AppState) -> Router {
    let x_request_id = HeaderName::from_static("x-request-id");

    let web_api = Router::new()
        .route("/rooms", post(rooms::create_room))
        .route("/rooms/{slug}", get(rooms::get_room))
        .route("/rooms/{slug}/join", post(rooms::join_room))
        .route("/rooms/{slug}/settings", patch(rooms::update_settings))
        .route("/rooms/{slug}/search", get(rooms::search))
        .route("/rooms/{slug}/songs", get(rooms::songs))
        .route("/rooms/{slug}/push", post(rooms::subscribe_push).delete(rooms::unsubscribe_push))
        .route("/push/key", get(rooms::push_key))
        .route("/trending", get(rooms::trending))
        .route("/rooms/{slug}/uploads", post(uploads::create))
        .route("/rooms/{slug}/uploads/merge", post(uploads::merge))
        .route(
            "/rooms/{slug}/uploads/{id}",
            get(uploads::status).put(uploads::chunk).delete(uploads::cancel),
        )
        .route("/media/{file}", get(uploads::media))
        .route("/rooms/{slug}/ws", get(ws_handler))
        .layer(cors(&app));

    // Developer API: server-to-server, so no CORS (keys must not live in browsers).
    let developer_api = Router::new()
        .route("/keys", post(developer::create_key))
        .route("/rooms", post(developer::create_room))
        .route("/rooms/{slug}", get(developer::room_status))
        .route("/rooms/{slug}/play", post(developer::play))
        .route("/rooms/{slug}/queue", post(developer::add_to_queue));

    let mut router = Router::new()
        .route("/healthz", get(health::health))
        .route("/readyz", get(health::ready))
        .route(
            "/api/openapi.yaml",
            get(|| async { ([(header::CONTENT_TYPE, "application/yaml")], OPENAPI) }),
        )
        .nest("/api", web_api)
        .nest("/api/v1", developer_api)
        .layer(DefaultBodyLimit::max(BODY_LIMIT));

    if let Some(dir) = &app.config.static_dir {
        router = router
            // A missing build file is a 404, never the page: under a hashed name
            // that would be cached for a year.
            .nest_service("/assets", ServeDir::new(dir.join("assets")))
            .route("/", get(page))
            .fallback_service(
                ServeDir::new(dir)
                    .append_index_html_on_directories(false)
                    .fallback(get(page).with_state(app.clone())),
            )
            .layer(axum::middleware::from_fn(cache_headers));
    }

    router
        .layer(SetResponseHeaderLayer::if_not_present(
            header::CONTENT_SECURITY_POLICY,
            HeaderValue::from_str(&csp(&app)).expect("CSP is ASCII"),
        ))
        .layer(SetResponseHeaderLayer::overriding(header::X_CONTENT_TYPE_OPTIONS, HeaderValue::from_static("nosniff")))
        .layer(SetResponseHeaderLayer::overriding(header::REFERRER_POLICY, HeaderValue::from_static("strict-origin-when-cross-origin")))
        .layer(SetResponseHeaderLayer::overriding(
            HeaderName::from_static("permissions-policy"),
            HeaderValue::from_static("camera=(self), microphone=(self), autoplay=(self \"https://www.youtube.com\"), fullscreen=(self \"https://www.youtube.com\")"),
        ))
        .layer(TraceLayer::new_for_http())
        .layer(PropagateRequestIdLayer::new(x_request_id.clone()))
        .layer(SetRequestIdLayer::new(x_request_id, MakeRequestUuid))
        .with_state(app)
}

fn cors(app: &AppState) -> CorsLayer {
    let origins: Vec<HeaderValue> = app
        .config
        .allowed_origins
        .iter()
        .filter_map(|o| HeaderValue::from_str(o).ok())
        .collect();
    CorsLayer::new()
        .allow_origin(AllowOrigin::list(origins))
        .allow_methods([Method::GET, Method::POST, Method::PATCH, Method::DELETE])
        .allow_headers([header::CONTENT_TYPE, header::AUTHORIZATION])
}
