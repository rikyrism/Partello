import type { Directory } from './directory'
import type { Room } from './room'

export interface Env {
  ASSETS: Fetcher
  MEDIA: R2Bucket
  AI: Ai
  ROOMS: DurableObjectNamespace<Room>
  DIRECTORY: DurableObjectNamespace<Directory>
  UPLOAD_MAX_MB: string
  UPLOAD_TOTAL_MAX_GB: string
  UPLOAD_TTL_HOURS: string
  ROOM_RETENTION_HOURS: string
  TRENDING_REGION: string
  YOUTUBE_API_KEY?: string
  STUN_URLS?: string
  TURN_URLS?: string
  TURN_USERNAME?: string
  TURN_CREDENTIAL?: string
  CLOUDFLARE_TURN_KEY_ID?: string
  CLOUDFLARE_TURN_API_TOKEN?: string
}

export const directory = (env: Env) => env.DIRECTORY.get(env.DIRECTORY.idFromName('main'))
export const roomOf = (env: Env, slug: string) => env.ROOMS.get(env.ROOMS.idFromName(slug))
