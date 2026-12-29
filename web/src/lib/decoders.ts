// Sound that browsers cannot read themselves (films often have it). Each
// decoder is a few hundred kB, so it is only fetched for a file that needs it.

/** Where a decoder looks for its worker; without it, it would use a blob: URL, which our CSP refuses. */
const host = (name: string, url: string) => {
  ;(globalThis as Record<symbol, unknown>)[Symbol.for(`@mediabunny/${name}:workerUrl`)] = url
}

async function ac3() {
  const [{ registerAc3Decoder }, worker] = await Promise.all([
    import('@mediabunny/ac3'),
    import('../../node_modules/@mediabunny/ac3/dist/bundles/mediabunny-ac3.worker.js?url'),
  ])
  host('ac3', worker.default)
  registerAc3Decoder()
}

async function dts() {
  const [{ registerDtsDecoder }, worker] = await Promise.all([
    import('@mediabunny/dts'),
    import('../../node_modules/@mediabunny/dts/dist/bundles/mediabunny-dts.worker.js?url'),
  ])
  host('dts', worker.default)
  registerDtsDecoder()
}

async function truehd() {
  const [{ registerTrueHdDecoder }, worker] = await Promise.all([
    import('@mediabunny/truehd'),
    import('../../node_modules/@mediabunny/truehd/dist/bundles/mediabunny-truehd.worker.js?url'),
  ])
  host('truehd', worker.default)
  registerTrueHdDecoder()
}

const LOADERS: Record<string, () => Promise<void>> = { ac3, eac3: ac3, dts, truehd }
const loaded = new Map<() => Promise<void>, Promise<void>>()

/** Makes `codec` readable, when it is one of those above. */
export async function loadDecoder(codec: string | null): Promise<void> {
  const load = codec ? LOADERS[codec] : undefined
  if (!load) return
  const pending = loaded.get(load) ?? load()
  loaded.set(load, pending)
  try {
    await pending
  } catch (err) {
    // The connection dropped: the next try fetches it again.
    loaded.delete(load)
    throw err
  }
}
