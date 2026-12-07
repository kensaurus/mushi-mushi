# Packet: Claude Connectors Directory (remote MCP server)

**Status:** ready to submit once the read-only address is live (run
`node scripts/verify-hosted-mcp.mjs --read-only`; before that deploy the address
still acts as the full server) and the reviewer test account below exists.
**Owner time:** about 10 minutes to make the test account, then about 15 minutes
in the portal.
**Tag:** `claude.connectors`

## Where to submit

- **URL:** https://claude.ai/directory/manage, then **Submit new**, then
  **MCP connector**.
- **Who:** any paid Claude plan. On a Team or Enterprise org, an Owner submits.
- **Default listing:** "Community". Anthropic may move a connector to
  "Verified" on its own; there is no way to apply.
- **Escalations:** `mcp-review@anthropic.com`.

Sources, all accessed 2026-11-11 through Firecrawl (cache from 11-10):

- https://claude.com/docs/connectors/building/submission
- https://claude.com/docs/connectors/building/review-criteria
- https://support.claude.com/en/articles/13145358-anthropic-software-directory-policy
- https://support.claude.com/en/articles/11175166 (the user-side custom-connector flow)

## Which URL to submit

Submit `https://kensaur.us/mushi-mushi/hosted-mcp/read-only`.

- **No query:** the directory refuses a server address with a `?` (ADR 0097,
  point 10), so a `?features=` URL cannot be listed.
- **Read only:** a sign-in for this address can never write, asked for or ticked.

- **Domain:** the review criteria say "the MCP server domain should match your
  service". `kensaur.us` serves the docs and the console. The raw
  `*.supabase.co` URL does not, and its OAuth sign-in 404s.
- **Auth:** Policy 5D requires OAuth 2.0 for authenticated remote servers. The
  `kensaur.us` URL does authorization code with PKCE. Mushi Mushi's own
  troubleshooting table in `apps/docs/content/quickstart/lovable-mcp.mdx` says
  so.
- **Tools:** it lists the 20 chat tools, all read-only
  (`packages/mcp/src/feature-groups.ts`, `PRESET_TOOLS.chat`). A sign-in that
  covers several projects also gets `list_projects` and `get_account_overview`.

## Portal fields

| Step | Field | Value |
|---|---|---|
| 1 Connection | Server URL | `https://kensaur.us/mushi-mushi/hosted-mcp/read-only` |
| | Users connect to different URLs? | **No** (one URL) |
| 2 Tools | synced from the server | Check that each tool (20, or 22 with several projects) shows a title and the read-only hint. `mcp-read-only-path.test.ts` pins that no other kind is listed. |
| 3 Listing | Server name (100 characters max) | `Mushi Mushi` |
| | One-liner (200 characters max) | `Ask what is broken in your live app. Claude reads your users' bug reports and explains the likely cause in plain English. Read only.` (132 characters) |
| | Description (2,000 characters max) | see the block below |
| | Categories (1 to 5) | Developer tools; Debugging. Use the closest labels the portal offers. |
| | Documentation URL | `https://kensaur.us/mushi-mushi/docs/quickstart/claude?src=claude.connectors` |
| | Privacy policy URL | `https://kensaur.us/mushi-mushi/docs/legal/privacy` (HTTP 200 on 2026-11-11) |
| | Support contact | the address on the privacy page, plus `https://github.com/kensaurus/mushi-mushi/issues` |
| | Icon | `https://raw.githubusercontent.com/kensaurus/mushi-mushi/master/packages/brand/src/logo-mark-512.png` (the one in `packages/mcp/server.json`) |
| | URL slug (**permanent once published**) | `mushi-mushi` |
| 4 Use cases | Primary use cases | (1) "What did my users report this week?" (2) "Explain the checkout bug: what did the user see, and what is the likely cause?" (3) "Are bug reports going up since the last release?" |
| | What users need before connecting | A free Mushi Mushi account with one app that has the report button (one script tag) and at least one report. |
| | Reads, writes or both | **Reads.** No write tool is listed or can run on this address. |
| 5 Company | Name / website / contact | Kensaurus 合同会社 / `https://kensaur.us/mushi-mushi` / the address on the privacy page |
| 6 Authentication | Authentication requirement | **Required** |
| | Method | **OAuth** (the server publishes RFC 9728 and RFC 8414 metadata; sign-in opens the Mushi Mushi consent page) |
| | OAuth client ID / secret (optional) | leave empty. The server advertises a `registration_endpoint` (`_shared/mcp-oauth-metadata.ts`), so clients register themselves. |
| 7 Data handling | Your own API, proxied, or third party | **Our own API** |
| | Personal health data | **No** |
| | Sponsored content | **No** |
| 8 Test & launch | Test-account access | see "Reviewer test account" below |
| | Ran every tool in MCP Inspector or as a custom connector | do this before ticking: add the URL as a custom connector in Claude (Customize, Connectors, "+ Add", "Add custom connector") and run every tool |
| 9 Compliance | seven policy acknowledgements | read all seven, then tick them |
| 10 Review and submit | | |

**Description** (paste as is; about 1,000 characters):

```text
Mushi Mushi is the bug button for apps built with AI (Lovable, Bolt, Cursor, Claude Code).

Your app's users tap a small "Report a problem" button. Mushi Mushi turns each report into a plain-English explanation: what broke, how serious it is, and the likely cause. It is an AI's reading, so check it before you change code.

With this connector, Claude can:
- list what your users reported, newest or most urgent first;
- open one report: what the person saw, the page, logs and screenshot;
- pull the fix context: the likely cause, the files involved and a fix prompt;
- tell you whether reports are going up, and since which release.

This connector only reads. It cannot change a report, message anyone or touch your code.

Sign-in uses OAuth. You choose which apps Claude may see, and you can revoke access at any time in the Mushi Mushi console.

Free for three apps and 300 diagnoses a month, no card. Open source: https://github.com/kensaurus/mushi-mushi
```

## Reviewer test account (owner, about 10 minutes)

The policy asks for "a standard testing account with sample data" (3D) and "at
least three working examples of prompts" (3E). Use the seeded demo project
rather than a real app:

1. Create a fresh account for the reviewer with a mailbox you control. Do not
   reuse the owner account.
2. Give it access to a copy of the sample reports. `scripts/marketing/seed-demo.mjs`
   seeds 5 classified reports into a project. Run it against a new project the
   test account owns, so the reviewer never sees the owner's real apps.
3. Paste the login and these three prompts into step 8:
   - "Using Mushi Mushi, what did my users report this week?"
   - "Get the fix context for the checkout report."
   - "Show me the worst open report: what did the user see, and is anyone else hitting it?"

## Review criteria and how Mushi Mushi meets them

| Criterion (quoted) | State |
|---|---|
| "remote at an `https://` URL" | yes |
| "OAuth 2.0 if your tools act on a user's account" | yes, on the `kensaur.us` URL |
| "Every tool has a `title` and a `readOnlyHint` or `destructiveHint` annotation" | confirm in step 2; a test pins `readOnlyHint` on every tool this address lists |
| read and write are separate tools (no catch-all `api_request`) | yes; this address has read tools only |
| tool names 64 characters or fewer | yes (the longest is 26) |
| "clear, accessible privacy policy link" | `/docs/legal/privacy`. The page says it describes current practice and is "not a finished legal document". **Owner decision:** whether to submit before that review |
| public documentation by the publish date | `/docs/quickstart/claude` |

## After submitting

- Review time "varies with queue volume".
- **Success metric:** listing live (yes or no). Then connector setups: rows
  where the OAuth consent created a key labelled for Claude, and
  `src=claude.connectors` on the docs link.
- **Kill switch:** none needed after the one sitting. If review asks for more
  than 2 hours of fixes, park it until there are live installs.
