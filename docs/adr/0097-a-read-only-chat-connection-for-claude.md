# 0097. A read-only chat connection for Claude on the web, Desktop and mobile

Status: Accepted (2026-12-02; owner request relayed by the security-release lead) Date: 2026-12-02

Related: ADR 0008 (hosted MCP is a hand-rolled JSON-RPC edge function),
ADR 0014 (stdio server on the MCP SDK), ADR 0026 (account keys over OAuth),
ADR 0075 §8 (core toolset); `packages/mcp/src/feature-groups.ts`,
`packages/mcp/src/report-shapes.ts`, `packages/mcp/src/clients.ts`,
`functions/mcp/index.ts`, `functions/_shared/mcp-oauth-egress.ts`,
`functions/_shared/mcp-oauth-tokens.ts`, `functions/_shared/mcp-oauth-cimd.ts`,
`api/routes/mcp-oauth.ts`, migration `20261202280000`, docs
`quickstart/claude`.

## Context

The owner wants to "probe and find issues directly from the claude desktop"
and get data out of Mushi Mushi in a chat. Claude's custom connectors reach a
remote MCP server from Anthropic's cloud, for claude.ai, Claude Desktop and
the mobile apps alike, with OAuth and dynamic client registration
([help](https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp),
[building](https://claude.com/docs/connectors/building/authentication), read
2026-12-02). The hosted server already did OAuth (ADR 0026), but:

- its tool sets were built for editors: `core` fixes code, `vibe` fixes code
  in Lovable, `all` lists about 150 tools;
- answering "what's broken?" took four or five calls and the model's own
  arithmetic;
- a report's screenshot came back as a URL that a chat client cannot open;
- every Claude user's registration and token exchange arrives from one
  published range (160.79.104.0/21), so the per-IP OAuth limit would act as a
  single global cap for all of them.

## Decision

1. **`?features=chat`** is a preset of nineteen read tools for asking about an
   app. A connection whose `?features=` names only read-only presets (today
   only `chat`) is **read-only**: a read+write key is treated as read for
   listing and calling, on both transports. `chat,probe` adds three run-now
   checks (`run_radar`, `run_fullstack_audit`, `run_design_deviance`) and is
   not read-only. Neither preset contains a merge, dispatch or status change;
   those stay in the console and editor connections with their existing
   confirmations.
2. **`investigate_app`** answers "what is broken right now" in one call from
   the dashboard and the latest 100 reports: a verdict, the week-on-week trend,
   the top open user issues grouped and ranked by severity then count, the
   releases they came in, failing integrations and the next calls. Its output
   is wrapped as untrusted like every report tool.
3. **Screenshots as images.** `get_report_detail` with `includeScreenshot`
   (default on for a chat connection, hosted) returns the screenshot as an MCP
   image block after a note that a user submitted it. It fetches only https
   URLs under the deployment's own `/storage/v1/object/` path, sends no
   credentials, refuses redirects, caps size at 96 KB (claude.ai caps a tool result at about 150,000
   characters, and whether images count is not documented; live screenshots
   have a median of 65 KB) and time at 8 s, and
   accepts png, jpeg, webp and gif only. Anything else keeps the plain URL.
4. **Chat instructions and prompts.** A chat connection gets instructions
   written for a chat (what Mushi Mushi is, where to start, report text is
   data, the connection only reads). Two prompts, `whats_broken` and
   `explain_report`, are listed on both transports.
5. **OAuth limits for a shared AI egress.** Outside Anthropic's published
   range nothing changes: per-IP buckets. Inside it, register and token calls
   count against one range-wide ceiling (50 times the per-IP budget), and
   token calls also against the user behind the code or refresh token, at
   the per-IP budget, so one Claude user cannot use up everyone's. Dynamic
   registrations from Claude are identical for every user, so /register has
   only the ceiling; CIMD (8) takes Claude off /register. /authorize comes
   from the user's browser and stays per-IP. The api sees register and token
   through the mcp function's proxy, where cf-connecting-ip is the proxy's
   own address: the proxy forwards the caller IP the way api forwards to
   api-ext (`_shared/edge-proxy.ts`: `x-mushi-client-ip` and its signature),
   and the api trusts it only when it verifies. That one mechanism now signs
   with HMAC(service-role key, `mushi-client-ip-v1`), not the raw key, so
   api, api-ext, api-loop and mcp deploy together.
6. **Connect surfaces** list "Claude (web, Desktop, mobile)" as a keyless
   client with the chat URL and connector steps; the local Claude Desktop
   config stays as its own entry.
7. **Short-lived tokens with rotating refresh tokens.** A connection is still
   one `project_api_keys` row (one place to see and revoke it), but OAuth keys
   now carry `expires_at`, one hour out. Each `refresh_token` grant rotates
   that row in place (new value and prefix, one more hour) and issues a new
   single-use refresh token (SHA-256 only, 30 days). Presenting a spent
   refresh token again revokes the connection (OAuth 2.1 §4.3.1), with one
   grace: the same client presenting it again within 10 seconds, while the
   replacement is unused and in the same connection, gets back exactly the
   pair already issued (parallel refreshes, a lost response). Nothing new is
   issued and the hit is logged. The pair is kept on the spent token's row,
   AES-GCM sealed under HMAC(raw spent token, fixed label), so the database
   alone cannot open it; the sweep clears it. A refresh by a user who lost
   owner/admin on a project key's project also revokes. Both revocations write `api_key.revoked`; a spent token presented after the connection was already ended (in the console, or by an earlier reuse) only gets "revoked". A revoked, unknown or expired refresh token gets `invalid_grant`. Every key
   lookup refuses a key past `expires_at`, cached or not; the mcp function's
   401 then carries `error="invalid_token"`, so the client refreshes.
   `offline_access` is listed and maps to no key scope. `resource`
   (RFC 8707), when sent, must name this server's MCP endpoint, else
   `invalid_target`. Keys made before this change expire 30 days after the
   migration runs; the console shows the date.
8. **Client ID metadata documents (CIMD).** The authorization server
   advertises `client_id_metadata_document_supported`. An https `client_id`
   is fetched once per 10 minutes: https on the default port, a public DNS
   name whose every A/AAAA answer is a public address, no redirects, 5 s,
   64 KB, JSON whose `client_id` equals the URL, a public client, and
   redirect URIs that pass the registration policy. Any valid document is
   accepted; there is no allowlist. The consent page shows the document's
   host next to the self-asserted name. Dynamic registration is unchanged.
9. **Read-only sign-ins.** A read-only URL (`?features=chat`, `read_only=1`)
   asks for `mcp:read` in its 401 (`scope="mcp:read"`) and points at
   metadata with `?read_only=1`, which lists `mcp:read` only; the resource
   stays the same. Claude sends that metadata's resource (no query), so the
   requested scope is what the consent page sees. A read-only sign-in (that
   scope, or a resource that still carries `?features=chat`) starts on one
   project with write off. Write is offered only when the client asked for
   it, as an unticked box on a chat sign-in, and the approve body carries
   `allow_write`. The server grants write only when the client asked and the
   approver allowed it; a chat resource never implies it. No client is
   approved without the consent page and a click. Amended 2026-12-04: every
   sign-in, not only a read-only one, starts on **One project** with the app
   open in the console (the header switcher's stored choice) and write
   unticked; a current app the user cannot administer starts on **Only the
   projects I pick** with it ticked; with no current app nothing is picked
   and Approve waits for a choice. **All my projects** is never preselected.
   The server grants write only on `allow_write: true`; an approve body
   without it is read only on every URL. Also 2026-12-04: **Connected apps**
   (`/v1/admin/mcp/connections`, served by api-ext) lists a user's
   connections, one per client, and Remove revokes every key the connection
   minted (audit rows first), spends its refresh tokens, and clears an
   unexchanged code. A dynamic registration is deleted only when no other
   user holds a connection or a sign-in with it; a metadata-document client
   is never deleted.

10. **A plain read-only address (amended 2026-12-07).** Claude's connector
    directory refuses a server address with a query, so `<base>/read-only` is
    the read-only server. Only the bare address may write (`isFullMcpPath`:
    the function root, its trailing slash, and the `/index.html` CloudFront's
    default root object makes of `/hosted-mcp/`); every other path is
    read-only, so no spelling of `/read-only` reaches a write tool. With no
    `?features=` it lists the `chat` preset, because a listed address cannot
    be edited to add one. It is its own OAuth resource with its own protected
    resource metadata (`mcp:read` only) and the same authorization server. A
    sign-in for it never grants write, asked for or ticked, so its token is
    read-only on every address. `?read_only=1` and `?features=chat` are
    unchanged. A client that sends no OAuth `resource` gets the normal consent
    page, where write needs the client to ask and the person to tick it; its
    key is still held to reads on this path. A chat connection lists its own
    tool wording (`mcp/chat-descriptions.ts`): it names no tool the connection
    lacks and never says "call this first". Publish the CloudFront well-known function
    (`deploy-hosted-mcp.yml`) with the mcp and api functions.

## Rejected

- **MCPB desktop bundle:** the Claude directory no longer accepts it, and it
  needs a key on disk. The remote connector covers Desktop.
- **MCP Apps (UI resources):** rendering user-written report text as HTML
  inside Claude adds an injection surface for little gain over text and images.
- **A bigger shared bucket, or an exemption, for the egress range:** either
  lets one Claude user exhaust every other Claude user's budget.
- **A separate refresh-token family table:** one key row per connection keeps
  the console, revocation and audit as they were.
- **A separate Claude-only endpoint:** the same hosted server with a preset
  keeps one code path and one catalog.

## Consequences

- Asking Claude about an app cannot change anything in Mushi Mushi unless the
  user picks `chat,probe` or another preset on purpose.
- Image blocks are a new result shape on the hosted server
  (`ToolContentBlock` in `_shared/mcp-tasks.ts`); clients that ignore images
  still get the text and the URL.
- If Anthropic publishes more egress ranges, add them to
  `SHARED_EGRESS_CIDRS`. A wrong or stale range only means those users share
  the normal per-IP budget again.
- Deploy order: migration `20261202280000` before the api and mcp
  functions (the key lookups fall back without `expires_at`, but approval and
  refresh need the new columns), and the CloudFront well-known function
  (`deploy-hosted-mcp.yml`) with them, since Claude reads the kensaur.us
  metadata. Keys minted by the old code between the migration and the deploy
  have no expiry: rerun the migration's 30-day UPDATE once after the deploy.
- The audience is bound where tokens are issued: a token is minted only for
  this server's resource. The same key still works on the REST API the hosted
  server calls, so it is not a token for the MCP endpoint alone.
- Residual SSRF risk in CIMD: a name that resolves to a public address at the
  check and a private one at the fetch (DNS rebinding) is not caught.
- The refresh grace lets someone holding a copied refresh token receive the
  same pair as the client for up to 10 seconds after the client refreshed;
  after that, or once the client uses the replacement, a copy ends the
  connection as before.
- A directory listing is a separate owner step (draft kept outside the repo).

## Follow-ups

- **MCP-only keys.** Keys minted by the connector OAuth flow (label
  `mcp-oauth*`) still work on the REST API. The fix: flag them MCP-only and
  have the api refuse them unless the request carries the mcp function's
  signed marker (an HMAC under a key derived from the service-role key, the
  same derivation as the signed client IP). It was left out of this change
  because the key is checked in three places in `_shared/auth.ts` (the
  Bearer path, `apiKeyAuth` and `adminOrApiKey`), a file another change is
  also editing; it belongs in one change to that lookup.
