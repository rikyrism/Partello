// The small window that floats over other apps, so an uploaded film goes on
// (picture and sound) while someone answers a message. Uploaded files only:
// YouTube's rules do not let other sites play its videos in the background.

type SafariVideo = HTMLVideoElement & {
  webkitSupportsPresentationMode?: (mode: string) => boolean
  webkitSetPresentationMode?: (mode: string) => void
  webkitPresentationMode?: string
}

export function canFloat(video: HTMLVideoElement): boolean {
  if (document.pictureInPictureEnabled && typeof video.requestPictureInPicture === 'function') return true
  return !!(video as SafariVideo).webkitSupportsPresentationMode?.('picture-in-picture')
}

export function isFloating(video: HTMLVideoElement): boolean {
  return document.pictureInPictureElement === video || (video as SafariVideo).webkitPresentationMode === 'picture-in-picture'
}

/** Call it from a click. False when the browser refused. */
export async function float(video: HTMLVideoElement): Promise<boolean> {
  try {
    if (document.pictureInPictureEnabled && typeof video.requestPictureInPicture === 'function') await video.requestPictureInPicture()
    else (video as SafariVideo).webkitSetPresentationMode?.('picture-in-picture')
    return true
  } catch {
    return false
  }
}

/** Browsers that can open the window by themselves when the person leaves do so. */
export function floatOnLeave(video: HTMLVideoElement): () => void {
  video.setAttribute('autopictureinpicture', '')
  const action = 'enterpictureinpicture' as MediaSessionAction
  setHandler(action, () => void float(video))
  return () => setHandler(action, null)
}

/** Older browsers throw on actions they do not know. */
export function setHandler(action: MediaSessionAction, handler: MediaSessionActionHandler | null): void {
  try {
    navigator.mediaSession?.setActionHandler(action, handler)
  } catch {
    // Not supported here.
  }
}
