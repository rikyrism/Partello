use uuid::Uuid;

use super::{
    model::{ControlMode, DuckLevel, FilmVolume, QueueMode, RoomMode, RoomModes, RoomRecord, RoomSettings, SoundMode, VoiceState},
    playback::PlayStatus,
    queue::QueueItem,
    state::{Effect, RoomLimits, RoomState},
};
use crate::{
    error::AppError,
    realtime::protocol::{AskAction, PlaybackAction, ServerEvent},
};

const GRACE: i64 = 10_000;
const RESERVE_TTL: i64 = 60_000;

fn room(max: u32) -> RoomState {
    let record = RoomRecord {
        id: Uuid::new_v4(),
        slug: "abcdefghijkm".into(),
        name: "Test".into(),
        host_key_hash: vec![],
        settings: RoomSettings::default(),
        max_participants: max,
        api_key_id: None,
        created_at: 0,
        password_hash: None,
    };
    let limits = RoomLimits {
        max_voice: 2,
        max_queue: 3,
        chat_history: 3,
        chat_max_chars: 500,
        search_enabled: false,
        call_mode: crate::realtime::protocol::CallMode::Mesh,
        uploads: false,
        merge: false,
    };
    RoomState::new(&record, limits, vec![], 0)
}

fn join(r: &mut RoomState, name: &str, creator: bool) -> Uuid {
    let id = Uuid::new_v4();
    r.reserve(id, name.into(), creator, 0).unwrap();
    r.connect(id, 0).unwrap();
    id
}

fn item(n: u8, by: Uuid) -> QueueItem {
    QueueItem {
        id: Uuid::from_bytes([n; 16]),
        video_id: format!("video{n:06}"),
        title: format!("Video {n}"),
        author: None,
        thumbnail_url: String::new(),
        start: None,
        added_by: by,
        added_by_name: "x".into(),
        media_url: None,
        subtitle_url: None,
        subtitle_tracks: Vec::new(),
    }
}

fn kinds(fx: &[Effect]) -> Vec<&'static str> {
    fx.iter()
        .map(|e| {
            let ev = match e {
                Effect::Broadcast(ev) | Effect::BroadcastExcept(_, ev) | Effect::To(_, ev) => ev,
                Effect::PersistChat(_) => return "persist_chat",
                Effect::CountSong(_) => return "count_song",
            };
            match ev {
                ServerEvent::ParticipantJoined { .. } => "participant_joined",
                ServerEvent::ParticipantLeft { .. } => "participant_left",
                ServerEvent::ParticipantUpdated { .. } => "participant_updated",
                ServerEvent::PlaybackChanged { .. } => "playback_changed",
                ServerEvent::QueueUpdated { .. } => "queue_updated",
                ServerEvent::ChatMessageCreated { .. } => "chat_message_created",
                ServerEvent::VoiceSignal { .. } => "voice_signal",
                ServerEvent::RoomSettingsChanged { .. } => "room_settings_changed",
                ServerEvent::Reaction { .. } => "reaction",
                ServerEvent::SkipVotes { .. } => "skip_votes",
                _ => "other",
            }
        })
        .collect()
}

#[test]
fn first_member_becomes_host_and_capacity_is_enforced() {
    let mut r = room(2);
    let a = join(&mut r, "A", false);
    let _b = join(&mut r, "B", false);
    assert_eq!(r.host_id(), Some(a));
    let err = r.reserve(Uuid::new_v4(), "C".into(), false, 0).unwrap_err();
    assert!(matches!(err, AppError::RoomFull));
}

#[test]
fn reservations_are_invisible_until_connected() {
    let mut r = room(4);
    let a = join(&mut r, "A", false);
    let ghost = Uuid::new_v4();
    r.reserve(ghost, "Ghost".into(), false, 0).unwrap();
    assert_eq!(r.participants().len(), 1);
    assert!(matches!(r.chat(ghost, "hi", None, None, 0), Err(AppError::Unauthorized)));
    // Unused reservations expire and free the seat silently.
    let fx = r.sweep(RESERVE_TTL, GRACE, RESERVE_TTL);
    assert!(fx.is_empty());
    assert_eq!(r.occupancy(), 1);
    assert!(r.is_member(a));
}

#[test]
fn creator_reclaims_host_and_host_passes_on_leave() {
    let mut r = room(4);
    let guest = join(&mut r, "Guest", false);
    assert_eq!(r.host_id(), Some(guest));
    let creator = join(&mut r, "Creator", true);
    assert_eq!(r.host_id(), Some(creator), "creator takes host on arrival");
    let fx = r.leave(creator);
    assert_eq!(kinds(&fx), ["participant_left", "participant_updated"]);
    assert_eq!(r.host_id(), Some(guest));
}

#[test]
fn disconnect_keeps_member_for_grace_window() {
    let mut r = room(4);
    let a = join(&mut r, "A", false);
    let b = join(&mut r, "B", false);
    let fx = r.disconnect(b, 1_000);
    assert_eq!(kinds(&fx), ["participant_updated"]);
    assert!(!r.participant(b).unwrap().connected);

    // Reconnect within the grace window: same identity, no leave event.
    assert!(r.sweep(5_000, GRACE, RESERVE_TTL).is_empty());
    let fx = r.connect(b, 6_000).unwrap();
    assert_eq!(kinds(&fx), ["participant_updated"]);
    assert!(r.participant(b).unwrap().connected);

    // Disconnect past the grace window: removed.
    r.disconnect(b, 7_000);
    let fx = r.sweep(7_000 + GRACE, GRACE, RESERVE_TTL);
    assert_eq!(kinds(&fx), ["participant_left"]);
    assert!(!r.is_member(b));
    assert!(r.is_member(a));
}

#[test]
fn multiple_tabs_count_connections() {
    let mut r = room(4);
    let a = join(&mut r, "A", false);
    r.connect(a, 0).unwrap();
    assert!(r.disconnect(a, 1).is_empty(), "one tab still open");
    assert_eq!(kinds(&r.disconnect(a, 2)), ["participant_updated"]);
}

#[test]
fn host_only_playback_is_enforced() {
    let mut r = room(4);
    let host = join(&mut r, "Host", false);
    let guest = join(&mut r, "Guest", false);
    r.queue_add(guest, item(1, guest), 0).unwrap();
    assert_eq!(r.playback.status, PlayStatus::Playing, "first video starts immediately");

    let err = r.playback_control(guest, PlaybackAction::Pause, 3.0, 3_000).unwrap_err();
    assert!(matches!(err, AppError::Forbidden(_)));
    let fx = r.playback_control(host, PlaybackAction::Pause, 3.0, 3_000).unwrap();
    assert_eq!(kinds(&fx), ["playback_changed"]);
    assert_eq!(r.playback.status, PlayStatus::Paused);

    r.update_settings(host, None, Some(ControlMode::Everyone), None, None, None)
        .unwrap();
    r.playback_control(guest, PlaybackAction::Seek, 30.0, 4_000).unwrap();
    assert_eq!(r.playback.position, 30.0);
    assert!(matches!(
        r.update_settings(guest, Some("x".into()), None, None, None, None),
        Err(AppError::Forbidden(_))
    ));
}

#[test]
fn invalid_positions_are_rejected() {
    let mut r = room(4);
    let host = join(&mut r, "Host", false);
    assert!(matches!(
        r.playback_control(host, PlaybackAction::Play, 0.0, 0),
        Err(AppError::Conflict(_))
    ));
    r.queue_add(host, item(1, host), 0).unwrap();
    for bad in [-1.0, f64::NAN, f64::INFINITY] {
        assert!(r.playback_control(host, PlaybackAction::Seek, bad, 0).is_err());
    }
}

#[test]
fn queue_flow_and_permissions() {
    let mut r = room(4);
    let host = join(&mut r, "Host", false);
    let guest = join(&mut r, "Guest", false);
    r.queue_add(host, item(1, host), 0).unwrap(); // starts playing
    assert_eq!(kinds(&r.queue_add(guest, item(2, guest), 0).unwrap()), ["queue_updated"]);
    r.queue_add(host, item(3, host), 0).unwrap();
    assert_eq!(r.queue.len(), 2);

    // Guests may remove their own items only.
    assert!(matches!(r.queue_remove(guest, item(3, host).id, 0), Err(AppError::Forbidden(_))));
    r.queue_remove(guest, item(2, guest).id, 0).unwrap();
    assert!(matches!(r.queue_remove(guest, item(2, guest).id, 0), Err(AppError::Conflict(_))));

    // Skipping loads the next one and keeps playing.
    assert!(matches!(r.queue_skip(guest, 0), Err(AppError::Forbidden(_))));
    let fx = r.queue_skip(host, 1_000).unwrap();
    assert_eq!(kinds(&fx), ["queue_updated", "playback_changed"]);
    assert_eq!(r.playback.item.as_ref().unwrap().title, "Video 3");
    // Skipping with an empty queue ends playback.
    r.queue_skip(host, 2_000).unwrap();
    assert_eq!(r.playback.status, PlayStatus::Ended);
    // Adding after the end starts the new video right away.
    r.queue_add(guest, item(4, guest), 3_000).unwrap();
    assert_eq!(r.playback.status, PlayStatus::Playing);

    r.update_settings(host, None, None, Some(QueueMode::HostOnly), None, None).unwrap();
    assert!(matches!(r.queue_add(guest, item(5, guest), 0), Err(AppError::Forbidden(_))));
}

#[test]
fn queue_capacity() {
    let mut r = room(4);
    let host = join(&mut r, "Host", false);
    r.queue_add(host, item(1, host), 0).unwrap();
    for n in 2..=4 {
        r.queue_add(host, item(n, host), 0).unwrap();
    }
    assert!(matches!(r.queue_add(host, item(9, host), 0), Err(AppError::Conflict(_))));
}

#[test]
fn ended_reports_are_validated() {
    let mut r = room(4);
    let host = join(&mut r, "Host", false);
    let guest = join(&mut r, "Guest", false);
    r.queue_add(host, item(1, host), 0).unwrap();
    r.queue_add(host, item(2, host), 0).unwrap();
    let current = item(1, host).id;

    // A viewer cannot end a video early, nor fake a short duration.
    assert!(r.playback_ended(guest, current, 5_000).unwrap().is_empty());
    r.playback_duration(guest, current, 1.0, 0).unwrap();
    assert_eq!(r.playback.duration, None, "viewer reports are ignored");
    assert!(r.playback_ended(guest, current, 5_000).unwrap().is_empty());
    r.playback_duration(host, current, 60.0, 0).unwrap();
    // ...but can once the server agrees it is over.
    let fx = r.playback_ended(guest, current, 58_000).unwrap();
    assert_eq!(kinds(&fx), ["queue_updated", "playback_changed"]);
    // Duplicate/stale report for the old item is ignored.
    assert!(r.playback_ended(host, current, 59_000).unwrap().is_empty());
}

#[test]
fn chat_validation_and_history_ring() {
    let mut r = room(4);
    let a = join(&mut r, "A", false);
    assert!(r.chat(a, "   ", None, None, 0).is_err());
    assert!(r.chat(a, &"x".repeat(501), None, None, 0).is_err());
    let fx = r.chat(a, "hello", Some("n1".into()), None, 0).unwrap();
    assert_eq!(kinds(&fx), ["chat_message_created", "chat_message_created", "persist_chat"]);
    for n in 0..5 {
        r.chat(a, &format!("m{n}"), None, None, n).unwrap();
    }
    let history = r.chat_history();
    assert_eq!(history.len(), 3);
    assert_eq!(history.last().unwrap().body, "m4");
    assert!(history.iter().all(|m| m.nonce.is_none()));
}

#[test]
fn voice_limits_and_signaling() {
    let mut r = room(4);
    let a = join(&mut r, "A", false);
    let b = join(&mut r, "B", false);
    let c = join(&mut r, "C", false);
    let on = VoiceState {
        muted: false,
        camera: false,
        leaking: false,
    };
    let offer = serde_json::json!({"kind": "description", "description": {"type": "offer", "sdp": "v=0"}});

    assert!(r.voice_signal(a, b, offer.clone()).is_err(), "must join first");
    r.voice_join(a, on).unwrap();
    assert!(r.voice_signal(a, b, offer.clone()).is_err(), "target must be in call");
    r.voice_join(b, on).unwrap();
    assert!(matches!(r.voice_join(c, on), Err(AppError::Conflict(_))), "max_voice = 2");

    let fx = r.voice_signal(a, b, offer).unwrap();
    assert!(matches!(&fx[0], Effect::To(to, ServerEvent::VoiceSignal { from, .. }) if *to == b && *from == a));
    assert!(r.voice_signal(a, a, serde_json::json!({"kind": "candidate"})).is_err());
    assert!(r.voice_signal(a, b, serde_json::json!({"kind": "evil"})).is_err());
    let huge = serde_json::json!({"kind": "candidate", "x": "a".repeat(30_000)});
    assert!(r.voice_signal(a, b, huge).is_err());

    assert!(r.voice_update(a, on).unwrap().is_empty(), "no-op updates are not broadcast");
    r.voice_update(
        a,
        VoiceState {
            muted: true,
            camera: true,
            leaking: true,
        },
    )
    .unwrap();
    assert_eq!(
        r.participant(a).unwrap().voice,
        Some(VoiceState {
            muted: true,
            camera: true,
            leaking: true
        })
    );
    r.voice_leave(b).unwrap();
    r.voice_join(c, on).unwrap();
}

#[test]
fn host_transfer() {
    let mut r = room(4);
    let a = join(&mut r, "A", false);
    let b = join(&mut r, "B", false);
    assert!(r.host_transfer(b, a).is_err());
    r.host_transfer(a, b).unwrap();
    assert_eq!(r.host_id(), Some(b));
    assert_eq!(r.participants().iter().filter(|p| p.is_host).count(), 1);
}

#[test]
fn host_kicks_and_voice_seat_frees_on_disconnect() {
    let mut r = room(4);
    let host = join(&mut r, "Host", false);
    let guest = join(&mut r, "Guest", false);
    let other = join(&mut r, "Other", false);
    assert!(matches!(r.kick(guest, other), Err(AppError::Forbidden(_))));
    assert!(r.kick(host, host).is_err());
    let fx = r.kick(host, guest).unwrap();
    assert_eq!(kinds(&fx), ["participant_left"]);
    assert!(!r.is_member(guest));
    assert!(matches!(r.kick(host, guest), Err(AppError::Conflict(_))));

    r.voice_join(
        other,
        VoiceState {
            muted: false,
            camera: false,
            leaking: false,
        },
    )
    .unwrap();
    r.disconnect(other, 10);
    assert_eq!(r.participant(other).unwrap().voice, None, "a dropped connection leaves the call");
}

#[test]
fn reactions_are_limited_to_the_set() {
    let mut r = room(4);
    let a = join(&mut r, "A", true);
    assert_eq!(kinds(&r.react(a, "🔥").unwrap()), ["reaction"]);
    assert!(r.react(a, "<script>").is_err());
    assert!(matches!(r.react(Uuid::new_v4(), "🔥"), Err(AppError::Unauthorized)));
}

#[test]
fn majority_vote_skips_the_video() {
    let mut r = room(8);
    let host = join(&mut r, "Host", true);
    let b = join(&mut r, "B", false);
    let c = join(&mut r, "C", false);
    let _d = join(&mut r, "D", false);
    r.queue_add(host, item(1, host), 0).unwrap();
    r.queue_add(host, item(2, host), 0).unwrap();
    let current = item(1, host).id;
    assert_eq!(r.skip_votes_needed(), 3, "majority of four");

    assert_eq!(kinds(&r.skip_vote(b, current, true, 1).unwrap()), ["skip_votes"]);
    assert!(r.skip_vote(b, current, true, 1).unwrap().is_empty(), "voting twice changes nothing");
    r.skip_vote(c, current, true, 2).unwrap();
    // A vote can be taken back.
    r.skip_vote(c, current, false, 3).unwrap();
    r.skip_vote(c, current, true, 4).unwrap();
    let fx = r.skip_vote(host, current, true, 5).unwrap();
    assert_eq!(kinds(&fx), ["skip_votes", "queue_updated", "playback_changed"]);
    assert_eq!(r.playback.item.as_ref().unwrap().id, item(2, host).id);
    // Votes for the old video no longer count.
    assert!(r.skip_vote(b, current, true, 6).unwrap().is_empty());
}

#[test]
fn people_who_left_stop_counting_toward_skips() {
    let mut r = room(8);
    let host = join(&mut r, "Host", true);
    let b = join(&mut r, "B", false);
    let c = join(&mut r, "C", false);
    r.queue_add(host, item(1, host), 0).unwrap();
    let current = item(1, host).id;
    r.skip_vote(b, current, true, 1).unwrap();
    r.leave(b);
    // Two people now: two votes needed, so C alone does not skip.
    let fx = r.skip_vote(c, current, true, 2).unwrap();
    assert_eq!(kinds(&fx), ["skip_votes"]);
}

#[test]
fn replies_quote_the_original() {
    let mut r = room(4);
    let a = join(&mut r, "Nita", true);
    let b = join(&mut r, "Riky", false);
    r.chat(a, &"x".repeat(200), None, None, 0).unwrap();
    let original = r.chat_history()[0].id;
    let fx = r.chat(b, "same", None, Some(original), 1).unwrap();
    let Effect::BroadcastExcept(_, ServerEvent::ChatMessageCreated { message }) = &fx[0] else {
        panic!("expected a chat message");
    };
    let quote = message.reply_to.as_ref().unwrap();
    assert_eq!(quote.display_name, "Nita");
    assert_eq!(quote.body.chars().count(), 141, "excerpt plus ellipsis");
    // An unknown id just drops the quote.
    let fx = r.chat(b, "hm", None, Some(Uuid::new_v4()), 2).unwrap();
    let Effect::BroadcastExcept(_, ServerEvent::ChatMessageCreated { message }) = &fx[0] else {
        panic!("expected a chat message");
    };
    assert!(message.reply_to.is_none());
}

#[test]
fn host_controls_move_on_when_the_host_is_away_and_come_back() {
    let mut r = room(4);
    let host = join(&mut r, "Host", true);
    let b = join(&mut r, "B", false);
    r.disconnect(host, 1_000);
    assert!(r.sweep(5_000, 60_000, RESERVE_TTL).is_empty(), "too early");
    r.sweep(11_000, 60_000, RESERVE_TTL);
    assert_eq!(r.host_id(), Some(b));
    // The original host returns and gets host controls back.
    r.connect(host, 12_000).unwrap();
    assert_eq!(r.host_id(), Some(host));
}

#[test]
fn deliberate_hand_over_is_not_undone() {
    let mut r = room(4);
    let host = join(&mut r, "Host", true);
    let b = join(&mut r, "B", false);
    let c = join(&mut r, "C", false);
    r.disconnect(host, 0);
    r.sweep(11_000, 60_000, RESERVE_TTL);
    let temp = r.host_id().unwrap();
    assert_ne!(temp, host);
    r.host_transfer(temp, if temp == b { c } else { b }).unwrap();
    r.connect(host, 12_000).unwrap();
    assert_ne!(r.host_id(), Some(host));
}

#[test]
fn new_host_is_someone_still_connected() {
    let mut r = room(4);
    let host = join(&mut r, "Host", true);
    let away = join(&mut r, "Away", false);
    let here = join(&mut r, "Here", false);
    r.disconnect(away, 0);
    r.leave(host);
    assert_eq!(r.host_id(), Some(here));
}

#[test]
fn state_survives_a_save_and_restore() {
    let mut r = room(4);
    let host = join(&mut r, "Host", true);
    r.queue_add(host, item(1, host), 0).unwrap();
    r.queue_add(host, item(2, host), 0).unwrap();
    r.playback_control(host, PlaybackAction::Seek, 30.0, 1_000).unwrap();
    let json = serde_json::to_string(&r.save(1_000)).unwrap();

    // Back quickly: still playing, as if no time was lost.
    let mut quick = room(4);
    quick.restore(serde_json::from_str(&json).unwrap(), 11_000);
    assert_eq!(quick.playback.status, PlayStatus::Playing);
    assert_eq!(quick.playback.position_at(11_000), 40.0);
    assert_eq!(quick.queue.len(), 1);

    // Back much later: paused where everyone stopped.
    let mut late = room(4);
    late.restore(serde_json::from_str(&json).unwrap(), 1_000 + 3_600_000);
    assert_eq!(late.playback.status, PlayStatus::Paused);
    assert_eq!(late.playback.position, 30.0);
}

#[test]
fn playlists_fill_the_queue_up_to_capacity() {
    let mut r = room(4); // queue capacity 3
    let host = join(&mut r, "Host", true);
    let items = (1..=10).map(|n| item(n, host)).collect();
    let (fx, added) = r.queue_add_many(host, items, 0).unwrap();
    assert_eq!(added, 4, "one plays now, three wait");
    assert_eq!(kinds(&fx), ["playback_changed", "queue_updated"]);
    assert_eq!(r.queue.len(), 3);
}

#[test]
fn permanent_is_a_host_setting() {
    let mut r = room(4);
    let host = join(&mut r, "Host", true);
    let guest = join(&mut r, "Guest", false);
    assert!(r.update_settings(guest, None, None, None, Some(true), None).is_err());
    r.update_settings(host, None, None, None, Some(true), None).unwrap();
    assert!(r.info().settings.permanent);
}

#[test]
fn countdown_pauses_then_plays_from_the_same_spot() {
    let mut r = room(4);
    let host = join(&mut r, "Host", true);
    let guest = join(&mut r, "Guest", false);
    assert!(r.start_countdown(host, 0).is_err(), "nothing to play");
    r.queue_add(host, item(1, host), 0).unwrap();
    assert!(r.start_countdown(guest, 1_000).is_err(), "host-only room");

    let (fx, version) = r.start_countdown(host, 10_000).unwrap();
    assert_eq!(kinds(&fx), ["playback_changed", "other"]);
    assert_eq!(r.playback.status, PlayStatus::Paused);
    assert_eq!(r.playback.position, 10.0);
    let fx = r.finish_countdown(version, 13_000);
    assert_eq!(kinds(&fx), ["playback_changed"]);
    assert_eq!(r.playback.status, PlayStatus::Playing);
    assert_eq!(r.playback.position_at(14_000), 11.0);
}

#[test]
fn a_change_during_the_countdown_cancels_it() {
    let mut r = room(4);
    let host = join(&mut r, "Host", true);
    r.queue_add(host, item(1, host), 0).unwrap();
    let (_, version) = r.start_countdown(host, 5_000).unwrap();
    r.playback_control(host, PlaybackAction::Seek, 60.0, 6_000).unwrap();
    assert!(r.finish_countdown(version, 8_000).is_empty());
    assert_eq!(r.playback.status, PlayStatus::Paused);
    assert_eq!(r.playback.position, 60.0);
}

fn upload_item(n: u8, by: Uuid) -> (Uuid, QueueItem) {
    let id = Uuid::new_v4();
    let mut i = item(n, by);
    i.video_id = id.to_string();
    i.media_url = Some(format!("/api/media/{id}.mp4"));
    (id, i)
}

#[test]
fn the_host_moves_subtitles_for_everyone() {
    let mut r = room(4);
    let host = join(&mut r, "Host", true);
    let guest = join(&mut r, "Guest", false);
    let (_, mut film) = upload_item(1, host);
    film.subtitle_url = Some("/api/media/film.vtt".into());
    let on = film.id;
    r.queue_add(host, film, 0).unwrap();
    let (version, updated) = (r.playback.version, r.playback.updated_at);

    assert!(r.subtitle_shift(guest, on, 1.0, 1_000).is_err());
    assert!(r.subtitle_shift(host, on, f64::NAN, 1_000).is_err());
    assert!(r.subtitle_shift(host, on, 601.0, 1_000).is_err());
    assert!(
        r.subtitle_shift(host, Uuid::new_v4(), 1.0, 1_000).unwrap().is_empty(),
        "another film"
    );
    assert_eq!(kinds(&r.subtitle_shift(host, on, -1.25, 1_000).unwrap()), ["playback_changed"]);
    assert_eq!(r.playback.subtitle_shift, -1.25);
    // The film itself goes on as before.
    assert_eq!((r.playback.version, r.playback.updated_at), (version, updated));

    // The next one starts with its own timing.
    r.queue_add(host, item(2, host), 2_000).unwrap();
    r.queue_skip(host, 3_000).unwrap();
    assert_eq!(r.playback.subtitle_shift, 0.0);
}

#[test]
fn room_waits_for_an_upload_and_goes_on_by_itself() {
    let mut r = room(4);
    let a = join(&mut r, "A", false);
    let (_, film) = upload_item(1, a);
    r.queue_add(a, film, 0).unwrap();

    // 100 s are here: nothing happens until second 92.
    assert!(r.follow_upload(Some(100.0), 60_000).is_empty());
    assert_eq!(kinds(&r.follow_upload(Some(100.0), 93_000)), ["playback_changed"]);
    assert!(r.playback.waiting);
    assert_eq!(r.playback.status, PlayStatus::Paused);
    assert_eq!(r.playback.position, 92.0);

    // A little more is not enough to go on; plenty is.
    assert!(r.follow_upload(Some(110.0), 95_000).is_empty());
    assert_eq!(kinds(&r.follow_upload(Some(125.0), 99_000)), ["playback_changed"]);
    assert_eq!(r.playback.status, PlayStatus::Playing);
    assert_eq!(r.playback.position, 92.0);
    assert!(!r.playback.waiting);

    // Seeking past what is here comes back to the edge.
    r.playback_control(a, PlaybackAction::Seek, 5_000.0, 100_000).unwrap();
    r.follow_upload(Some(130.0), 100_500);
    assert_eq!((r.playback.position, r.playback.waiting), (122.0, true));

    // Someone who pauses while waiting stays paused, also when it is complete.
    r.playback_control(a, PlaybackAction::Pause, 122.0, 101_000).unwrap();
    assert!(r.follow_upload(None, 102_000).is_empty());
    assert_eq!(r.playback.status, PlayStatus::Paused);

    // A complete file is never held.
    r.playback_control(a, PlaybackAction::Play, 5_000.0, 103_000).unwrap();
    assert!(r.follow_upload(None, 104_000).is_empty());
}

#[test]
fn a_cancelled_upload_leaves_the_room() {
    let mut r = room(4);
    let a = join(&mut r, "A", false);
    let (first, film) = upload_item(1, a);
    let (second, other) = upload_item(2, a);
    r.queue_add(a, film, 0).unwrap();
    r.queue_add(a, other, 0).unwrap();
    r.queue_add(a, item(3, a), 0).unwrap();
    assert!(r.drop_upload(Uuid::new_v4(), 1).is_empty());
    assert_eq!(kinds(&r.drop_upload(second, 1)), ["queue_updated"]);
    // The one on screen makes room for the next video.
    assert_eq!(kinds(&r.drop_upload(first, 2)), ["queue_updated", "playback_changed"]);
    assert_eq!(r.playback.item.as_ref().unwrap().title, "Video 3");
    let (last, film) = upload_item(4, a);
    r.play_now(Some(a), film, 3);
    r.drop_upload(last, 4);
    assert_eq!(r.playback.status, PlayStatus::Idle);
    assert!(r.playback.item.is_none());
}

#[test]
fn viewers_ask_the_host_to_pause_or_play() {
    let mut r = room(4);
    let host = join(&mut r, "Host", true);
    let guest = join(&mut r, "Guest", false);
    r.update_settings(host, None, Some(ControlMode::HostOnly), None, None, None)
        .unwrap();
    // Nothing on screen: nothing to ask for.
    assert!(r.playback_ask(guest, AskAction::Pause).unwrap().is_empty());
    r.queue_add(host, item(1, host), 0).unwrap();
    let fx = r.playback_ask(guest, AskAction::Pause).unwrap();
    assert!(matches!(fx[..], [Effect::To(to, ServerEvent::PlaybackAsked { participant_id, .. })] if to == host && participant_id == guest));
    // It is playing already, the host needs no permission, strangers get nothing.
    assert!(r.playback_ask(guest, AskAction::Play).unwrap().is_empty());
    assert!(r.playback_ask(host, AskAction::Pause).unwrap().is_empty());
    assert!(r.playback_ask(Uuid::new_v4(), AskAction::Pause).is_err());
    r.playback_control(host, PlaybackAction::Pause, 5.0, 5_000).unwrap();
    assert_eq!(r.playback_ask(guest, AskAction::Play).unwrap().len(), 1);

    // Being given control: until it is taken back.
    assert_eq!(r.playback_ask(guest, AskAction::Control).unwrap().len(), 1);
    assert!(r.grant_control(guest, guest, true).is_err());
    assert!(r.playback_control(guest, PlaybackAction::Play, 5.0, 6_000).is_err());
    assert_eq!(kinds(&r.grant_control(host, guest, true).unwrap()), ["participant_updated"]);
    r.playback_control(guest, PlaybackAction::Play, 5.0, 6_000).unwrap();
    assert!(r.playback_ask(guest, AskAction::Control).unwrap().is_empty());
    r.grant_control(host, guest, false).unwrap();
    assert!(r.playback_control(guest, PlaybackAction::Pause, 5.0, 7_000).is_err());
}

#[test]
fn a_jam_session_plays_in_the_order_added_and_stops_after_the_last_song() {
    let mut r = room(8);
    let host = join(&mut r, "Ana", true);
    let guest = join(&mut r, "Budi", false);
    assert!(
        r.set_mode(guest, Some(RoomMode::Music), None, None, None, 0).is_err(),
        "only the host"
    );
    r.set_mode(host, Some(RoomMode::Music), None, None, None, 0).unwrap();

    for (n, by) in [(1, host), (2, host), (3, host), (4, guest)] {
        r.queue_add(by, item(n, by), 0).unwrap();
    }
    let next = |r: &RoomState| r.queue.items().iter().map(|i| i.title.clone()).collect::<Vec<_>>();
    assert_eq!(next(&r), ["Video 2", "Video 3", "Video 4"], "a new song goes last, whoever adds it");

    // After the last song it is quiet, also after a restart, until someone adds one.
    for n in 1..=4 {
        r.queue_skip(host, n * 60_000).unwrap();
    }
    assert_eq!(r.playback.status, PlayStatus::Ended);
    let saved = r.save(250_000);
    r.restore(saved, 250_000);
    r.queue_skip(host, 260_000).unwrap();
    assert_eq!(r.playback.status, PlayStatus::Ended);
    r.queue_add(guest, item(5, guest), 300_000).unwrap();
    let on = r.playback.item.as_ref().unwrap();
    assert_eq!((on.title.as_str(), r.playback.status), ("Video 5", PlayStatus::Playing));
}

#[test]
fn a_single_song_does_not_loop_and_its_length_is_shared() {
    let mut r = room(8);
    let host = join(&mut r, "Ana", true);
    r.set_mode(host, Some(RoomMode::Music), None, None, None, 0).unwrap();
    r.queue_add(host, item(1, host), 0).unwrap();
    let id = r.playback.item.as_ref().unwrap().id;
    assert_eq!(r.playback_duration(host, id, 200.0, 1).unwrap().len(), 1);
    assert!(r.playback_duration(host, id, 201.0, 2).unwrap().is_empty());
    r.playback_ended(host, id, 3).unwrap();
    assert_eq!(r.playback.status, PlayStatus::Ended);
}

#[test]
fn a_guests_speaker_reports_the_length_until_the_host_knows() {
    let mut r = room(8);
    let host = join(&mut r, "Ana", true);
    let guest = join(&mut r, "Budi", false);
    r.queue_add(host, item(1, host), 0).unwrap();
    let id = r.playback.item.as_ref().unwrap().id;
    assert!(r.playback_duration(guest, id, 200.0, 1).unwrap().is_empty(), "not while watching");
    assert_eq!(r.playback.duration, None);
    r.set_mode(host, Some(RoomMode::Music), None, None, None, 0).unwrap();
    r.playback_duration(guest, id, 5.0, 1).unwrap();
    assert_eq!(r.playback.duration, None, "too short to be true");
    r.playback_duration(guest, id, 200.0, 1).unwrap();
    r.playback_duration(guest, id, 40.0, 1).unwrap();
    assert_eq!(r.playback.duration, Some(200.0));
    r.playback_duration(host, id, 210.0, 1).unwrap();
    assert_eq!(r.playback.duration, Some(210.0));
    assert!(r.is_on(id) && !r.is_on(Uuid::new_v4()));
}

#[test]
fn the_host_picks_whose_speakers_play() {
    let mut r = room(8);
    let host = join(&mut r, "Ana", true);
    assert_eq!(r.settings.sound, SoundMode::Host);
    r.set_mode(host, None, Some(SoundMode::Everyone), None, None, 0).unwrap();
    assert_eq!((r.settings.sound, r.settings.mode), (SoundMode::Everyone, RoomMode::Watch));
    assert!(r.set_mode(host, None, Some(SoundMode::Everyone), None, None, 0).unwrap().is_empty());
}

#[test]
fn the_host_decides_who_reorders() {
    let mut r = room(8);
    let host = join(&mut r, "Host", true);
    let guest = join(&mut r, "Guest", false);
    for n in 0..4 {
        r.enqueue(Some(host), item(n, host), 0);
    }
    let last = r.queue.items().last().unwrap().id;
    assert!(r.queue_move(guest, last, 0).is_err());
    assert!(r.set_mode(guest, None, None, Some(ControlMode::Everyone), None, 0).is_err());
    r.set_mode(host, None, None, Some(ControlMode::Everyone), None, 0).unwrap();
    r.queue_move(guest, last, 0).unwrap();
    assert_eq!(r.queue.items()[0].id, last);
    // Playing and skipping is still the host's.
    assert!(r.queue_skip(guest, 0).is_err());
}

#[test]
fn a_room_can_be_for_one_thing_only() {
    let mut r = room(8);
    let host = join(&mut r, "Host", true);
    r.set_mode(host, None, None, None, Some(RoomModes::Music), 0).unwrap();
    assert_eq!(r.settings.mode, RoomMode::Music, "switches by itself");
    assert!(r.set_mode(host, Some(RoomMode::Watch), None, None, None, 0).is_err());
    assert_eq!(r.settings.mode, RoomMode::Music);
    r.set_mode(host, Some(RoomMode::Watch), None, None, Some(RoomModes::Both), 0)
        .unwrap();
    assert_eq!(r.settings.mode, RoomMode::Watch);
}

#[test]
fn counts_the_songs_people_choose() {
    let mut r = room(8);
    let host = join(&mut r, "Ana", true);
    let counted = |fx: Vec<Effect>| {
        let songs = fx.into_iter().filter_map(|e| match e {
            Effect::CountSong(song) => Some(song.title),
            _ => None,
        });
        songs.collect::<Vec<_>>()
    };
    r.queue_add(host, item(9, host), 0).unwrap();
    assert!(counted(r.queue_skip(host, 60_000).unwrap()).is_empty(), "films are not songs");

    r.set_mode(host, Some(RoomMode::Music), None, None, None, 60_000).unwrap();
    r.queue_add(host, item(1, host), 100_000).unwrap();
    r.queue_add(host, item(2, host), 100_000).unwrap();
    assert_eq!(counted(r.queue_skip(host, 160_000).unwrap()), ["Video 1"]);
    assert!(
        counted(r.queue_skip(host, 165_000).unwrap()).is_empty(),
        "skipped at once: not heard"
    );

    // Counted once, although it first ends and is then replaced.
    r.play_now(Some(host), item(1, host), 300_000);
    let id = r.playback.item.as_ref().unwrap().id;
    assert_eq!(counted(r.playback_ended(host, id, 400_000).unwrap()), ["Video 1"]);
    assert!(counted(r.play_now(Some(host), item(3, host), 500_000)).is_empty());

    // Skipping through songs quickly doesn't count each of them.
    assert_eq!(counted(r.play_now(Some(host), item(4, host), 520_000)), ["Video 3"]);
    assert!(counted(r.play_now(Some(host), item(5, host), 535_000)).is_empty());
}

#[test]
fn a_removed_song_can_be_put_back_in_its_place() {
    let mut r = room(8);
    let host = join(&mut r, "Ana", true);
    let guest = join(&mut r, "Budi", false);
    for n in 1..=4 {
        r.queue_add(host, item(n, host), 0).unwrap();
    }
    let titles = |r: &RoomState| r.queue.items().iter().map(|i| i.title.clone()).collect::<Vec<_>>();
    let id = |n| item(n, host).id;
    // Two neighbours, put back in the order they went.
    r.queue_remove(host, id(2), 1_000).unwrap();
    r.queue_remove(host, id(3), 1_000).unwrap();
    assert!(
        matches!(r.queue_restore(guest, id(2), 2_000), Err(AppError::Conflict(_))),
        "only who removed it"
    );
    r.queue_restore(host, id(2), 2_000).unwrap();
    r.queue_restore(host, id(3), 2_000).unwrap();
    assert_eq!(titles(&r), ["Video 2", "Video 3", "Video 4"]);
    assert!(r.queue_restore(host, id(3), 2_000).is_err(), "once is enough");

    // The last one goes back to the end, also when the queue moved on.
    r.queue_remove(host, id(4), 3_000).unwrap();
    r.queue_skip(host, 4_000).unwrap();
    r.queue_restore(host, id(4), 5_000).unwrap();
    assert_eq!(titles(&r).last().unwrap(), "Video 4");

    r.queue_remove(host, id(4), 6_000).unwrap();
    assert!(r.queue_restore(host, id(4), 70_000).is_err(), "too late");

    // Nothing left to play in the meantime: it starts right away.
    r.queue_add(host, item(6, host), 80_000).unwrap();
    while r.queue.len() > 1 {
        r.queue_skip(host, 80_000).unwrap();
    }
    let last = r.queue.items()[0].id;
    r.queue_remove(host, last, 81_000).unwrap();
    r.queue_skip(host, 82_000).unwrap();
    assert_eq!(r.playback.status, PlayStatus::Ended);
    r.queue_restore(host, last, 83_000).unwrap();
    assert_eq!(r.playback.item.as_ref().unwrap().id, last);
    assert_eq!(r.playback.status, PlayStatus::Playing);
}

#[test]
fn only_the_host_sets_how_far_the_film_gives_way() {
    let mut r = room(4);
    let host = join(&mut r, "H", false);
    let guest = join(&mut r, "G", false);
    assert_eq!(r.settings.duck, DuckLevel::Off);
    assert!(r.set_duck(guest, DuckLevel::Light).is_err());
    assert_eq!(kinds(&r.set_duck(host, DuckLevel::Light).unwrap()), ["room_settings_changed"]);
    assert!(r.set_duck(host, DuckLevel::Light).unwrap().is_empty());
    assert_eq!(r.settings.duck, DuckLevel::Light);
}

#[test]
fn only_the_host_sets_the_film_volume() {
    let mut r = room(4);
    let host = join(&mut r, "H", false);
    let guest = join(&mut r, "G", false);
    let quiet = FilmVolume::try_from(40).unwrap();
    assert_eq!(u8::from(r.settings.film_volume), 100);
    assert!(r.set_film_volume(guest, quiet).is_err());
    assert_eq!(kinds(&r.set_film_volume(host, quiet).unwrap()), ["room_settings_changed"]);
    assert!(r.set_film_volume(host, quiet).unwrap().is_empty());
    assert_eq!(r.settings.film_volume, quiet);
}

#[test]
fn film_volume_is_a_percentage() {
    let read = |json: &str| serde_json::from_str::<RoomSettings>(json);
    assert_eq!(u8::from(read("{}").unwrap().film_volume), 100);
    assert_eq!(u8::from(read(r#"{"film_volume":0}"#).unwrap().film_volume), 0);
    for wrong in ["101", "-1", "50.5", "\"50\""] {
        assert!(read(&format!(r#"{{"film_volume":{wrong}}}"#)).is_err(), "{wrong}");
    }
}
