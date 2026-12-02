# 0097. A read-only chat connection for Claude on the web, Desktop and mobile

Status: Accepted (2026-12-02; owner request relayed by the security-release lead) Date: 2026-12-02

Related: ADR 0008 (hosted MCP is a hand-rolled JSON-RPC edge function),
ADR 0014 (stdio server on the MCP SDK), ADR 0026 (account keys over OAuth),
ADR 0075 §8 (core toolset); `packages/mcp/src/feature-groups.ts`,
`packages/mcp/src/report-shapes.ts`, `packages/mcp/src/clients.ts`,
`functions/mcp/index.ts`, `functions/_shared/mcp-oauth-egress.ts`,
`api/routes/mcp-oauth.ts`, docs `quickstart/claude`.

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

1. **`?features=chat`** is a preset of seventeen read tools for asking about an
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
5. **OAuth budget for a shared AI egress.** Register, authorize and token
   calls from Anthropic's published range use their own bucket at 25 times
   the per-IP budget. The IP is the one `extractClientIp` already trusts
   (cf-connecting-ip, else the rightmost X-Forwarded-For hop), so a caller
   cannot move itself into that bucket. Every other caller is unchanged.
6. **Connect surfaces** list "Claude (web, Desktop, mobile)" as a keyless
   client with the chat URL and connector steps; the local Claude Desktop
   config stays as its own entry.

## Rejected

- **MCPB desktop bundle:** the Claude directory no longer accepts it, and it
  needs a key on disk. The remote connector covers Desktop.
- **MCP Apps (UI resources):** rendering user-written report text as HTML
  inside Claude adds an injection surface for little gain over text and images.
- **Client ID metadata documents (CIMD):** fetching a client-chosen URL from
  the authorization server is a request-forgery surface; Claude falls back to
  dynamic registration, which already works.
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
- A directory listing is a separate owner step (draft kept outside the repo).
