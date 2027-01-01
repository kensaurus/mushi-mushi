<!-- SPDX-License-Identifier: CC-BY-4.0 -->
# 0159. A small companion on the phone: web first, the stores later

Status: **Accepted by the owner in its direction**, 24 December 2026, after seeing the pictures: "this is good concept -
continue brushing up - i already have app store and google play where you can publish and release." Still open: counting
opened notices, and our server sending notices for other servers. Each release to a store needs its own yes.
Date: 2026-12-24
Changes, on phones only: ADR [0069](0069-builder-console-is-the-fix-loop.md) and ADR
[0075](0075-sell-the-diagnosis-three-rings-diagnose-only-by-default.md) §4 (which button comes first). Builds on ADR
[0158](0158-on-a-phone-the-console-is-edge-to-edge.md) §6 and ADR
[0012](0012-web-push-via-pushforge-with-an-endpoint-allowlist.md).
Serves promise: N5 (ADR [0131](0131-the-experience-promise-and-seven-promises.md))

## Context

A bug can wait for a decision while its owner is away from the desk. The console can be put on a phone's home screen,
send notices and take voice reports, but hardly anybody can use that today. The reason is ours: a notice about a fix
goes out only if the fix was started by voice, the switch is hidden, and a self-hosted kit can't send any. The
measurements are in the plan, [`console-on-the-phone.md`](../execplans/console-on-the-phone.md).

## Decision

1. **A companion with four jobs**: a notice when something needs you, one bug at a time, a decision with the thumb, a
   report by voice or screenshot. Setup, billing and security settings stay on the website.
2. **The home-screen version comes first.** It works for every self-hosted server, with its own keys, without a store
   and without us. It gets good before anything native is started.
3. **Notices follow the bug.** Three kinds, one for each decision: a serious bug we can explain, a fix that is ready, a
   fix that is stuck. Only to people who may decide, grouped, with quiet hours, each with its own switch. A tap opens
   that bug. For the first kind the rule of "Needs you" changes, on every screen: a serious bug with a diagnosis
   (critical or high, reported by a person) joins it, so there is still one rule and one number. The lead agent decided
   that on 2026-12-24, on the owner's behalf; the owner can reverse it. Amended 2027-01-01, decided the same way: a bug
   joins "Needs you" too when Mushi has stopped trying to fix it. Its pull request was closed and both automatic tries are
   used up, or three days passed since the close with no new one. Nothing would move such a bug again, and "Nothing needs you" was said
   beside it. A bug nobody has tried, or one in a worker's queue, stays out. Its notice is "a fix that is stuck".
   Accepted by Kenji 2027-01-01: somebody who set up no device and no team channel for any of their apps hears by mail.
   The same three kinds, only to people who may decide, and never to a reporter. At most one mail in 24 hours. None for
   a bug they could see in the console since it needs them, and none for a sample or test bug. The mail quotes a title
   only if the AI wrote it: a reporter's own words could carry a stranger's link. Each mail has a link that stops them
   without signing in; it is the one of the setup mails and stops both. The mails are off until the operator sets
   `needs_you_emails_enabled` to `true` in `mushi_runtime_config`.
4. **On a phone "Fix it" is the first button** and copying the prompt is behind "…". On wide screens copying the prompt
   stays the main way, and also on a phone where GitHub is not connected. "Fix it" still asks before it starts. Merge
   keeps every check and hold it has.
5. **A decision never waits for a connection.** The bug may have changed in the meantime. A report may wait.
6. **Then Capacitor, from the same code.** The native frame may be prepared as soon as notices and the one-bug screen
   work. It goes to a store only after two weeks of use that show what the home-screen version can't do. The screens are
   in the app and are not loaded from a website. The first screen asks for the server's address.
7. **Nothing is bought in the app**, and it shows no prices. You can't sign up in it.
8. **A self-hosted server's bug text never goes through us.** If an operator lets our server send notices to the store
   app, it gets the device's address, the kind of notice and a random number.
9. **Nothing goes to a store without the owner's yes.**

## Consequences

- The same screens serve the browser, the home screen and later the stores.
- A store app is always some days behind the website with new features and has to work with older servers. It needs a
  version check. Small fixes may go out over the air.
- The server has to accept the app's own origin beside the console's address (ADR
  [0091](0091-console-own-origin.md) keeps that list exact).
- **Open:** whether Apple accepts an app without in-app purchase from us. Its rule for free companions does not name
  developer tools.
- Counting opened notices and decisions made on a phone stores something new; that waits for the owner's answer.
- Not tested: anything on a real iPhone.

## Rejected

- **A store app now.** Hardly anybody can use the notices we have today. A store would add rules and versions, and not
  one more reason to use them.
- **The whole console as an app.** Apple refuses repackaged websites, and nobody sets up billing on a phone.
- **React Native, or two native apps.** A second and third set of screens to keep the same.
- **Trusted Web Activity.** Android only and tied to one address, so self-hosters are left out.
- **One notice for each event.** Too many on a busy server; people would switch them all off.
