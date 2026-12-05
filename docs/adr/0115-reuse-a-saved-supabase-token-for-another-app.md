# 0115. Reuse a Supabase token another app in the workspace saved

Status: Accepted (2026-12-05). The owner approved "connect an app without anyone copying a
credential" on 2026-12-05; design and approval were delegated to the lead and its agents.
Date: 2026-12-05

Amends the rule in ADR [0023](0023-ai-keys-can-be-shared-by-every-app-in-an-organization.md) and its 2026-10-10
review that a Supabase access token always stays with one app. Uses the ownership proof of
ADR [0095](0095-security-check-for-supabase-apps.md).

## Context

The security check (ADR 0095) and Supabase-aware diagnoses need a Supabase access token per
app, proven against that app's project ref. Several apps of one team often live in one
Supabase account. Adding the next app meant creating a token in Supabase again, or copying a
saved one out of a password manager: the very copying of credentials we want people to stop
doing. A Supabase token cannot simply become an organization key: each app tests it against
its own ref, so one app's failed test would quarantine it for every app (the reason the
2026-10-10 review kept it per app).

## Decision

Settings › AI keys, Supabase row: **Use the token saved for <app>**. The server copies the
other app's saved token to this app. Nobody sees or types the value.

- Who: an owner or admin of the workspace both apps are in, read fresh from
  `organization_members` (not the legacy `projects.owner_id` fallback). Both apps must be in
  the same workspace; a key of an app elsewhere reads as not found. Console session only; an
  API key (CLI, MCP) is refused.
- Which token: the other app's own Supabase key (not shared), switched on, last test passed,
  not expired.
- Proof first: `select 1` through the Management API's read-only query on THIS app's project
  ref, with that token. Nothing is stored unless it succeeds; a refusal says the token cannot
  read the project and what to do (add a token that includes it). No ref set: refused before
  the token is read.
- Audit first (ADR 0090): `byok.supabase_token_reused` with both apps, the source key id, its
  hint and the ref, never the value. The key audit log gets "added" and "tested" rows.
- The copy is its own Vault secret and key row (project scope, the source's expiry date, a
  label naming where it came from). Removing or rotating one app's key never breaks the other.
- At most 10 tries an hour per app, so the route cannot map which projects a token reaches.
- The list (GET) shows app names, key names and hints only, to owners and admins.
- The console lists one choice per token (amended 2026-12-05): copies of one token saved under
  several apps share a hint, so they are one line naming every app, and the copy is taken from the
  first. The proof still runs on that key. Live, one token saved under five apps was listed five
  times with the same name and ending.

## Consequences

- Connecting a second app in the same Supabase account is one click when the saved token
  reaches it. A token scoped to other projects is refused with the reason; the person then
  creates one that includes this project, as before.
- Two rows now hold the same token. Rotating it in Supabase means updating both apps; each
  app's own test shows when its copy stops working.
- Rejected: sharing one Vault secret between rows (deleting one app's key would break the
  other); an organization-scope Supabase key (one failed test quarantines it everywhere);
  returning the value to the browser to re-submit (the value would pass through a person's
  screen and clipboard).
