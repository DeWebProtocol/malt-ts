type HeadListener<T> = (head: T) => void | Promise<void>

export interface WatchHeadOptions<T> {
  read(signal: AbortSignal): Promise<T>
  /** Open one connection. It must send a snapshot on connect and honor cancellation. */
  stream?(signal: AbortSignal, emit: HeadListener<T>): Promise<void>
  onHead: HeadListener<T>
  onError?(error: unknown): void
  /** Polling and reconnect delay in milliseconds. Defaults to 30000. */
  pollInterval?: number
  signal?: AbortSignal
}

/** Returns an idempotent unsubscribe function. Observations are untrusted. */
export function watchHead<T>(options: WatchHeadOptions<T>): () => void
/** Decode one response with bounded event size and idle timeout. Validate each observation in emit. */
export function readHeadEvents(response: Response, signal: AbortSignal | undefined, emit: HeadListener<unknown>): Promise<void>
