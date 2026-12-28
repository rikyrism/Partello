//! Partello backend library. `main.rs` wires it to the environment; tests use
//! [`build_state`] + [`routes::router`] with the in-memory store.

pub mod config;
pub mod database;
pub mod error;
pub mod ice;
pub mod observability;
pub mod progressive;
pub mod push;
pub mod rate_limit;
pub mod realtime;
pub mod room;
pub mod routes;
pub mod security;
pub mod sfu;
mod subtitles;
pub mod trending;
pub mod uploads;
pub mod validation;
pub mod youtube;
pub mod youtube_search;

use std::{net::IpAddr, sync::Arc, time::Duration};

use uuid::Uuid;

use crate::{config::Config, database::Store, rate_limit::KeyedLimiter, realtime::hub::Hub, youtube_search::SearchClient};

pub struct Limiters {
    pub create_room: KeyedLimiter<IpAddr>,
    pub join: KeyedLimiter<IpAddr>,
    pub create_key: KeyedLimiter<IpAddr>,
    /// Room settings: every PIN change costs an Argon2 run and a broadcast.
    pub settings: KeyedLimiter<IpAddr>,
    pub api_calls: KeyedLimiter<Uuid>,
    /// Per participant: searches cost YouTube quota.
    pub search: KeyedLimiter<Uuid>,
    /// Per participant: new uploads (not their chunks).
    pub uploads: KeyedLimiter<Uuid>,
    /// Per IP as well: every join is a new participant.
    pub upload_ips: KeyedLimiter<IpAddr>,
}

impl Default for Limiters {
    fn default() -> Self {
        Self {
            create_room: KeyedLimiter::new(10, Duration::from_secs(60)),
            join: KeyedLimiter::new(30, Duration::from_secs(60)),
            create_key: KeyedLimiter::new(5, Duration::from_secs(3600)),
            settings: KeyedLimiter::new(30, Duration::from_secs(60)),
            api_calls: KeyedLimiter::new(60, Duration::from_secs(60)),
            search: KeyedLimiter::new(15, Duration::from_secs(60)),
            uploads: KeyedLimiter::new(10, Duration::from_secs(3600)),
            upload_ips: KeyedLimiter::new(20, Duration::from_secs(3600)),
        }
    }
}

pub struct AppInner {
    pub config: Arc<Config>,
    pub hub: Arc<Hub>,
    pub search: Arc<SearchClient>,
    pub trending: Arc<trending::TrendingCache>,
    pub limiters: Limiters,
}

pub type AppState = Arc<AppInner>;

pub fn build_state(config: Config, store: Store) -> AppState {
    let config = Arc::new(config);
    let search = Arc::new(SearchClient::new(
        config.youtube_api_key.clone(),
        config.youtube_search_daily_budget,
    ));
    Arc::new(AppInner {
        hub: Arc::new(Hub::new(store, config.clone(), search.clone())),
        search,
        trending: Arc::default(),
        config,
        limiters: Limiters::default(),
    })
}

/// Background housekeeping: rooms watching an unfinished upload checked every
/// second, room state saved every 5s, presence sweeps every
/// 15s, retention purge and expired uploads hourly, the trending list daily.
pub fn spawn_maintenance(app: &AppState) {
    trending::spawn(
        app.hub.store.clone(),
        app.search.clone(),
        app.trending.clone(),
        app.config.trending_region.clone(),
        app.config.trending_schedule,
    );
    let saver = app.hub.clone();
    tokio::spawn(async move {
        let mut tick = tokio::time::interval(Duration::from_secs(5));
        loop {
            tick.tick().await;
            saver.flush().await;
        }
    });
    let follower = app.hub.clone();
    tokio::spawn(async move {
        let mut tick = tokio::time::interval(Duration::from_secs(1));
        tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        loop {
            tick.tick().await;
            follower.drop_left_uploads().await;
            follower.follow_uploads();
        }
    });
    let hub = app.hub.clone();
    tokio::spawn(async move {
        let mut tick = tokio::time::interval(Duration::from_secs(15));
        let mut n: u64 = 0;
        loop {
            tick.tick().await;
            hub.maintenance().await;
            hub.uploads.expire_pending().await;
            if n % 240 == 0 {
                if let Err(err) = hub.purge_inactive_rooms().await {
                    tracing::warn!(error = %err, "room purge failed");
                }
                hub.sweep_uploads().await;
            }
            n += 1;
        }
    });
}
