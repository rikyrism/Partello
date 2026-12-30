// Notices that the server has a newer build than the one this page runs.

/** The app's entry script; its name changes with every build. */
const ENTRY = /\/assets\/index-[\w-]+\.js/

function runningBuild(): string | null {
  for (const s of document.querySelectorAll<HTMLScriptElement>('script[type="module"][src]')) {
    const entry = ENTRY.exec(s.src)
    if (entry) return entry[0]
  }
  return null // the development server
}

/** The build the server offers now, when it is not the one this page runs. */
export async function newBuild(): Promise<string | null> {
  const running = runningBuild()
  if (!running) return null
  try {
    const res = await fetch('/', { cache: 'no-store' })
    if (!res.ok) return null
    const offered = ENTRY.exec(await res.text())?.[0]
    return offered && offered !== running ? offered : null
  } catch {
    return null // offline; asked again later
  }
}
