export type JSONValue = null | boolean | number | string | JSONValue[] | { [key: string]: JSONValue }

export interface Snapshot {
  readonly name: string
  /** Opaque session-local write base. Empty on older hosts. */
  readonly baseId: string
  readonly root: string
  readonly busy: boolean
  readonly writable: boolean
  readonly status: string
  readonly locale: 'en' | 'zh-CN' | 'ja' | 'ko'
  readonly foregroundNotifications: boolean
}

export type Change =
  | { path: string, value: JSONValue, delete?: never }
  | { path: string, delete: true, value?: never }

export interface Theme {
  readonly scheme: 'light' | 'dark'
  readonly density: 'comfortable' | 'compact'
  readonly motion: 'normal' | 'reduced'
}

export interface RecordItem { path: string, value: JSONValue }
export interface Page { root: string, items: RecordItem[], nextCursor?: string }
export interface PageOptions { limit?: number, cursor?: string }
/** Capture the editor's initial root before the user changes a draft. */
export interface WriteOptions { readonly expectedRoot: string, readonly expectedBaseId?: string }
export interface DataQuery {
  readonly root?: string
  readonly paths?: readonly string[]
  /** Depth zero selects only immediate files. */
  readonly subtrees?: readonly { prefix: string, depth: 0 | 1 | 2 | 3 }[]
}

export interface Studio {
  /** Resolves on the first verified snapshot from Studio. */
  readonly ready: Promise<Snapshot>
  /** Window adapter for the React Router HashRouter window prop only. */
  readonly hashRouterWindow: Window
  /** Call from a user gesture. True means the host received explicit approval to open an HTTPS link. */
  openExternal(url: string): Promise<boolean>
  /** True if Studio accepted a plain-text reminder in the active foreground session. */
  notify(text: string): Promise<boolean>
  /** Observe snapshots and status changes. Returns the unsubscribe function. */
  subscribe(listener: (snapshot: Snapshot) => void): () => void
  /** Tell Studio about a draft that should postpone automatic refresh. */
  setEditing(value: boolean): void
  readonly theme: {
    current(): Theme
    subscribe(listener: (theme: Theme) => void): () => void
  }
  readonly data: {
    /** All paths are relative to the application's data directory. */
    get(path: string): Promise<JSONValue | undefined>
    getMany(paths: readonly string[]): Promise<(JSONValue | undefined)[]>
    query(selection: DataQuery): Promise<{ root: string, items: RecordItem[] }>
    getCached(path: string): JSONValue | undefined
    /** Use '' or a relative directory ending with '/'. Pages contain 1–512 records, default 50. */
    list(prefix?: string, options?: PageOptions): Promise<Page>
    iterate(prefix?: string): AsyncIterable<RecordItem>
    /** Write promises resolve on queue acceptance. Observe subscribe for new roots. */
    put(path: string, value: JSONValue, options?: WriteOptions): Promise<void>
    remove(path: string, options?: WriteOptions): Promise<void>
    commit(changes: readonly Change[], options?: WriteOptions): Promise<void>
  }
}

export const studio: Studio
