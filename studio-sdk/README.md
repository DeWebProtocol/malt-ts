# Studio SDK

The `@dewebprotocol/studio-sdk` package lives in `malt-ts/studio-sdk`.
Run `npm pack` here and install the resulting tarball in the application.
A standalone Studio starter may already include this package in `vendor/sdk`.
The SDK is a browser module with no runtime dependencies. Bundle it with
the application. The host supplies a MessageChannel scoped to the currently
opened instance. No API token or application permission fields are needed.
For a page with a button and an element carrying `role="alert"`, the
following example tracks a single record.

```js
import { studio } from '@dewebprotocol/studio-sdk'

const button = document.querySelector('button')
button.disabled = true
const stop = studio.subscribe(({ busy, writable }) => {
  button.disabled = busy || !writable
  button.textContent = studio.data.getCached('done.json') ? 'Reopen' : 'Finish'
})
button.onclick = async () => {
  try {
    await studio.data.put('done.json', !studio.data.getCached('done.json'))
  } catch (error) {
    document.querySelector('[role="alert"]').textContent = error.message
  }
}
```

The first host snapshot resolves `studio.ready`. Call `stop()` on unmount.
Use `query` to combine paths and subtrees in one verified application snapshot.

```js
const snapshot = await studio.ready
const { root, items } = await studio.data.query({
  root: snapshot.root,
  paths: ['lists.json'],
  subtrees: [{ prefix: 'tasks/', depth: 0 }]
})
```

Paths are relative to `data/`. Depth 0 includes immediate files and depth 3
includes up to three nested directories. Supply 1–512 selectors. Overlapping
matches appear once in path order, missing paths are omitted, and values are
copies. The optional root rejects stale reads with `STALE_SNAPSHOT`.
Queries use the host's current verified records locally and grant no additional
Bucket access.

Keep the snapshot that opened the editor. Pass
`{ expectedRoot: draft.root, expectedBaseId: draft.baseId }` as the last argument to `put`, `remove` or
`commit`. The session-local `baseId` also changes when a new commit reuses the same
root. Hosts without base support report an empty string. Passing a missing
base as an empty string or editing an obsolete snapshot rejects with
`STALE_SNAPSHOT` before sending anything. Keep the draft and review the
new data before retrying. The host still checks authorization and the
branch at submission. Queue admission alone does not confirm publication.

Reads return copies of verified records. `get` and `getMany` are asynchronous.
`getCached` reads the current snapshot synchronously. The current host sends
the full JSON snapshot. Pagination is local and does not reduce transfer size.
Use an explicit limit to read all records with a single call.

```js
await studio.ready
const { items } = await studio.data.list('', { limit: 512 })
const records = Object.fromEntries(items.map(({ path, value }) => [path, value]))
console.log(records)
```

For a directory, request smaller pages or iterate over records.

```js
await studio.ready
const { items, nextCursor, root } = await studio.data.list('tasks/', { limit: 25 })
if (nextCursor) {
  const page = await studio.data.list('tasks/', { cursor: nextCursor, limit: 25 })
}
for await (const { path, value } of studio.data.iterate('tasks/')) {
  // Render a record from the same snapshot.
}
```

Use an empty prefix for all records. Directory prefixes end in `/`.
Pages are ordered by path, default to 50 items, and accept limits from
1 through 512. Restart on `STALE_SNAPSHOT` after an expired cursor or a
snapshot change. If the port closes between records, the next call to
`next()` rejects with `DISCONNECTED`. Reopen the app and start from a fresh snapshot.

Writes acknowledge queue acceptance. Only a subsequent
snapshot confirms the resulting records. Use `studio.setEditing(true)`
during a draft to postpone automatic refresh, and clear it on confirmation
or explicit cancellation. `studio.theme.subscribe` reports preferences.

All paths are relative to `data/` and end in `.json`. Each directory
name and file stem uses 1–64 lowercase letters, digits, underscores or
hyphens. Use up to three subdirectories. Keep the entire snapshot within
512 records and 4 MiB, with a maximum of 64 KiB per record.
A single commit accepts 1–512 distinct paths.

```js
async function completeTask(task) {
  await studio.data.commit([
    { path: 'tasks/first.json', value: { ...task, completed: true } },
    { path: 'drafts/first.json', delete: true }
  ])
}

const stopTheme = studio.theme.subscribe(({ scheme, density, motion }) => {
  console.log(scheme, density, motion)
})
// Call stopTheme() when the component unmounts.
```

## Foreground reminders and language

From SDK 0.0.5, each subscription event reports `locale` (`en`, `zh-CN`,
`ja` or `ko`) and `foregroundNotifications`. Handle these fields even on
events with the same root. Older hosts default to English and no reminders.
Translate the app locally and leave stored records unchanged.

After the user enables reminders in Studio, call
`await studio.notify('Review the open draft')`. The host accepts short,
plain text (up to 180 UTF-16 code units) in the active, focused app.
The returned boolean indicates whether Studio accepted the message for
display. Keep a visible in-app fallback when Studio returns false.
No reminders are scheduled after closing the app.

## Route between views

Use fragment links such as `<a href="#tasks">Tasks</a>` or assign
`location.hash = 'tasks'`. For history state use a fragment URL, for example
`history.pushState({ page: 2 }, '', '#tasks/2')`. Path-based navigation
to `/tasks` would require a new document and is blocked by Studio.

Vue Router works with `createWebHashHistory()` and the usual route table.
React Router 7 needs an adapter because it resolves route paths against a
hierarchical origin, which an `about:srcdoc` frame lacks.

```jsx
import { HashRouter } from 'react-router'
import { studio } from '@dewebprotocol/studio-sdk'

export function AppRouter({ children }) {
  return <HashRouter window={studio.hashRouterWindow}>{children}</HashRouter>
}
```

Use `studio.hashRouterWindow` only for this prop. It supplies a local URL
parsing base and delegates history and events to the real frame. It leaves
the browser globals alone. In the local HTTP development host it returns
the regular browser window. Test Back and Forward in Studio Local preview.

## Open a link outside Studio

Call `studio.openExternal(url)` directly from a user action in the focused app.
Pass an absolute HTTPS URL without credentials or private data. Studio shows
the normalized address and asks for permission on every request.

```js
document.querySelector('#help').onclick = async () => {
  const approved = await studio.openExternal('https://example.org/help')
  if (!approved) console.info('External link was not approved')
}
```

The promise resolves to `true` on approval, even if a browser setting later
blocks the new tab. Cancellation, invalid URLs, concurrent requests and hosts
without link support (including the local Vite mock) return `false`.
Use Studio Local preview to test the actual prompt. Never navigate as a fallback.
Use hash or in-memory routing for app views. A full page navigation can close
the app and discard unsaved drafts.

See [index.d.ts](index.d.ts) for the typed API. Start with the
local Vite mock, then use a
packaged preview on a test Bucket in
Studio. Preview starts read-only. Enabling edits allows real writes
that persist after the preview closes. This package exposes the JSON
path API. Native persistent Objects and commitment selection are not
available in this SDK.
