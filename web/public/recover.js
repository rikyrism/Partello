// While a new version is rolled out, a server may not have this page's files
// for a few seconds. Without this the page would stay empty: it fetches the
// missing file past the browser's cache and loads the page again.
;(() => {
  const KEY = 'partello:recover'
  const MAX = 8
  let busy = false

  const again = (file) => {
    // Never out of a room someone is in.
    if (busy || document.querySelector('.room-scope')) return
    let tries = 0
    try {
      tries = Number(sessionStorage.getItem(KEY)) || 0
      if (tries >= MAX) return
      sessionStorage.setItem(KEY, String(tries + 1))
    } catch {
      // Nowhere to count: better an empty page than reloading forever.
      return
    }
    busy = true
    setTimeout(
      async () => {
        try {
          if (file) await fetch(file, { cache: 'reload' })
        } catch {
          // Offline; the reload shows the last copy.
        }
        location.reload()
      },
      400 + tries * 700,
    )
  }

  addEventListener(
    'error',
    (e) => {
      const file = e.target?.src || e.target?.href
      if (typeof file === 'string' && file.startsWith(location.origin + '/assets/')) again(file)
    },
    true,
  )
  // A part of the app that is loaded later.
  addEventListener('vite:preloadError', () => again())
  addEventListener('load', () =>
    setTimeout(() => {
      if (busy) return
      try {
        sessionStorage.removeItem(KEY)
      } catch {
        // Nothing was counted.
      }
    }, 10_000),
  )
})()
