import { boundedRead } from './head-read.mjs'

// Only the consumer can decide whether a Head can be trusted or selected.
// The stream must send an initial Head on each connection.
const defaultInterval = 30_000
function checkInterval(interval = defaultInterval) {
  if (!Number.isSafeInteger(interval) || interval <= 0 || interval > 2_147_483_647) {
    throw new RangeError('Expected a positive pollInterval in milliseconds')
  }
  return interval
}

export function watchHead({ read, stream, onHead, onError = () => {}, pollInterval, signal }) {
  const interval = checkInterval(pollInterval)
  const page = globalThis.document
  const browser = globalThis.window
  let current, timer, reading, stopped = false

  function pause() {
    clearTimeout(timer)
    current?.abort()
    current = reading = undefined
  }
  function stop() {
    stopped = true
    pause()
    page?.removeEventListener('visibilitychange', visibility)
    browser?.removeEventListener('focus', refresh)
    browser?.removeEventListener('online', refresh)
    signal?.removeEventListener('abort', stop)
  }
  function report(error, source, isStream = false) {
    if (source.aborted) return
    // Intermediaries can block the stream while still allowing a normal GET.
    // Use the Head read to distinguish lack of streaming from access loss.
    if ((!isStream && [401, 403, 404, 410].includes(error?.status)) ||
        ['SESSION_EXPIRED', 'GRANT_REVOKED', 'ACCESS_DENIED'].includes(error?.code)) stop()
    onError(error)
  }
  function refresh() {
    if (!current || reading) return reading
    const source = current.signal
    reading = Promise.resolve().then(async () => {
      if (source.aborted) return
      const head = await boundedRead(source, 'Head', read)
      if (!source.aborted) await onHead(head)
    }).catch(error => report(error, source)).finally(() => {
      if (!source.aborted) reading = undefined
    })
    return reading
  }
  async function observe(source) {
    if (source.aborted) return
    if (stream) {
      const connection = new AbortController()
      const cancel = () => {
        clearTimeout(timeout)
        connection.abort()
      }
      source.addEventListener('abort', cancel, { once: true })
      // Some proxies never send the response headers or the initial snapshot.
      const timeout = setTimeout(cancel, Math.min(interval, defaultInterval))
      try {
        await stream(connection.signal, head => {
          clearTimeout(timeout)
          if (!connection.signal.aborted) return onHead(head)
        })
      } catch (error) {
        report(error, source, true)
      } finally {
        source.removeEventListener('abort', cancel)
        cancel()
      }
    }
    if (source.aborted) return
    await refresh()
    if (!source.aborted) timer = setTimeout(() => observe(source), interval)
  }
  function visibility() {
    if (page?.hidden) return pause()
    if (stopped || current) return
    current = new AbortController()
    void observe(current.signal)
  }
  if (signal?.aborted) return stop
  signal?.addEventListener('abort', stop, { once: true })
  page?.addEventListener('visibilitychange', visibility)
  browser?.addEventListener('focus', refresh)
  browser?.addEventListener('online', refresh)
  visibility()
  return stop
}

// Parse a single response. A connection sends a snapshot, further Head events
// and periodic pings. Apply a size bound to each frame, including incomplete ones.
export async function readHeadEvents(response, signal, emit) {
  if (response.status !== 200 || response.headers.get('Content-Type')?.split(';')[0]?.trim() !== 'text/event-stream' || !response.body) {
    await response.body?.cancel()
    throw Object.assign(new Error('Head event stream unavailable'), { status: response.status })
  }
  const reader = response.body.getReader()
  const decoder = new TextDecoder('utf-8', { fatal: true })
  const cancel = () => { void reader.cancel().catch(() => {}) }
  signal?.addEventListener('abort', cancel, { once: true })
  let buffer = ''
  try {
    while (!signal?.aborted) {
      // A silently stalled connection must eventually fall back to polling.
      const timeout = setTimeout(cancel, 45_000)
      let chunk
      try { chunk = await reader.read() } finally { clearTimeout(timeout) }
      if (chunk.done) return
      buffer += decoder.decode(chunk.value, { stream: true }).replaceAll('\r', '')
      while (!signal?.aborted) {
        const end = buffer.indexOf('\n\n')
        if ((end < 0 ? buffer.length : end) > 65_536) throw new Error('Head event exceeds size limit')
        if (end < 0) break
        const lines = buffer.slice(0, end).split('\n')
        buffer = buffer.slice(end + 2)
        if (!lines.some(line => /^event: *head$/.test(line))) continue
        const data = lines.filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart())
        await emit(JSON.parse(data.join('\n')))
      }
    }
  } finally {
    signal?.removeEventListener('abort', cancel)
    await reader.cancel().catch(() => {})
    reader.releaseLock()
  }
}
