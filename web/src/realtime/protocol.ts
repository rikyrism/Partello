// Wire types for the Partello WebSocket protocol.
// Mirrors server/src/realtime/protocol.rs; documented in docs/WEBSOCKET.md.

export type ControlMode = 'host_only' | 'everyone'
export type QueueMode = 'host_only' | 'everyone'

/** `music`: a jam session with a record player and lyrics. */
export type RoomMode = 'watch' | 'music'
export type RoomModes = 'both' | RoomMode
/** Whose devices play the songs in music mode. */
export type SoundMode = 'host' | 'everyone'

export type DuckLevel = 'off' | 'light' | 'strong'

export interface RoomSettings {
  control_mode: ControlMode
  queue_mode: QueueMode
  /** Who may change the order of the queue. */
  order_mode?: ControlMode
  /** Never deleted for inactivity, so the link keeps working. */
  permanent: boolean
  mode?: RoomMode
  /** Which modes the host may switch between. */
  modes?: RoomModes
  sound?: SoundMode
  /** How much the film gives way to voices in the call, on every device. */
  duck?: DuckLevel
  /** The film's volume on every device, 0 to 100. */
  film_volume?: number
}

export interface RoomInfo {
  slug: string
  name: string
  settings: RoomSettings
  max_participants: number
  created_at: number
  has_password: boolean
}

export interface VoiceState {
  muted: boolean
  camera: boolean
  /** The film can be heard in this person's microphone. */
  leaking?: boolean
}

export interface Participant {
  id: string
  display_name: string
  is_host: boolean
  /** The host let this person control playback. */
  can_control?: boolean
  connected: boolean
  joined_at: number
  voice: VoiceState | null
}

export interface QueueItem {
  id: string
  video_id: string
  title: string
  author: string | null
  thumbnail_url: string
  start: number | null
  added_by: string
  added_by_name: string
  /** Address of an uploaded file; absent for YouTube videos (`video_id`). */
  media_url?: string
  /** WebVTT subtitles of an uploaded file. */
  subtitle_url?: string
  /** Every subtitle file of an uploaded file, one per language. */
  subtitle_tracks?: SubtitleTrack[]
}

export interface SubtitleTrack {
  url: string
  /** `id`, `en`, `zh`, … when the server could tell. */
  lang?: string
}

export type PlayStatus = 'idle' | 'playing' | 'paused' | 'ended'

export interface Playback {
  item: QueueItem | null
  status: PlayStatus
  /** Seconds into the video at `updated_at`. */
  position: number
  /** Server clock, Unix ms. */
  updated_at: number
  version: number
  duration: number | null
  /** Paused by the server until more of an unfinished upload has arrived. */
  waiting?: boolean
  /** Seconds the subtitles show later (negative: earlier); absent when 0. */
  subtitle_shift?: number
  /** Worked out here, not sent: the room's one speaker is stuck, everyone waits with it. */
  holds?: boolean
}

export interface ReplyRef {
  id: string
  participant_id: string
  display_name: string
  /** Excerpt of the quoted message. */
  body: string
}

export interface ChatMessage {
  id: string
  participant_id: string
  display_name: string
  body: string
  created_at: number
  reply_to?: ReplyRef
  nonce?: string
}

/** Emoji that can float over the video (the server accepts only these). */
export const REACTIONS = ['😂', '🔥', '😱', '❤️', '👏', '😭', '🤯', '👀'] as const
export type Reaction = (typeof REACTIONS)[number]

export type CallMode = 'mesh' | 'sfu'

export interface IceServer {
  urls: string[]
  username?: string
  credential?: string
}

export interface Limits {
  chat_max_chars: number
  max_voice_participants: number
  max_queue_len: number
  search_enabled: boolean
  /** `queue_add_playlist` works on this server. */
  playlist_import: boolean
  /** `sfu`: calls go through LiveKit (credentials arrive as `call_token`). */
  call_mode: CallMode
  /** People can upload their own video files. */
  uploads: boolean
  /** Uploads may bring sound and subtitles as separate files (combined on the server). */
  merge: boolean
  /** Subtitle files can be added even where other merging is off. */
  subtitles?: boolean
  /** Hours an unused upload is kept (48 when absent). */
  upload_hours?: number
  /** Hours an empty room is kept, unless it is permanent (30 days when absent). */
  room_hours?: number
}

export type SignalData =
  | { kind: 'description'; description: RTCSessionDescriptionInit }
  | { kind: 'candidate'; candidate: RTCIceCandidateInit | null }

/** A song played in music mode in any room, and how often someone chose it. */
export interface Song {
  video_id: string
  title: string
  author: string | null
  thumbnail_url: string
  plays: number
  last_at: number
}

export type ServerEvent =
  | {
      type: 'room_state_sync'
      self_id: string
      room: RoomInfo
      participants: Participant[]
      playback: Playback
      queue: QueueItem[]
      chat: ChatMessage[]
      ice_servers: IceServer[]
      limits: Limits
      skip_votes: string[]
      server_time: number
    }
  | { type: 'participant_joined'; participant: Participant }
  | { type: 'participant_left'; participant_id: string; display_name: string; reason: 'left' | 'disconnected' | 'kicked' }
  | { type: 'participant_updated'; participant: Participant }
  | { type: 'playback_changed'; playback: Playback; actor_id: string | null; server_time: number; nonce?: string }
  | { type: 'queue_updated'; queue: QueueItem[]; actor_id: string | null; nonce?: string }
  | { type: 'chat_message_created'; message: ChatMessage }
  | { type: 'voice_signal'; from: string; data: SignalData }
  | { type: 'room_settings_changed'; room: RoomInfo }
  | { type: 'playback_asked'; participant_id: string; action: AskAction }
  | { type: 'reaction'; participant_id: string; emoji: string }
  | { type: 'skip_votes'; item_id: string; voters: string[]; skipped: boolean }
  | { type: 'upload_progress'; uploads: UploadView[] }
  | { type: 'call_token'; url: string; token: string }
  | { type: 'countdown'; start_at: number; version: number; actor_id: string }
  | { type: 'pong'; t: number; server_time: number }
  | { type: 'error'; code: string; message: string; nonce?: string }

/** How far a queued video that is still being uploaded is. */
export interface UploadView {
  video_id: string
  /** 0-99. */
  percent: number
  /** Seconds that can be watched so far. */
  playable: number
  /** Nothing has arrived for a while. */
  stalled: boolean
}

/** What a viewer can ask the host for. */
export type AskAction = 'play' | 'pause' | 'control'

export type PlaybackAction = 'play' | 'pause' | 'seek'

export type ClientEvent =
  | { type: 'auth'; token: string }
  | { type: 'ping'; t: number }
  | { type: 'chat_send'; body: string; nonce?: string; reply_to?: string }
  | { type: 'playback_control'; action: PlaybackAction; position: number; item_id?: string }
  | { type: 'playback_duration'; item_id: string; duration: number }
  | { type: 'playback_ended'; item_id: string }
  | { type: 'queue_add'; url: string; nonce?: string }
  | { type: 'queue_add_playlist'; url: string; nonce?: string }
  | { type: 'queue_add_upload'; upload_id: string; nonce?: string }
  | { type: 'queue_remove'; item_id: string }
  | { type: 'queue_restore'; item_id: string }
  | { type: 'queue_play'; item_id: string }
  | { type: 'queue_move'; item_id: string; to_index: number }
  | { type: 'queue_skip' }
  | { type: 'voice_join'; muted: boolean; camera: boolean; leaking: boolean }
  | { type: 'voice_leave' }
  | { type: 'voice_update'; muted: boolean; camera: boolean; leaking: boolean }
  | { type: 'voice_signal'; to: string; data: SignalData }
  | { type: 'host_transfer'; to: string }
  | { type: 'kick'; participant_id: string }
  | { type: 'playback_ask'; action: AskAction }
  | { type: 'grant_control'; participant_id: string; allowed: boolean }
  | { type: 'react'; emoji: string }
  | { type: 'skip_vote'; item_id: string; vote: boolean }
  | { type: 'subtitle_shift'; item_id: string; seconds: number }
  | { type: 'start_countdown' }
  | { type: 'leave' }

/** Application close codes sent by the server. */
export const CloseCode = {
  Left: 4000,
  Kicked: 4003,
  TooSlow: 4008,
  BadRequest: 4400,
  Unauthorized: 4401,
  NotFound: 4404,
  RoomFull: 4409,
  TooManyConnections: 4429,
} as const
