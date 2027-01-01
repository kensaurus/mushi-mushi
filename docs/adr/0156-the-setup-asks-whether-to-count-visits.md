<!-- SPDX-License-Identifier: CC-BY-4.0 -->
# 0156. The setup asks whether to count visits

Status: Accepted 2026-12-23 by the lead agent, under Kenji's general go-ahead of 2026-12-22. Kenji has not
reviewed it and can reverse it.
Date: 2026-12-24. Amended 2027-01-01 (§4, a run without questions)
Serves promise: N6 (ADR [0131](0131-the-experience-promise-and-seven-promises.md))
Builds on: ADR [0058](0058-one-stop-platform-to-enhance-vibe-coded-apps.md) (`trackSessions: 'on-demand'`)

## Context

The SDK counts visits by default: also for people who never send a report, and also when the app's owner has
never heard of it. The setup only said so in its last line. A default that touches everybody who opens an app is
the owner's to choose, before it is on.

## Decision

1. **The wizard asks once: "Count visits?"** One line says what a yes sends. The answer is typed, so nothing is
   preselected and Enter alone is not an answer.
2. **The answer goes into the app's own code**, next to the project ID, in the snippet of every framework whose SDK
   counts visits. Yes is `trackSessions: true`; no is `trackSessions: 'on-demand'`: nothing is sent until the owner
   starts a recording on the Journeys page. An installed React Native SDK that does not know `'on-demand'` gets
   `false`, because it would read the word as a yes.
3. **Only a new app is asked.** The SDK's default does not change. An app that already has the SDK is not asked and
   not changed. A second run keeps `trackSessions` and `analytics` as they stand in the block it refreshes.
4. **A run without questions (`--yes`, CI) behaves as before** and says at the end that visits are counted and how
   to turn that off. A cancelled question counts as no answer.
5. **React Native gets `'on-demand'`.** It asks the server for the open recording before each new session, not from a
   copy, because an app stays open for days. Settings it can't read record nothing.

**Note of 2027-01-01 on §4 (Accepted by Kenji 2027-01-01).** An AI editor usually runs `--yes`, so most new apps counted
everyone's visits and no owner had said yes. A run without questions (`--yes`, no terminal) and a cancelled question now
write the no of §2 into a new app: `trackSessions: 'on-demand'`, and nothing is sent until the owner starts a recording.
The last line of the run says so. An app that already has the SDK keeps what it has, also when it has no setting. The
SDK's own default does not change, so code pasted by hand still counts. This takes back the last argument below: the
scripts that lose visits are the ones that set up a new app.

## Arguments against

- After a no, activity, visit counts, rage clicks, page speed and the Journeys map stay empty. A new owner may take
  that for a fault. The pages say why, and the wizard's last line names the way to record.
- One more question in a setup that should be short. It is the only one about other people's data.
- `'on-demand'` is not "never": the owner can start a recording later without a release, and has to name it in the
  privacy page then. Someone who wants never writes `false`, or turns **Count visits** off in the console.
- `--yes` still counts without asking, and an AI editor usually runs that. Changing it would silently take visits
  from scripts that rely on them.

## Not chosen

- **`'on-demand'` as the SDK's default.** Every app that updates would lose its visits without a word.
- **`false` for a no.** Recording for a day would then need a release.
- **A yes/no picker.** It always starts with one answer marked.
