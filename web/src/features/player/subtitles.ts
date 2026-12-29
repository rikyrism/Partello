// Where and when the subtitles of an uploaded film show. The browser draws
// them; this moves its cues.

/** Free lines below the text: at the very edge it is hard to read. */
const LINES_BELOW = 2

/** What the file says, so that shifts never add up; `rows` when we choose the place. */
const files = new WeakMap<TextTrackCue, { start: number; end: number; rows: number | null }>()

/** Height of one row of text, as `video::cue` in index.css sets it. */
function rowHeight(): number {
  const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16
  return Math.min(1.75 * rem, Math.max(rem, 0.024 * window.innerWidth)) * 1.35
}

/** Shows a track's cues `shift` seconds later (negative: earlier); `row` is a row's share of the picture. */
export function placeCues(track: TextTrack, shift: number, row: number): void {
  // A copy: the browser sorts the list again while times change.
  for (const cue of Array.from(track.cues ?? []) as VTTCue[]) {
    let file = files.get(cue)
    if (!file) {
      // Files that say where a line goes keep it.
      file = { start: cue.startTime, end: cue.endTime, rows: cue.line === 'auto' ? cue.text.split('\n').length : null }
      files.set(cue, file)
    }
    if (file.rows != null) {
      // A place in percent stays put; one in lines jumps when the player's own buttons show.
      const line = Math.max(0, Math.round(1000 * (1 - (file.rows + LINES_BELOW) * row)) / 10)
      if (cue.snapToLines) cue.snapToLines = false
      if (cue.line !== line) cue.line = line
    }
    const start = Math.max(0, file.start + shift)
    const end = Math.max(start, file.end + shift)
    if (cue.startTime !== start) cue.startTime = start
    if (cue.endTime !== end) cue.endTime = end
  }
}

/** Keeps all tracks of `video` placed, also ones that load or are picked later. */
export function followShift(video: HTMLVideoElement, shift: number): () => void {
  const place = () => {
    const row = rowHeight() / (video.clientHeight || 720)
    for (const track of Array.from(video.textTracks ?? [])) placeCues(track, shift, row)
  }
  place()
  const size = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(place)
  size?.observe(video)
  // `load` of a <track> does not bubble, but it can be captured.
  video.addEventListener('load', place, true)
  video.textTracks?.addEventListener('change', place)
  return () => {
    size?.disconnect()
    video.removeEventListener('load', place, true)
    video.textTracks?.removeEventListener('change', place)
  }
}
