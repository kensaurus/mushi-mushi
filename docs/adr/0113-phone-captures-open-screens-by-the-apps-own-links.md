# 0113. A phone capture opens screens by the app's own links when it has no web view

Status: Accepted 2026-12-04 (delegated by the owner). Amends
[0079](0079-screens-captures-run-on-your-own-computer.md) (how the worker walks
the screens) and supersedes its rule that an app with no web view gets only
its launch screen unless its repo has a Maestro flow.
Date: 2026-12-04

Related:
- CLI: `packages/cli/src/worker/capture-routes.ts` (scheme, link, routes, a
  screen's words), `capture-links.ts` (the walk), `capture.ts` (wiring).
- mushi-ux: `upload.ts` (`not-checked.txt`, `NOT_CHECKED_NOTE`).
- Server: `_shared/ux-captures.ts` (`UX_NOT_CHECKED_NOTE`),
  `api/routes/ux-scorecard.ts` (`unscored[].notChecked`).
- Console: `ScreensMap.tsx` (Not checked), `uxScorecard.ts` (`pagesKnownLine`,
  `notCheckedReason`), `screensProvenance.ts` (`launchOnly`).

## Context

A worker capture (ADR 0079) opens each planned route inside the app's web
view over devtools. An app with no web view (React Native, Flutter, Kotlin,
Swift) had two outcomes: its own Maestro flow, when the repo had one and the
computer had Maestro installed, or the launch screen only. On the live
re-score of 2026-12-04, yen-yen planned 25 screens and took 1 ("no WebView
devtools: only the launch screen is taken"), and hhtp and Solo Boss also held
1 screen each. A score from one screen says nothing about the app, and asking
every app owner to write and keep up a Maestro flow is a step most never take.

Expo Router apps, and React Navigation apps with linking turned on, open any
screen from a link: `<scheme>://<path>`. Android tells what scheme an
installed app answers (`dumpsys package <app>`). The routes come from Mushi's
plan (the screens people opened, from the SDK) and, in an Expo Router app,
from the files of its `app/` folder in the lane's clone.

## Decision

1. **Links first, for an app with no web view.** After launch, the worker
   reads the schemes the installed app answers and picks the app's own: not
   Expo's development launcher (`exp+…`), not a sign-in return address
   (`com.googleusercontent.apps.…`, `fb…`, `msauth…`), not the web; the short
   scheme before the package name. Each route then opens with
   `am start -W -a android.intent.action.VIEW -d <scheme>://<path> <app>`,
   waits 4.5 s, and is taken like any screen (two screencaps, the dump).
   A repo's own Maestro flow still wins when it has one: the owner picked
   those screens on purpose. With no scheme, the launch screen only, and the
   console says why (`launchOnly`).
2. **Which routes.** Mushi's plan first, then the routes of an Expo Router
   `app/` folder (`app`, `src/app`, `apps/<name>/app`, `apps/<name>/src/app`:
   the first with a `_layout` file), up to 25, one per address. Groups such as
   `(tabs)` are not part of the address. Layouts, special files (`+not-found`,
   `+html`, `+api`), web-only files, tests and routes with a variable part
   (`[id]`, `[...rest]`) are left out: a variable route has no address
   without real data. Only file names are read, never their contents.
3. **Only plain characters reach the device.** `am start` runs in the
   device's shell, and a planned route can come from a page view an app
   user sent. The scheme must be `[a-z][a-z0-9+.-]*` and each route segment
   `[A-Za-z0-9._~-]`; any other route is never opened.
4. **Gated screens are marked "Not checked", never scored as the gate.** A
   screen that shows the same words as one already taken (the app's own
   nodes in the dump, never the status bar) is a link that opened as
   another screen, usually a sign-in or onboarding gate. The worker keeps its
   picture and writes `not-checked.txt` with the screen it showed;
   `mushi-ux upload` sends the picture, never scores it, and closes it with
   the note `Not checked: <why>`. The Screens page shows it as **Not checked**
   with the reason, and the check line counts it ("12 of 53 screens · 3 not
   checked"). The typical score and Fix these first leave it out.
5. **No native sign-in.** ADR 0110's test account signs in through a web
   password form in the worker's browser. A native app has no form the
   worker can find without app-specific steps, so a sign-in-gated screen is
   marked Not checked rather than guessed at. An app that wants those screens
   can still add a Maestro flow that signs in with a test account.

## Consequences

- yen-yen and hhtp (Expo Router) get their screens on the next capture with
  the new CLI; Solo Boss (Capacitor) keeps the web view path, and its single
  screen stays until its SDK reports screen visits.
- An app that redirects every link to onboarding on a fresh install shows
  those screens as Not checked, with the reason, instead of 25 copies of the
  onboarding screen with scores.
- Workers on CLI 0.44 or older keep the launch-only path; the console's
  launch-only line tells the person to run the newest mushi.
- A route that needs data (`/transaction/[id]`) is not captured. Rejected:
  making up ids, which would capture an error screen.
- Rejected: requiring a Maestro flow (most owners never write one); tapping
  through the app at random (screens differ run to run, and taps can buy or
  delete); reading the app's code for its links (the installed app's
  intent filters are the truth).
