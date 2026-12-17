// Apply the same deadline to Head and Commit reads, including custom providers.
export async function boundedRead(source, label, read) {
  source.throwIfAborted()
  const request = new AbortController()
  const cancel = () => request.abort()
  source.addEventListener('abort', cancel, { once: true })
  const timeout = setTimeout(() => request.abort(new Error(label + ' read timed out')), 30_000)
  try {
    // A custom provider may ignore cancellation. Never deliver its late reply.
    const cancelled = new Promise((_, reject) => {
      request.signal.addEventListener('abort', () => reject(request.signal.reason), { once: true })
    })
    return await Promise.race([read(request.signal), cancelled])
  } finally {
    clearTimeout(timeout)
    source.removeEventListener('abort', cancel)
  }
}
