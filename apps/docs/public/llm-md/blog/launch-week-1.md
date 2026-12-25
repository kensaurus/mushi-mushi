# Launch Week 1 — five features, five days

Source: https://kensaur.us/mushi-mushi/docs/blog/launch-week-1

---
title: "Launch Week 1 — five features, five days"
description: The five features Mushi Mushi shipped in June 2026, one a day, from MCP install to CLI browser sign-in. The public launch posts it promised did not go out.
date: 2026-06-17
---

# Launch Week 1 — five features, five days

*Jun 17, 2026 · Kenji Sakuramoto*

---

  **Correction, 2026-09-21.** The five features below shipped. The public
  posts this article promised (Show HN, Product Hunt, Reddit, a Friday retro)
  never went out, and the GitHub OAuth provider stayed switched off in
  production until September. The post is kept as written; the current launch
  plan and its gate are on the [launch page](/launch-week), and the numbers
  are in [9 signups in 5 months](/blog/nine-signups-what-the-data-said).
  Correction, 2026-10-29: the Friday item named `mushimushi.dev`, a domain this
  project never owned. `mushi login` opens the console at
  `mushi.kensaur.us` and you approve a code there; no key paste.

Mushi Mushi has been shipping quietly for a year. This week we stop doing that.

Five real features, five days, all announced publicly. The model is Supabase's Launch Week — not a PR stunt, just a concentrated shipping cadence with enough momentum for the GitHub Trending algorithm to notice.

## The five

**Monday — open-source relicense.** The server goes from BSL "source-available" to true OSI open source under **AGPLv3**. [Read the post →](/blog/agplv3-relicense)

**Tuesday — One-click MCP install.** `mushi setup` writes `.cursor/mcp.json` (or `.claude/`, `.continue/`, or Zed's `settings.json`) in one command. No UUID paste.

```bash
mushi setup               # wires Cursor by default
mushi setup --ide claude  # wires Claude Code
mushi setup --ide zed     # wires Zed
```

**Wednesday — Zero-config SDK init.** `<MushiProvider>` needs no props if `NEXT_PUBLIC_MUSHI_*` or `VITE_MUSHI_*` are in your `.env`. (React Native and Expo still take them as props.) The snippet in the wizard now reads exactly what was written to the file.

```tsx
// Before: <MushiProvider config={{ projectId: '...', apiKey: '...' }}>
// After:  <MushiProvider>  ← reads from env automatically
```

**Thursday — GitHub OAuth + onboarding.** Signup with one GitHub click. New users land on `/onboarding` instead of an empty dashboard. Self-hosters get `MUSHI_INIT_*` env vars for headless bootstrapping.

**Friday — `mushi login`.** The CLI now opens the console in your browser, waits for you to approve the sign-in there, and verifies it. No more copying Project UUIDs from the dashboard.

```bash
mushi login   # opens browser → approve → verified
```

## Why now

The install path had two activation-blocking bugs:
1. The "Add to Cursor" button on `/connect` was 404ing against a non-existent endpoint.
2. The CLI wizard's printed snippet used hardcoded literal keys instead of `process.env.*` — paste it and it broke.

Both are fixed. Launch Week is the announcement.

## Numbers on Friday

Friday's retro post will include: GitHub stars gained during the week, new signups, reports captured, and one honest "this didn't go as planned" item. No rounding. No "we're thrilled with the response."

---

*Follow along on [Bluesky →](https://bsky.app/profile/kensaur.us)*
