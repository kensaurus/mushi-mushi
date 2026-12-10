# 0110. Screens checks signed-in pages on your own computer, never through the website check

Status: Accepted 2026-12-04. Amends [0079](0079-screens-captures-run-on-your-own-computer.md)
(the worker capture gains a web kind) and uses the test-account grant of
[0073](0073-native-ux-captures-and-project-personas.md).
Date: 2026-12-04

Related:
- Server: `_shared/screens-capture-queue.ts` (web progress, claim target, take),
  `_shared/screens-capture-plan.ts` (`queueWebCapture`), `_shared/screens-capture-io.ts`,
  `api/routes/ux-capture-signed-in.ts` (the card's GET and POST),
  `api/routes/work-capture.ts` and `work-fresh-eyes.ts` (`webCaptureAccount`), `_shared/ux-site-check.ts`.
- CLI: `packages/cli/src/worker/web-capture.ts`, `capture-protocol.ts` (`WebCaptureTarget`), `daemon.ts`.
- mushi-ux: `capture --request-stdin --out <dir>` (`capture-signed-in.ts`, `sign-in.ts`).
- Console: `components/screens/ScreensSignedInCheck.tsx` on Screens, Add screens.
- Migration `20261204600000_worker_screens_web.sql`.

## Context

"Check my website" (Firecrawl) sees an app signed out. An app whose pages sit
behind a sign-in, such as a console or a dashboard, could only be re-checked
with a capture script run by hand and a folder upload. The live walk of
2026-12-04 hit this on the Mushi console itself: its only check was 13 days
old, and the console offered no way to take a new one. Handing a password to
the hosted crawler would send it to a third party.

## Decision

- **"Check signed-in pages"** on Screens, Add screens: a local worker of the
  person's (ADR 0048) opens the app's saved web address in its own browser,
  signs in with a test account, takes the pages and uploads them into the
  queued run, the same way a phone capture does (ADR 0079).
- **The run** is a queued scorecard row with
  `current_progress { kind: 'worker_capture', platform: 'web', url, viewport, pages }`.
  It falls under the same one-open-capture-per-app index, the same budget
  reservation and expiry, and the same worker-key upload binding. Pages are
  the address plus the routes the app's visitors opened most (SDK page views,
  25 at most).
- **Only a daemon that sends `takes: screens_web`** is offered one (new CHECK
  value). An older daemon would read the claim as a phone app's.
- **The test account** is made at the claim under the first-time user test's
  grant (ADR 0073):
  - the person who pressed the button is an owner or admin, in the console;
  - the app has test accounts on;
  - the claiming computer is theirs;
  - it is within 2 hours.

  The account is sent once, in the claim answer (`Cache-Control: no-store`),
  never stored. Otherwise the pages are taken signed out and the run says why.
- **On the computer**, `mushi-ux capture` reads the account on stdin only and
  gets no Mushi key. It signs in through the app's password form in a
  short-lived browser that may write only to the app and to a password
  token endpoint, then takes every page in a read-only browser. The account
  email is redacted from page facts. `mushi-ux upload --platform web
  --source playwright` then sends the pages with the worker key.
- **The website check never takes sign-in details.** Its request is strict,
  and an address with a user name or password in it is refused with a
  pointer to Check signed-in pages.

## Consequences

- Any app with a saved address, a worker and test accounts can re-score its
  signed-in pages from the console in one press. Without test accounts the
  same press checks them signed out, and the card says why.
- A minted account in Mushi Mushi's own sign-in is made a viewer of the app
  it checks (review r4, live with review r5), so a signed-in check sees that
  app's pages and data, read only; the membership goes with the account.
  Screenshots are not masked, so they show that data. A viewer row reads and
  never writes: the API refuses its non-GET requests and the
  20261216190000 policies refuse its writes in the database. An app's own
  hook decides what its test account sees.
- Sign-in is a password form only. An app that signs in through a third
  party or a magic link fails with "Could not sign in" and the reason; such
  apps keep the folder upload.
- Screenshots are not masked: a page that shows the test account's email
  shows it in the picture.

Rejected:
- Credentials to Firecrawl: a third party would hold them.
- A signed-in browser profile on the worker: it needs the person's own
  profile on disk and conflicts with a running browser. It may be added
  later as an opt-in.

## Amendment 2026-12-04: check again after each deploy

The checks above go stale as the app ships: the live re-score of 2026-12-04
found checks 3 to 13 days old on apps that deploy several times a day.

- **Opt-in per app:** "Check again after each deploy" on the website check
  card. It is off by default, and an owner or admin turns it on
  (`project_settings.screens_recheck_after_deploy`, `screens_recheck_by`,
  migration `20261204610000_screens_recheck_after_deploy.sql`).
- **The signal** is a production deploy Mushi already records
  (`deploy_observations`, `ok`, `environment = production`). Every app of
  the owner reported 6 to 54 in the week before. Mushi releases (none
  published since May on these apps) and the version a site shows (often not
  recorded) were too sparse to rely on.
- **The website check's every-minute tick** looks only at opted-in apps. It
  starts a check when:
  - a deploy is newer than the app's newest check and at least 10 minutes
    old;
  - no check is open;
  - no automatic check ran in the last 24 hours;
  - the person who turned it on is still an owner or admin.
  - the tick has not already tried a start for this deploy. It records the
    time of each try (`screens_recheck_tried_at`) before starting, so a refused
    start (budget spent, no Firecrawl key, no computer) is not retried every
    minute.
- **Same kind as the newest finished check,** so a fuller check is never
  replaced by a thinner one:
  - a website check repeats as a website check, through the same start
    code as a press (address, Firecrawl key, budget);
  - signed-in pages repeat as signed-in pages on a computer that can take
    them now;
  - a folder upload or a phone capture is not repeated, and the toggle
    says why.
- **The run row's detail** starts "After deploy <version or commit>". The
  check line shows it, and the next tick uses it to find the last automatic
  check.
