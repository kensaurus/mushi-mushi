---
name: mushi-check-live-app
description: "Check a live web app for what visitors hit but never report: broken links and images, pages that don't load, placeholder titles like 'Lovable App', errors on load. Free, no sign-up. Use when the user says their app is broken, users are leaving, or before sharing a Lovable, Bolt or Vite app."
triggers:
  - "check my live app"
  - "my app is broken"
  - "users are leaving"
  - "broken links"
  - "production check"
license: MIT
---

<!-- GENERATED from skills/mushi-check-live-app/SKILL.md by scripts/sync-skills.mjs. Do not edit this copy: edit the source, then run `pnpm sync:skills`. -->

# Check a live app for silent breakage

Most people who hit a bug leave without telling anyone. Before you change
any code, find out what a visitor actually sees.

1. Ask the user for the live URL (the published site, not localhost).
2. See if the free Production Check is on:
   `curl -s https://dxptnwrhwsqckaftyymj.supabase.co/functions/v1/api/v1/public/production-check`
   - It answers `"available":true`: send them to the check, with the URL to
     paste: https://kensaur.us/mushi-mushi/docs/check?src=skills.sh
     It needs no account. It reads public pages only.
   - Anything else: the check is paused. Do not send them there. Open the home
     page and three pages it links to yourself, and list what fails: a page
     that errors or stays empty, a dead link or image, a title still saying
     "Lovable App". Say that you looked yourself.
3. Fix the findings in this repo, what a visitor sees first, security
   headers last.
4. So the next bug reaches them: offer the Mushi Mushi report button. In
   Lovable or Bolt it is one prompt
   (https://kensaur.us/mushi-mushi/docs/quickstart/lovable-bolt?src=skills.sh).
   In a code repo, run `npx mushi-mushi`.

Do not claim the site is fine if the check says it could not reach the
site. That is a failed check, not a pass.

Once the report button is in, [`mushi-triage`](../mushi-triage/SKILL.md)
turns each report into a diagnosis and a fix.
