# Otter Drive feature boundary

Otter Drive (https://drive.otterware.app, Otterware's documents) is the Otter account's: it has
no sign-in of its own. It does not own mailbox sync, mail storage, Otter account preferences, or
relay data. Requests start only when the user opens Drive or saves. Mail leaves the device only when the user saves
something: the chosen attachment, or the email's body as one HTML page, into the drive they pick.
Everyone with access to that drive can see it.

## Owned modules

Otter Drive is a built-in extension: the `extensions/otter-drive` package
(`@otter/extension-otter-drive`).

- `package.json`: its manifest (`otter`): a connection, the `drive` workspace
  (`contributes.workspaces`), on every app: Drive's API answers otter.otterware.app (and the dev
  server on :5833) cross-origin with a bearer token, never cookies. A worktree's dev server on
  another port isn't allowed: run it with `PORT=5833` to try Drive. On localhost, previews from
  Drive's content host (pages, PDFs, videos, images) and thumbnails don't load: that host is
  same-site with otter.otterware.app only (its content cookie and resource policy). Lists,
  text, tables, sharing, settings and editing work.
- `core/`: `index.ts` registers the `otterDrive:*` handlers; `drive.ts` is the API: Drive's
  session, asked of the relay for the Otter session (`POST /v1/drive/session`, which calls
  Drive's `suite-session`: Drive checks the token with Otter Accounts) and kept until it lapses
  or Drive turns it away, then asked for again; signing out of Otter, or into another account,
  drops it and what Drive kept (`accountChanged`), drives and folders
  (`/api/v1/folders`), Shared with me (`/api/v1/shared`), a folder's documents (the
  `x-otterdrive-folder` header), versions, previews, rename, archive, thumbnails (Drive serves them
  same-site only, so cards fall back to the backend), publishing one file as a new document
  (create, upload, complete; the draft is deleted if the upload fails) or as a document's next
  version (`expectedCurrentVersion`, so a version added meanwhile isn't overwritten), download
  (the one file, or Drive's zip of a site, saved with `userFiles.save`), moving and deleting
  documents, folders (create, rename, move, delete), and search: every document in the drives
  that are on, listed once a minute at most (Drive has no search endpoint).
  Sharing (`/sharing`, `/sharing/people`, `/sharing/link` on a folder or document;
  `/people` suggestions; `/me` to tell you apart) and links (`resolveLink`: `/s/<token>` is
  accepted with `POST /links/<token>`, a document's page is found by its folder's slug).
  Drives and the account, for Settings: new shared drives, renaming and deleting them, members
  and transfer (`/members`, `/owner`), storage (`/storage`: connect, default, keys, verify,
  disconnect) and API keys (Better Auth's `/api/auth/api-key/*`). These manage a drive rather
  than reach its documents, so a drive turned off here can still be managed.
  Editing (`saveEdit`): the edit is written in the document's own format (text, CSV/TSV, or
  Excel through `@e965/xlsx`, values only) and uploaded as the next version, following the
  current one; a site's other files carry forward (`baseVersion`). `promoteVersion` makes an
  earlier version current. The token and the drives
  turned off (`hidden`) are kept in the platform's secrets; every document call goes through
  `reachable`, which refuses a drive that's off.
- `ui/`: `index.tsx` is what it contributes: the workspace (`workspace.tsx`: the sidebar's drive
  picker, filters and list, and the overview grid; `document.tsx`: the open document; `actions.tsx`:
  a document's and a folder's actions, one list drawn as a right-click or a More menu, and their
  dialogs; `share.tsx`: the Share dialog; `editor.tsx`: editing text and grids), ⌘K's Drive results and Drive's links in mail
  (`search.ts`, the `paletteSearch` and `bodyLinks` slots), "Save to
  Otter Drive…" on messages (`dialogs.tsx`), Settings → Drive with a switch per
  drive and each drive's own page, and Agents (`settings.tsx`, `drive-settings.tsx`), the Drive marks (`glyph.tsx` from the Otterware production kit,
  `drive-mark.tsx` as Otter Drive draws drives).
- `shared/`: what the web's `ui/` and Otter Agents for iPhone both use, drawing nothing: `api.ts`
  (only `otterDrive:*` calls, through `@otter/client`), `hooks.ts` (TanStack Query: status,
  folders, a place's documents), `documents.ts` (kinds, filters and sort, what a
  document or folder lets you do, previews) and `table.ts`.

Documents show as Otter Drive shows them (`documentKind` in `core/drive.ts`, Drive's own rule):
Markdown, text, CSV/TSV and Excel workbooks (parsed in core with `@e965/xlsx`, as Drive does)
come back as text and rows, the tables windowed with TanStack Virtual; videos, images and
everything else (pages, sites of several files, PDFs, audio) load from Drive's preview URL on
`usercontent.otterware.app`, which opens a content session for that version (a cookie) and
streams the files, with ranges for video. That host is on the web app's site; the desktop
window isn't, so its session (`apps/otter-desktop/src/services/drive-content.ts`) lets the cookie go
cross-site and drops Drive's same-site resource policy for that host only, and the main window
lets frames load there rather than opening them in the browser. The app's CSP allows it in
`frame-src`.

## App entry points

`apps/otter-desktop/src/extensions.ts` and `apps/otter-web/src/web/extensions.ts` (core half) and `apps/otter-web/src/main/extensions/registry.ts` (UI
half). Nothing else in the app imports it; it reaches the app only through its slots
(`workspaces`, `messageActions`, `paletteSearch`, `bodyLinks`, `Dialogs`, `Settings`). Its one relay endpoint is `/v1/drive/session` (`apps/otter-server/src/worker.ts`); its one platform method is the optional `files.uri` (the iPhone's, for the files it keeps), and it adds no OAuth secrets in the build.

Otter Agents for iPhone runs its core half (`apps/otter-agents-mobile/src/core.ts`) and draws Drive
itself from `shared/`: the Drive tab (`src/drive/`, routes in `src/app/(tabs)/(drive)/`) and its
Settings page (`settings/drive`). Each draws in the document's screen. Images and PDFs (up to
50 MB) are downloaded once per version and kept (`otter-drive/files`, 500 MB at most), by account
and folder: reopened while that drive is on, they show with nothing asked of Drive. Pages and sites load in a web view on Drive's content host,
from the link their list came with while it's good (`preview=true`), else Drive's. Videos play in
the system's player (`expo-video`), streamed in ranges from Drive's `/content` with the Drive
session (`otterDrive:stream`); not cached, as the player's cache would keep the session on disk. Thumbnails load directly, else through
core. As a folder's list comes in, its newest small documents (text, tables, images, PDFs) are
kept ahead (`otterDrive:prefetch`), so they open at once, offline too.

Every app keeps up with changes made elsewhere (another device, someone sharing, an agent
publishing): after a write, Drive tells the relay which Otter accounts can see what changed
(`/push/drive`, signed with Drive's key), the relay sends `drive` to their devices, and core's
`onDriveChange` (also called when the relay connects) has the extension forget what it holds in
memory and the screens fetch what they show again (`otterDrive:changed`).

## Removing Otter Drive

Delete `extensions/otter-drive`, its entries in the lists above, Otter Agents' `src/drive/`,
its routes, Settings row and recents, and the `package.json` dependencies, its section in `docs/features.md`, and this file. and the relay's
`/v1/drive/session`. Users' saved Drive sessions are left in secrets under `otter-drive`, unused.
