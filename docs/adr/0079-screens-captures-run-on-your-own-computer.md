# 0079. Screens captures of a phone app run on your own computer, not a GitHub emulator

Status: Accepted 2026-12-01 at the owner's request ("why cant you do it on
overseas PC, or robustly … complete everything"). Amends
[0073](0073-native-ux-captures-and-project-personas.md), which said Mushi never
drives a device: a computer of the person's now does, through the local worker
([0048](0048-local-workers.md)), the way it already runs first-time user tests
([0053](0053-fresh-eyes-runs-may-sign-up.md) amendment).
Date: 2026-12-01

Related:
- Workflow template: `packages/server/supabase/functions/_shared/ux-capture-workflow.ts`
  (build only, `mushi-debug-apk` artifact, "build ready" step; marker line
  `# mushi-screens: v2`).
- Server: `_shared/screens-capture-queue.ts` (rules), `_shared/screens-capture-io.ts`
  (queue, expiry, the worker key's run), `_shared/screens-capture-github.ts`
  (repo access, artifact lookup, download address), `api/routes/ux-capture-setup.ts`
  (Capture now, the card's state), `api/routes/ux-capture-build.ts` (build ready),
  `api/routes/work-capture.ts` (the claim), `api/routes/work.ts`.
- Migration `20261201200000_worker_screens_capture.sql`.
- CLI: `packages/cli/src/worker/capture*.ts`, `daemon.ts`, `protocol.ts`.
- Console: `apps/admin/src/components/screens/ScreensAutoCapture.tsx`.
- Operator doc: `docs/operators/local-workers.md` ("Screens captures").

## Context

Screens' "Capture now" for a phone app fired a workflow in the app's repo that
built the debug APK and booted an Android emulator with
`reactivecircus/android-emulator-runner`. On the owner's own runners it could
never work, measured 2026-12-01:

- The kci Linux runners are WSL containers on the overseas PC. They have no
  `/dev/kvm`, and the guest has no SVM flag. Turning nested virtualisation on
  needs `wsl --shutdown`, which stops kci and every CI job with it.
- `android-emulator-runner` supports Linux and macOS runners only, and needs
  KVM on Linux. A Windows runner is not an option.
- A GitHub-hosted runner with KVM bills per minute; the owner's CI rule is that
  every Linux job runs on his own runners (`vars.LINUX_RUNNER`).
- A self-hosted runner on the owner's Windows desktop would execute the app
  repo's workflow code on his own machine. GitHub's guidance is not to do that
  for repos whose workflows others can change
  ([Secure use reference](https://docs.github.com/en/actions/reference/security/secure-use)).

Meanwhile the owner's worker host `k` (the overseas PC's Windows side, signed-in
session) has the Android SDK, three AVDs and the GPU, and a capture by hand
there worked: the AVD, `adb install`, `pm clear`, launch, routes opened in the
WebView over devtools, a settle wait, two screencaps with the first thrown away,
25 screens uploaded and scored.

## Decision

1. **GitHub only builds.** The Android job of the capture workflow builds the
   debug APK as before (Capacitor apps included), uploads it as the
   `mushi-debug-apk` artifact (kept 3 days) and posts "build ready" to Mushi
   with the repo's existing `MUSHI_API_KEY`. No emulator step. The Mushi run id
   reaches that step through `env:` and is checked there. The iOS job is
   unchanged (a macOS runner, only when asked).
2. **Capture now queues a capture for a computer of the person's.** When a
   non-revoked worker host with a lane on the app takes `screens_capture` and
   is online, the console queues one `ux_runs` row (kind scorecard, platform
   android, capture source adb, status queued, plan and build in
   `current_progress { kind: 'worker_capture' }`), reserves its AI budget first
   (as the upload path does), then dispatches the build with that run id.
   One open capture per app (a partial unique index): a second press answers
   the open one. With no such computer it dispatches as before and says, in
   one line, what is missing.
3. **The server, not the computer, talks to GitHub.** "Build ready" is checked
   with Mushi's own GitHub access: the workflow run is in the app's repo, it is
   `mushi-screens.yml`, and the artifact of that fixed name is there. The
   artifact's download address lasts about a minute, so it is resolved at each
   claim (and again on `POST /v1/worker/claims/:id/apk`), never stored.
4. **A claim kind `capture`**, offered only to a daemon whose `takes` has
   `screens_capture` (it found adb and an emulator it can start). It carries
   the run id, the app id, the address and the screens: the launch screen and
   the routes the app's visitors opened most in 7 days (the website check's
   ranking), without the web build's base path, at most 25.
5. **The worker key reaches only its claim's run.** A `worker:run` key may
   `POST /v1/ux/captures` (bound to its active capture claim, no run id needed)
   and sync, upload and score that run through the scorecard routes; never
   file reports, never another run.
6. **Every way a capture ends says why** and gives its unused budget back: no
   build in 90 minutes, a ready build not taken in 3 hours, the lease running
   out, or the worker's own outcome (machine problems are infra; an APK that
   will not install or start, or a refused upload, is not).
7. **On the computer**, the daemon takes a booted emulator or starts the
   configured AVD (or a Windows scheduled task, for the GPU in the signed-in
   session), waits while another capture or a tool's lock file holds it, and
   stops an emulator it started. It never prints the build address, a key or a
   process command line.

## Consequences

- One click works with no GitHub emulator runner and no extra Actions minutes:
  the build job is the only billed part, on the owner's own runner.
- Each app's repo needs the new workflow once. A repo with the old one is
  told so on the card, and "Set it up for me" opens the update pull request
  with the app id the first one used. Capture now never runs the old emulator
  job for a computer.
- The person's computer must be on with the worker running. The card says
  which computer captures, or the one thing missing ("Your worker needs
  Android Studio's emulator", "No worker for this app").
- A shared emulator is shared: `pm clear` resets the app under test. Point
  `capture.busyFile` at another tool's lock to keep captures off a device in use.

## Rejected

- **Nested virtualisation in the kci WSL distro:** needs `wsl --shutdown`,
  which stops kci, and changes the CI isolation the owner set up.
- **A GitHub-hosted runner with KVM:** bills minutes against the owner's
  "own runners only" rule, for every capture.
- **A self-hosted Actions runner on the owner's desktop:** runs repo workflow
  code on his machine.
- **The computer downloading the artifact with a GitHub token:** it would need
  a token with Actions read on every app's repo; the server already has one.
