# Release kit → lazycow product video: the hand-off contract

Plan 025 P5, [ADR 0074](../adr/0074-security-proof-release-kits-and-store-media.md).
Mushi builds the kit; lazycow renders the video in its own repo, on the
founder's machine, under the founder's Remotion licence. Mushi never renders
video.

**The contract is lazycow's `lazycow.release-kit`, version 1.** Its source of
truth is in lazycow-studio: `docs/product-kit.schema.json` (JSON Schema),
`src/release-kit.ts` (the TypeScript type) and `docs/product-kit.md` (prose and
limits). Mushi keeps verbatim copies:

- `packages/server/supabase/functions/_shared/lazycow-release-kit.ts` (the type)
- `packages/server/src/__tests__/fixtures/lazycow-release-kit.schema.json` (the
  schema; `release-kit.test.ts` validates every exported manifest shape
  against it)

Change it in lazycow first, then copy both files here again.

## 1. Mushi exports the kit

- MCP `export_release_kit({ releaseId, projectId? })` (scope `mcp:write`), or
  `POST /v1/admin/projects/:projectId/releases/:releaseId/kit/export`
  (console JWT or an `mcp:write` key).
- Returns `{ kitUrl, expiresAt, preset, manifest }`. `kitUrl` is a signed
  https link to `manifest.json`, valid 24 hours. `preset` is lazycow's name
  for the kit's preset. An empty kit (no ready screenshot or recording) is a
  422 `KIT_EMPTY`.

## 2. lazycow renders

In the console, **Make a video from this** signs the kit, then **Open in
Lazycow** opens `http://127.0.0.1:4317/#/product?kit=<kitUrl>&preset=<preset>`
in the person's own browser (Lazycow 0.46.0 or later; an older one opens the
page with an empty box, so paste the kit URL). Lazycow fills in the link; it renders nothing
until the person presses its button. Mushi never calls Lazycow. An agent uses
the MCP tool:

```text
make_product_video({ kitUrl, preset, name? })  →  job id;  job_status → the file when done
```

| Mushi kit preset | lazycow preset | Output |
|---|---|---|
| `app_store_preview` | `appstore-iphone` | 886×1920, 15–30 s, ≤ 30 fps |
| `play_promo` | `play-promo` | 1920×1080 (for YouTube, then Play's promo URL) |
| `social_vertical` | `social-9x16` | 1080×1920 |
| `social_square` | `social-1x1` | 1080×1080 |

lazycow also has `appstore-iphone-55` (1080×1920) and `appstore-ipad`
(1200×1600); pass one of those by hand for those devices.

App Store presets show only full-screen app captures (App Review Guideline
2.3.4): no device frame and no "before" screen. For them the kit's `after`
screens and recordings matter; `before` feeds the social and Play cuts.

## What Mushi puts in the manifest

| lazycow field | From |
|---|---|
| `schema`, `version` | `"lazycow.release-kit"`, `1` |
| `app.name`, `app.stores` | the project name (≤ 60); `app-store` / `google-play` for each store connector bound to the app |
| `release` | `version` (≤ 24), `date` (published day), `title` (≤ 80) |
| `brand.colors` | `primary` and `accent` from the widget accent (`sdk_widget_accent`); `background` / `text` from the widget theme when it is light or dark; kit overrides win |
| `brand.logo` | the kit's https logo URL, when set |
| `screens[]` (≤ 24) | one per "after" screenshot, paired with its "before" by surface and viewport. `id` from the surface (unique, `^[a-z0-9][a-z0-9-]{0,39}$`), `surface` a short name from the path (`/` → Home), `viewport` from the measured image size (scaled into 100–8000) with `device` from its shape and `platform` |
| `recordings[]` (≤ 8) | Playwright clips (WebM) and device recordings; never the rendered product video |
| `changelog[]` (≤ 30 × 140) | the kit's changelog lines |
| `expiresAt` | when every signed link stops working |
| `source` | `{ name: "Mushi Mushi" }` |

**Every asset is `{ url, type, bytes, sha256 }` with its own absolute signed
https URL.** A relative URL would not inherit the manifest link's signature.
lazycow checks `bytes` and `sha256` after download.

Mushi's own fields ride along under `mushi` (lazycow ignores unknown fields):
`kitId`, `release` (with `commitSha`), the preset's output spec, per-asset
store checks, the release's Security proof (`{ state, headline }`; a video may
say "Security proof" only when `state === "proven"`, ADR 0074), and
`handoff: { tool: "make_product_video", args: { kitUrl, preset }, returnTo }`.

## 3. The finished file comes back

**Lazycow does not send it back by itself.** The person uploads the MP4 on the
kit, or an agent makes these calls:

1. `POST {MUSHI_API_ENDPOINT}{mushi.handoff.returnTo}` (that is
   `/v1/admin/projects/:projectId/releases/:releaseId/kit/uploads`) with an
   `mcp:write` key and
   `{ files: [{ name, kind: "product_video", mime: "video/mp4", bytes, source: "lazycow", durationMs, fps, codec: "h264", width, height, label: preset }] }`.
2. `PUT` the file to the returned `signedUrl` with `Content-Type: video/mp4`.
3. `POST …/kit/assets/:assetId/finalize` with `{ sha256 }`.

The file is then on the kit with the App Store preview checks shown, and can
go to the App Store through an approved `upload_app_preview` request
(`request_store_media_upload`). For Google Play, lazycow publishes to YouTube
(`publish_reel`, approval first) and the founder asks for `set_promo_video`
with that URL.

## Limits

- At most 12 videos per kit. A clip or device recording is at most the app's
  `release_kit_clip_max_mb` (default 25 MB); the rendered product video at most 100 MB.
- Social posting stays in lazycow, approval first. Mushi never posts.

## Videos in the console

A finished video does not need a release. Lazycow sends it to the app, and it
plays under **What went live → App videos** (`/releases?view=videos`). Auth is the
same as the kit uploads: a console JWT or an API key in the `X-Mushi-Api-Key`
header. The key holds `videos:write` (every route below), or `mcp:read` for the
reads and `mcp:write` for the rest. Call from Lazycow's own process, never from
its web page: a request with an `Origin`, `Referer` or `Sec-Fetch-Site` header
is refused (403). Answers are `{ ok: true, data }`, or
`{ ok: false, error: { code, message } }`.

**All apps at once.** **Connect Mushi** in Lazycow (0.50.0 or later) starts a
device sign-in, so nobody copies a code:

1. `POST /v1/cli/auth/device/start` with `{ client: "lazycow" }` answers
   `{ device_code, user_code, verification_uri, client: "lazycow", expires_in, interval }`.
   Stop when `client` is missing: that server is older and would give the
   command line's sign-in.
2. The person opens `verification_uri`, checks that both show the same code and
   presses **Approve Lazycow**.
3. `POST /v1/cli/auth/device/token` with `{ device_code }`, every `interval`
   seconds, answers `{ error: "authorization_pending" }` until then, and
   `{ cli_token }` after.
4. With `Authorization: Bearer <cli_token>`: `GET /v1/cli/projects` lists the
   projects the person owns or manages, and
   `POST /v1/cli/projects/:id/keys` answers `{ key, scopes: ["videos:write"], view }`,
   the same key as below. The token opens nothing else and ends after ten minutes.

**The connect code.** For one app: **Connect Lazycow** in that view makes a key named
"Lazycow videos" with the scope `videos:write` for this one app, and shows one
code, once: the text `mushi1.` followed by base64url (no padding) of the UTF-8
JSON

```json
{ "api": "https://…/functions/v1/api", "project": "<uuid>", "name": "<project name>", "key": "<the key>", "view": "<console address of this app's App videos>" }
```

The person pastes it into Lazycow, which then calls
`${api}/v1/admin/projects/${project}/videos`. A revoked key answers 401
`INVALID_API_KEY`: ask for a new code. Built in
`apps/admin/src/lib/lazycowConnect.ts`.

**A file with no connection.** **Add a video file** in the same view makes the
same calls with `source: "upload"`.

1. `POST /v1/admin/projects/:id/videos` with
   `{ title, app, format: "tall" | "wide" | "square" | "store", file: { name, mime: "video/mp4", bytes, sha256, width, height, durationMs }, source: "lazycow" | "upload", ref, take? }`
   → `{ video, upload: { url, method: "PUT", headers } }` (201). `ref` groups
   the takes of one video (`cheezu/social-9x16`). When the app already has this
   file (same `sha256`), `upload` is `null` (200) and there is nothing more to do.
2. `PUT` the file to `upload.url` with `upload.headers`.
3. `POST /v1/admin/projects/:id/videos/:vid/finalize` (no body) → `{ video }`.
   Mushi checks the stored file's size and hash; a mismatch is 409
   `ASSET_REFUSED`, the file is removed, and step 1 gives a new URL.

`GET /v1/admin/projects/:id/videos` → `{ videos }`, newest first, each with a
`url` signed for one hour. `DELETE /v1/admin/projects/:id/videos/:vid` removes
the file and its row.

Limits: 100 MB and 2 minutes a video, title 120 characters, app 80, `ref` 120,
and 60 videos an app (400 `TOO_MANY` says to delete one). An upload that is not
finished within a day is cleared when the next one starts.

### Voices to compare

Lazycow can send the same line of a video read by several voices. The person
plays them under **Compare voices** beside that video and picks one; Lazycow
reads the pick and uses it when it makes the video again. Mushi makes no audio.
Same key, same answers as above.

1. `PUT /v1/admin/projects/:id/videos/voices` with
   `{ ref, app, lang: "ja" | "en", line, current, options: [{ id, name, group, paid, audio }] }`
   → `{ voices: { ref, count, updatedAt } }`. `ref` is the video's own `ref`,
   `current` the id of the voice it has now (or `null`), `group` the engine's
   name, `audio` an MP3 in base64 (no `data:` prefix). The set replaces the one
   before it for this `ref` and clears its pick.
2. `GET /v1/admin/projects/:id/videos/voices/picks` →
   `{ picks: [{ ref, pick, pickedAt, updatedAt }] }`: every set of the app, no
   audio. `pick` is `null` until someone picks.

The console reads `GET …/videos/voices?ref=…` (`{ voices }` with the audio and
the pick, or `null`) and saves with `POST …/videos/voices/pick`
`{ ref, id }` → `{ ref, pick, pickedAt }`; `id: null` clears it. An `id` that is
not in the set is 400, a `ref` with no set 404.

Limits: 2 to 16 voices with their own ids, 90,000 bytes an MP3, `line` 300
characters, `id` 300, `name` 80, `group` 60, a body of 2.5 MB (413), and sets
for 60 videos an app. At 60, the oldest set whose video is gone makes room;
with none, 400 `TOO_MANY`. A server without the table answers 409
`MIGRATION_PENDING`.
