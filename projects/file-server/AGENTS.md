# AGENTS.md

Web-based file server built with Bun + Hono + HTMX.
Current features include empty file creation, per-directory Zip download via `/file/archive`, unauthenticated public file serving via `GET /public/*`, and GUI-based user management via `/admin/users`.
Integrating systems publish into `public/` through the REST API; see "External Integration" for the generic contract.

## GUI Move

- The browse list exposes a `Move` action alongside `Rename` and `Delete`. Clicking it opens a directory-picker modal served by `GET /api/move/picker`.
- Cross-scope moves are allowed only between `public/` and the caller's own private home:
  - `user` / `admin`: `private/<username>` (home itself or below it). An admin crossing into another user's home is rejected with `CrossUser` (403); a move between users inside `private/` is unchanged.
  - Auth disabled (anonymous): the whole `private/` tree, since there is no user boundary.
  - The picker offers one root button per allowed root; a `dest` outside every root is clamped back to the source's root (default first root).
- `public` / `private` scope roots and `private/<username>` roots cannot be moved across scopes (`InvalidSource` 400). In-scope moves keep their existing behaviour, including an admin moving `private/alice` into `private/bob`.
- The picker disables "Move here" when the destination is the source's parent or lies inside the source subtree. Submitting selects the current picker directory as the destination and posts to `POST /api/move`, which moves the entry while preserving its basename. Renaming is handled by the existing `Rename` action.
- `POST /api/move` errors: `PathError` (traversal/invalid path), `Forbidden` (no write permission on source or destination), `CrossScope` (unknown scope boundary), `CrossUser` (crossing a user boundary), `InvalidSource` (scope/home root moved across scopes), `DestNotFound`, `DestNotDirectory`, `InvalidDestination` (moving a directory into itself or a subdirectory), `AlreadyExists`, `CrossDevice` (501; `public/` and `private/` must be on the same filesystem because the move uses `fs.rename`).

## File Raw and Download Routes

- `GET /file/raw` — preview-only route. Blocks `text/html`, `application/xhtml+xml`, `image/svg+xml`, and extensions `.html`, `.htm`, `.xhtml`, `.svg` with `403`. SVG is treated as source view (not embedded image) and is also blocked. Existing image/video/PDF preview behavior is preserved.
- `GET /file/preview/*` — rendered view in a new tab. Uses the same path validation and role checks as the other file routes, and takes the virtual path as URL segments (`/file/preview/private/<user>/page.html`) so relative assets resolve through the same route. Active content is served with `Content-Security-Policy: sandbox allow-scripts` (no `allow-same-origin`), `X-Content-Type-Options: nosniff` and `Cache-Control: private, no-store`, so the document runs in an opaque origin and cannot read app storage or call the authenticated API with the viewer's cookie. Scripts still run, but CORS-backed loads (fetch, ES modules, web fonts) are blocked. Markdown files are rendered to a standalone HTML document instead (see "File Viewer Behavior for Markdown"). Other files are served with their normal MIME type, equivalent to `/file/raw`.
- `GET /file/download` — download route. Always returns `Content-Disposition: attachment`. Supports all file types including HTML and SVG. Applies the same path validation and authorization rules as other file routes.

## Commands

- `bun install` - Install dependencies
- `bun run dev` - Start dev server
- `bun run lint` - TypeScript check + Biome format
- `bun test` - Run tests
- `bun run hash-password 'password'` - Generate bcrypt hash (for manual recovery/testing)

## Code Style

- TypeScript + JSX (Hono JSX)
- Formatter/Linter: Biome (`biome.json`)
- Indentation: tabs
- Quotes: double quotes

## UI Design

The UI is a flat app shell: one page background, spacing and dividers for
hierarchy, and only one level of bordered surface. Keep these invariants when
adding screens.

- Use the shared vocabulary instead of raw values: `src/components/uiStyles.ts`
  (surfaces, fields, alerts, badges) and `src/components/buttonStyles.ts`
  (button tones and sizes). Compose base + tone + size; do not stack conflicting
  utilities such as `px-4` on top of `px-6`.
- Interactive controls must show a pointer cursor and a hover state. The button
  vocabulary already carries `cursor-pointer` and `not-disabled:hover:*`, so use
  it instead of hand-rolling a `<button>` class list. `<a>`-based actions reuse
  the same button tokens.
- Accent color is indigo only, and only for interactive emphasis. Everything
  else is neutral slate. Do not add gradients or a second accent.
- Never place a bordered box inside another bordered box. `PageShell` provides
  the page surface; child sections use dividers (`border-t`), inset surfaces
  (`bg-slate-50`) and spacing.
- Keep separation to hairlines: `border`, `divide-*`, `ring-1`. Modals are the
  only surfaces that may use a shadow, because they float above a scrim.
- List rows are separated by `divide-slate-200` and the whole row is the hover
  target (`hover:bg-slate-100` on the row, not only on its label). The hover
  tint has to differ from the page background (`bg-slate-50`), otherwise a
  hovered row reads as a hole in the surface instead of a highlighted row.
- Icon-only controls use the `h-8 w-8` icon size in `buttonStyles.ts`, so they
  match the compact text buttons beside them. Header toolbars group their
  ring-bordered icon buttons with `gap-2`: `gap-1` leaves less space between
  the rings than the 8px inset around each 16px icon, so the group reads as one
  cramped strip. Header toolbars also put one
  `verticalDividerClassName` hairline between the actions and the dismissal
  (close), so the two roles stay distinguishable without extra chrome.
- `#main-content` is a scroll container, so anything that overflows its padding
  edge is clipped. It keeps a 4px bleed on the inline sides and at the block end
  (`-mx-1 px-1 pb-1 -mb-1`) because items flush with the content edge use outward
  hairlines (`ring-1`) and `focus-visible:ring-offset-2`. Each bleed pairs a
  padding with an equal negative margin: the clip boundary moves outward while
  the content column and the space the flex layout gives the element stay put
  (only its border box grows, by the same 4px). Do not remove it, and do not add
  padding to it that shifts the content column. The block start needs no bleed:
  `pt-3` already exceeds the 4px a ring can occupy.
- A list row is one real link (`EntryLink`) stretched over the row with an
  `after:absolute after:inset-0` layer, so the row stays a single click target
  and is reachable by keyboard. Everything else that is interactive in the row
  sits above that layer with `relative z-10`; do not put `hx-get` on the `<li>`.
  A file links to its directory plus `open=<path>` (`buildViewerHref`), and
  `modalScript` opens that viewer on page load and on history restore, so a new
  tab, a reload and Forward show the same file as a click.
- The htmx history cache is off (`htmx-config` in `PageShell`): Back refetches the
  page, so it never shows a list from before an upload or delete. Those requests
  carry `HX-History-Restore-Request` and must get the full page, which
  `isHtmxRequest` takes care of. `modalScript` handles a restore that does not go
  through (refused because of an unsaved edit, directory gone, server unreachable)
  by returning the URL to what is on screen (`data-viewer-href` /
  `data-browse-href`). It decides from which history entry is on screen, not from
  a "restoring" flag; `tests/history-restore.test.ts` runs it against a simulated
  history.
- Row actions are quiet, ring-less icon buttons (`row*ClassName` in
  `buttonStyles.ts`, `gap-1`): one bordered box per action and row would outweigh
  the file names. `Download` comes first and is always visible, for files
  (`/file/download`) and directories (`/file/archive`). From `md` the other
  actions share its column; below `md` they collapse behind `More actions`
  (`aria-expanded` + `peer-aria-expanded:flex`) and open as a labelled strip.
- The column header and the rows are separate flex containers. They line up only
  through the widths in `src/components/file-list/columnStyles.ts`.
- Modals are `role="dialog"` panels inside `#file-viewer-container` /
  `#move-picker-container`. `modalScript` in `pageShellScripts.ts` handles Escape,
  focus and `inert` on `#app-shell` for both, asks before discarding an unsaved
  edit (closing, `Cancel`, Back / Forward, leaving the page), and restores the URL of the visible list from its `data-browse-href`.
  Close them through `window.fileServer.closeViewer()` / `closePicker()` instead
  of emptying the container.
- Transient feedback (upload progress and result, request errors without an
  inline form message) goes through `window.fileServer.notify()`. Its markup
  stays outside `#app-shell`, because inert content is not announced.
- Inline scripts must not contain a file name or path, not even percent-encoded:
  `encodeURIComponent` keeps `'`, which ends the string literal. Look elements up
  relative to `this` (`closest('[data-file-row]')`).
- Radius scale: `rounded-lg` for controls and inset panels, `rounded-xl` for
  floating surfaces. Plain text rows (breadcrumbs) are not boxed.
- Toggle state is expressed with `aria-pressed` / `aria-expanded` and Tailwind
  variants, not with class names that JavaScript adds and removes.
- Scrollbars are styled once in the page shell
  (`src/components/pageShellStyles.ts`): a 10px gutter with a transparent
  track and a rounded slate-300 thumb inset 6px from the track ends, so no
  stepper arrows and no square track run into the rounded corners of the surface
  behind them (the native Windows scrollbar does both). Styling
  `::-webkit-scrollbar` also turns the platform overlay into a classic
  scrollbar, which is the intended consistent look; Firefox keeps the standard
  `scrollbar-width` / `scrollbar-color` behind
  `@supports not selector(::-webkit-scrollbar)`.

## Structure

- `src/index.tsx` - Entry point (re-exports `createApp()`)
- `src/app.ts` - `createApp()` factory (initializes dirs, wires middleware + routes)
- `src/middleware/auth.ts` - Auth middleware
- `src/routes/` - Route definitions (admin, api, assets, auth, browse, file, public)
- `src/api/handlers.tsx` - Listing, upload and content update handlers
- `src/api/entryHandlers.tsx` - Create, rename, delete and mkdir handlers
- `src/api/moveHandlers.tsx` - Move and move-picker handlers
- `src/assets/` - Favicon, PWA icons and web manifest, served by `src/routes/assets.ts` before the auth middleware. `favicon.svg` is the master artwork: re-export the PNG / ICO files when it changes (`apple-touch-icon` and `icon-maskable-512` use a full-bleed square background)
- `src/components/` - JSX components
- `src/components/admin/` - User management page
- `src/components/auth/` - Login page and its password toggle
- `src/components/file-viewer/` - Viewer modal and per-type viewers
- `src/components/markdown/` - Markdown rendering and the standalone preview page
- `src/components/pageShellStyles.ts` - Global inline CSS for the shell
- `src/components/pageShellScripts.ts` - Inline behavior for the shell (notifications, modals, inline form errors)
- `src/components/fileUrls.ts` - Browse, download and archive URLs used by the UI
- `src/components/uiStyles.ts` - Shared surface, field and text class tokens
- `src/components/buttonStyles.ts` - Shared button tones and sizes
- `src/utils/` - Utilities (incl. `virtualPath.ts` for scope resolution)
- `src/utils/filePreviewLimits.ts` - Inline preview byte limits and bounded text reads
- `src/utils/sessionSecret.ts` - Session-secret creation and cache
- `src/utils/sessionToken.ts` - Session cookie signing and verification
- `src/utils/markdown/` - Dependency-free Markdown block / inline parser
- `tests/` - Tests (assets, auth, auth-config, read, upload, create-file, delete, mkdir, update, rename, move, move-picker, public-route, file-preview, large-file-preview, markdown, history-restore, percent-names, file-as-directory)
- `tests/helpers/` - `createTestApp.ts`, `auth.ts`, `userStore.ts` and `historySimulator.ts` helpers

### List Refresh (HTMX)

`#file-list-container` is rendered only by the `FileList` partial root. `PageShell`'s
content wrapper is id-less, so pages without a list (`/login`, `/admin/users`) do not
expose the id. Every control that refreshes the list must target it with
`hx-swap="outerHTML"`: the response root carries the id itself, so replacing the
element keeps exactly one `#file-list-container` in the document.

## Environment Variables

- `UPLOAD_DIR` - File storage root directory (default: `./tmp`)
- `AUTH_DIR` - Authentication metadata directory. Setting this enables authentication and stores `users.json` plus `session-secret`.
- `INITIAL_ADMIN_PASSWORD` - Password for the `admin` user on first bootstrap only. If `users.json` already contains a valid `admin`, this value is ignored. If unset, a random password is printed to stdout once at startup.
- Use `.env.example` as a template and set values in `.env` for local development (`bun run` loads `.env` automatically)

## Directory Layout

`UPLOAD_DIR` is structured into two top-level scopes:

```
UPLOAD_DIR/
├── public/     # Publicly accessible files (served via GET /public/*)
└── private/    # User-scoped private files
    ├── alice/
    └── bob/
```

`createApp()` creates both directories at startup if they do not exist.

When `AUTH_DIR` is set, `createApp()` also creates `AUTH_DIR/users.json` plus `AUTH_DIR/session-secret`. `users.json` is bootstrapped with an `admin` user if the file is absent or empty. On subsequent startups the file is validated (must contain `admin` with `role: "admin"`), and `INITIAL_ADMIN_PASSWORD` is ignored once a valid admin already exists.

**Docker / Docker Compose**: mount `AUTH_DIR` as a persistent volume so `users.json` and `session-secret` survive container restarts.

## Virtual Path Resolution

All browse/API requests use a virtual path that maps to one of two scopes:

| Virtual path               | Auth disabled                      | Auth enabled (user)                | Auth enabled (admin)               |
| -------------------------- | ---------------------------------- | ---------------------------------- | ---------------------------------- |
| `` (root)                  | synthetic `[public, private]`      | synthetic `[public, private]`      | synthetic `[public, private]`      |
| `public/...`               | resolved → `UPLOAD_DIR/public/...` | resolved → `UPLOAD_DIR/public/...` | resolved → `UPLOAD_DIR/public/...` |
| `private`                  | resolved → `UPLOAD_DIR/private/`   | synthetic `[<username>]`           | resolved → `UPLOAD_DIR/private/`   |
| `private/<username>/...`   | resolved                           | allowed only for own username      | allowed for any username           |
| `private/<other-user>/...` | resolved                           | 403 Forbidden                      | allowed                            |

## Public Route

`GET /public/*` is unauthenticated and serves files directly from `UPLOAD_DIR/public/`, including HTML, XHTML, and SVG.

- **Trusted content premise**: HTML/XHTML/SVG delivery via `/public/*` assumes the content was placed there by an explicit user action or an intentional API write by an integrating system. It is not a mechanism for safely hosting untrusted content on the same origin.
- Active content (HTML/XHTML/SVG) is served with its native MIME type. The server does not sanitize content and applies no extension-based write restriction: any caller with write access to `public/` (any authenticated role when auth is enabled, or anyone when auth is disabled) can place and overwrite active content. See "External Integration" for the write path.
- This route bypasses session authentication — it is always accessible.
- Path traversal is detected and blocked at the handler level.
- Directories are rejected with 404.

## File Viewer Behavior for HTML/SVG

| Scope      | Source view | Rendered view button                               | Download button |
| ---------- | ----------- | -------------------------------------------------- | --------------- |
| `public/`  | ✓           | ✓ (opens `/public/...` in new tab)                 | ✓               |
| `private/` | ✓           | ✓ (opens sandboxed `/file/preview/...` in new tab) | ✓               |

- HTML/XHTML/SVG files are always shown as source (text) in the viewer, regardless of scope.
- The rendered view button opens a new tab. `public/` files are served for real at `/public/...`; private files go through `GET /file/preview/...`, which adds a sandbox CSP because private content must not run with the app origin.
- Path segments are percent-encoded in the generated URLs (supports spaces, Japanese characters, `#`, `?`, etc.).

## File Viewer Behavior for Markdown

| Scope      | Source view / edit | Preview button                           | Download button |
| ---------- | ------------------ | ---------------------------------------- | --------------- |
| `public/`  | ✓                  | ✓ (opens `/file/preview/...` in new tab) | ✓               |
| `private/` | ✓                  | ✓ (opens `/file/preview/...` in new tab) | ✓               |

- Markdown is detected by `text/markdown` / `text/x-markdown` or the extensions `.md`, `.markdown`, `.mdown`, `.mkd`, `.mkdn`. The viewer keeps the text source (and Edit), so the preview is an addition, not a replacement.
- Both scopes use `/file/preview/...` (subject to the normal route authorization), unlike HTML where `public/` is served at `/public/...`.
- The preview is generated by the dependency-free renderer in `src/utils/markdown/` (parse) and `src/components/markdown/` (JSX). Supported: headings, paragraphs, emphasis/strong/strike, code spans, fenced code, ordered/unordered nested lists, task lists, blockquotes, GFM tables, thematic breaks, links, images. No syntax highlighting, math, diagrams, or raw HTML.
- Every text node and attribute goes through JSX escaping. Raw HTML in the source is shown as text, never executed or rendered.
- URLs: relative paths plus `http` / `https` / `mailto` for links; images only from the same origin (relative paths). Anything else stays as literal source text (`.md-literal`). Do not relax this: the preview shares the app origin.
- The standalone document is served with `Content-Security-Policy: default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'`, `X-Content-Type-Options: nosniff` and `Cache-Control: private, no-store`. It deliberately has no `sandbox` directive: the document is generated by us, and an opaque origin would stop authenticated relative images from loading.
- The page is self-contained (inline `<style>`, no HTMX, no Tailwind CDN),
  because its CSP forbids scripts. Keep the styles in
  `src/components/markdown/previewStyles.ts` when adding markup.
- Relative links and images resolve under `/file/preview/...`; relative Markdown links open through the same renderer.
- Files above `MARKDOWN_MAX_LENGTH` (200 KiB) are not parsed; the page falls back to the plain source.
- Files above `MAX_INLINE_TEXT_BYTES` are treated as oversized (see "Large File Preview"); only the head is served so the browser never receives a multi-megabyte document body.

## Large File Preview

The viewer body is delivered inside the HTMX response. Inlining a multi-megabyte
source makes the client parse and lay out one huge text node, which freezes weak
clients before the modal paints. The limits live in
`src/utils/filePreviewLimits.ts`:

- `MAX_INLINE_TEXT_BYTES` (256 KiB) — the largest file the viewer inlines.
- `TEXT_EXCERPT_BYTES` (64 KiB) — the head shown for anything larger.

Behavior above the limit:

- `GET /file` reads through `readTextPreview()` and renders a notice with the
  total size. Edit and Copy are hidden, and `?edit=true` falls back to the
  read-only view, because saving would write the excerpt back over the file.
- `readTextPreview()` reads at most `MAX_INLINE_TEXT_BYTES + 1` bytes and decides
  from that read, not from an earlier `stat()`. Do not reintroduce a size check
  followed by an unbounded `readFile()`: the file can be replaced in between.
  `POST /api/update` renders its htmx response through the same helper.
- Non-active text and Markdown additionally get an "Open full text" link to
  `/file/raw?as=text`. `as=text` forces `text/plain; charset=utf-8`, because
  `.mdown` / `.mkdn` otherwise resolve to `application/octet-stream`, which
  Chromium downloads instead of displaying. Active content (HTML/XHTML/SVG) has no
  such link; `/file/raw` refuses it even with `as=text`, and its whole-file view is
  the existing Preview/public URL button.
- `GET /file/preview/*` applies the same limit to Markdown. An oversized file is
  not parsed and its head is shown as plain source with a download link, since a
  truncated excerpt can end in the middle of a construct.
- `GET /file/raw`, `/file/preview/*` and `/file/download` stay buffered. Do not
  switch them to a web stream: Bun sends that as chunked and drops the explicit
  `Content-Length`, and a file-descriptor stream stays open when Hono discards the
  body of a HEAD response. Buffering also gives each response a consistent
  snapshot when the file is overwritten while it is being served.
- `readTextPreview()` decodes with `ignoreBOM: true`. The editor posts its
  content back on save, so a stripped leading U+FEFF would remove the file's
  UTF-8 BOM.

Image/video/PDF previews already delegate rendering to the browser and are not
truncated.

## Authentication

Authentication is enabled when `AUTH_DIR` is set. Users are stored in `AUTH_DIR/users.json`, and the session signing key is stored in `AUTH_DIR/session-secret`.

### Roles

- `user`: restricted to `UPLOAD_DIR/private/<username>/`. Cannot access other users' directories.
- `admin`: full access to `UPLOAD_DIR` (all scopes and users). Can manage users via `/admin/users`.

### Master Admin

- Username `admin` is the master admin: deletion-protected and role-change-protected.
- Changing `admin`'s own password requires the current password.
- `AUTH_DIR/users.json` must always contain `admin` with `role: "admin"` when non-empty; otherwise startup fails.

### Session Versioning

Users have a `sessionVersion` counter stored in `users.json`. It is embedded in the session cookie. On password change, role change, or role update the counter increments, invalidating all previous sessions for that user.

### User Management GUI

`GET /admin/users` — accessible to admin-role users only. Provides:

- Create user (username, password, role)
- Change role (non-master-admin users)
- Reset password (other users)
- Delete user (non-master-admin users)
- Change own password (requires current password; re-issues session cookie)

Reserved usernames `public` and `private` are rejected by `isValidUsername`.

## Migration Guide (from pre-Issue-#806)

If you have an existing `UPLOAD_DIR` with files at `UPLOAD_DIR/<username>/`, move them:

```bash
mkdir -p UPLOAD_DIR/private
mv UPLOAD_DIR/<username> UPLOAD_DIR/private/<username>
```

API paths also change:

- Old: `GET /api/` → user's root files
- New: `GET /api/private/<username>/` → user's files
- Old: `GET /api/` (admin) → all user dirs
- New: `GET /api/private/` (admin) → all user dirs

## External Integration

Integrating systems publish files through the REST API and read them back from `public/`. The contract below is intentionally generic: do not name specific integrating systems in this document.

No server-side changes are required to add an integrating system. It only needs credentials (when auth is enabled) and its own namespace under `public/`.

### Read (public delivery)

- `GET /public/<path>` — unauthenticated. Serves `UPLOAD_DIR/public/<path>` as-is, including HTML/XHTML/SVG.
- `Content-Type` is inferred from the file extension (`mime-types`). Unknown extensions fall back to `application/octet-stream`.
- Percent-encode each path segment exactly once (`100%.txt` -> `/public/100%25.txt`).
- Directories return 404. Path traversal returns 403, and so does a path with an encoded separator (`%2f`, `%5c`) or a NUL byte. An escape that cannot be decoded (a bare `%`, `%FF`) is taken literally.
- No `Cache-Control` or CORS headers are sent, and `Range` requests are not supported (the whole file is returned).

### Write

1. `POST /login` — only needed when auth is enabled (`AUTH_DIR`). Form fields `username`, `password`, `returnTo`. Success sets the `session` cookie and redirects; a failed login returns 401 with the login page HTML.
2. `POST /api/upload` — multipart with `files` (up to 10) and `path` (virtual path). When `path` is an existing directory or ends with `/`, the uploaded file name is appended; otherwise `path` is used as the destination file path. Parent directories are created automatically, and same-name files are overwritten. Response: `{ success, uploaded: string[], failed: { name, reason }[] }`. `reason` is a fixed message (`mapUploadError`); never put a raw error message in it, because Node includes the absolute server path. Unexpected errors go to the server log.
3. With auth disabled there is no login step: API requests are anonymous and have full write access.

### Health check

- `GET /healthz` — unauthenticated, registered before the auth middleware. Returns `{ "status": "ok" }`, or 503 `{ "status": "unavailable" }` when `public/` or `private/` is not readable, writable, and executable.

### Namespacing and isolation limits

- Give each integrating system a dedicated top-level directory (`public/<namespace>/...`). This is a convention only; nothing enforces it.
- `public/` is world-readable and shared. Any credential with write access to `public/` can overwrite or delete another system's files.
- Per-namespace quotas, rate limiting, and audit trails do not exist, and there is no signed-URL or token mechanism for serving non-public content.
- When auth is enabled, a `user`-role credential can write to `public/` as well as its own `private/<username>/`; only `private/` is role-isolated.

## Important

- Path validation prevents directory traversal. Do not bypass this mechanism.
- Decode a request path exactly once, before validating it: `getRequestPath` for `?path=` (Hono has already decoded the query) and `decodeVirtualPath` for paths in URL segments (`/public/*`, `/file/preview/*`, `GET /api/*`; `c.req.path` keeps some escapes such as `%25` and `%23`).
- If auth is enabled, preserve role-based isolation (`user` scoped to own private dir, `admin` global access).
- Archive downloads use the same path validation and role-based scope rules.
- Runtime and Docker images must provide the `zip` command for `/file/archive`.
- Ensure all tests pass with `bun test` before committing.
- Tests use `createTestApp()` from `tests/helpers/createTestApp.ts` — never import `src/index.tsx` directly in tests.
