# The console on the phone: `IN PROGRESS`

Asked for by the owner, 2026-12-24. Decision: [ADR 0159](../adr/0159-a-small-companion-app-web-first.md), accepted in its
direction. Step 2 is being built; the table below says what is done. Nothing goes to a store without its own yes.

**What it is.** A small companion, not the whole console in a pocket. It does four things:

1. tells you when something needs you;
2. shows one bug at a time: what broke, why, and the screenshot;
3. lets you decide with the thumb: **Fix it**, **Merge**, **Not a bug**;
4. takes a report by voice or from a screenshot.

Setup, billing and security settings stay on the website.

**The order.** (1) The phone layout goes out (ADR [0158](../adr/0158-on-a-phone-the-console-is-edge-to-edge.md)).
(2) The home-screen version of the console becomes really good, and we use it for two weeks. (3) Then an iPhone and an
Android app from the same code.

**The test for each item:** does it help somebody understand and fix a bug faster?

## Why nobody turns it on (looked up 2026-12-24)

Notices are hardly used, and the reason is ours: people did not say no, they never got the chance.

| What we found | Where |
|---|---|
| **Notices hang on voice, not on bugs.** A push about a fix goes out only if that fix was started by a voice report. Without voice reports nobody can get one, whatever they switch on. | `_shared/voice-return.ts`, called from `team-notify.ts` |
| **The switch is hidden.** It is on the Voice page, which the sidebar hides at first and which leaves the switch out while voice is off. Voice is off in a new app. The other place is the last row of Settings → Voice. | `sidebarPages.ts`, `VoicePage.tsx`, `VoiceIntakePanel.tsx` |
| **The installed app opens on the wrong page**: Voice, which then says "Voice intake is off". | `start_url` in `vite.config.ts` |
| **You hardly learn that you can install it.** The console says so only to an iPhone, and only beside that hidden switch. Otherwise two pages of the docs do. | `lib/pwa.ts` |
| **One promised notice does not exist.** The switch says "when a transcript waits for you". No code sends that. | `VoiceIntakePanel.tsx` |
| **A self-hosted kit can't send any.** `docker-compose.mushi.yml` lists by name what reaches the functions, and the three `VAPID_*` keys are not in it. Set in `.env`, they never arrive. No script or doc page says how to make them. | `deploy/selfhost/` |

**Steps to the first notice today**

- **Android:** open Settings → Voice, go to the last row, press "Notify this device", allow. Four steps, if you know
  where to look.
- **iPhone:** Share → Add to Home Screen → Add, open the new icon, sign in again, then the same four steps. Apple
  allows web notices only for an app on the Home Screen, from iOS 16.4, and only after a tap [1]. That app does not
  share its sign-in with Safari [2].
- **On both:** then nothing comes, unless you start a fix by voice.

## What exists

| Part | State |
|---|---|
| Install | Manifest with name, colours, three icons. No `apple-touch-icon`; an iPhone takes the manifest's icons since iOS 15.4 [1]. |
| Notices | Own sender on standard Web Push, four known push services only, dead devices are removed, test button, five tests a minute. Works with a server's own keys; no Apple or Google account needed [1]. |
| Voice | Record, upload or type. You read the words and confirm. Merge, deploy and delete are refused by voice; that stays. |
| Share | Android: audio files, and pictures since item 8. iPhone: a web app can't be in the share sheet (WebKit has not built it [3]). |
| Report in writing | "Report an issue" on Bugs. It had no field for a picture until item 8. |
| Needs you | One count per app and for all apps, from one rule (`fix-queue.ts`, `GET /v1/admin/needs-you/counts`). |
| Open bug | A screen of its own with a bar at the foot (ADR 0158). |

**Which notices are sent today**

| Notice | To the phone | Opens |
|---|---|---|
| The person who reported a bug wrote back | yes, to the app's people | that bug |
| A fix is ready, failed or merged | only if it was started by voice | the pull request on GitHub, not the bug |
| Daily summary | if a team turned it on | the Apps page |
| Test | yes | the Voice page |

**The three we want.** One for each thing you can decide. This is our reading of "something needs you":

| Notice | You decide | Today |
|---|---|---|
| A serious bug came in and we know why | Fix it · Not a bug | missing (Slack, Discord and Teams have it). Such a bug is not in "Needs you" either, see below. |
| A fix is ready | Merge | only for fixes started by voice |
| A fix is stuck: it failed, or the coding agent asks you something | Answer · Try again | only failures, only by voice; questions are missing |

**One rule has to change for the first one.** "Needs you" leaves out bugs that are only diagnosed: they are on Bugs
(`fix-queue.ts`). A notice that opens "Needs you" would open a list without that bug. So a **serious** bug with a
diagnosis joins "Needs you", everywhere and not only on the phone, so there is still one rule and one number. Serious
means critical or high, reported by a person. Several reports of one bug are one row, and there is none while a fix of
it is under way. Decided on 2026-12-24 by the lead agent, on the owner's behalf; the owner can reverse it. Built the
same day.

**Without a connection.** The service worker keeps six files: the page's frame, four icons and the manifest. We stopped the
server under a September build in desktop Chrome, signed out: the sign-in page still opened, because the browser had
kept the scripts of that page. No bug was kept on the phone then; item 9 changed that for the installed app.

**Newer on Apple.** Since iOS 18.4 a web notice can also be shown without a service worker [21]. The way we send works there
unchanged, so nothing is built for it.

## Step 2: a home-screen version that is really good

Each item is done only when its last column is true and written down here with date and proof.

| # | What | Done when |
|---|---|---|
| 1 | **Count before sending.** The last 30 days are in the database already, so nothing has to be logged first. A first count says: one notice for each event would be dozens a day for a person with several busy apps. | **Done 2026-12-24.** Counted again with the rules of item 2: one notice an hour is still too many for a person with several busy apps; one every two hours stays in single figures a day. So the limit is two hours. |
| 2 | **Notices follow the bug, not the voice report.** Only to people who may decide in that app. One notice per bug, replaced and not repeated. At most one notice every two hours for everything together; a critical bug waits ten minutes at most, so several of them come as one. Quiet from 22:00 to 08:00 in your time, also for critical bugs unless you allow them at night. Each person can switch each of the three off. | Tests for: a viewer gets none; two events on one bug make one notice; ten fixes within two hours make at most two; quiet hours; the first look sends nothing. A held report sends nothing (as today in `team-notify.ts`). **Built 2026-12-24**, with these tests (`_shared/bug-notices.ts`). One round looks at 100 people and 150 apps at most, whoever waited longest first: with 200 people everybody is looked at every ten minutes. Not tried yet: a real phone. |
| 3 | **A tap opens that bug**, in the right app, with the decision at the foot. Several bugs in one notice open "Needs you", and all of them are in that list. | All three notices tapped on an iPhone and an Android phone, app open and app closed. **Built 2026-12-24**; the taps are still to be done. |
| 4 | **The app opens on Home**, with what needs you in all your apps on top. | `start_url` is Home; the old Voice address still works. **Built 2026-12-24**, with tests; an app installed earlier goes on to Home when voice is off. On a phone Home also has one row for what needs you in your other apps, after this app's own rows. **Built 2026-12-25**, with tests: with "All apps" chosen in the header, Home and Fixes on a phone are one list of what needs you in every app of the open team, each bug with its app's name; the bugs then come one after the other across the apps. The row on one app's Home opens that list. Wide screens keep one app on both pages. |
| 5 | **Offer it where it helps.** One line on Home on a phone after your first decision: "Get a notice when a fix is ready". One place in Settings, not under Voice. On an iPhone in Safari the line shows the three taps to the Home Screen. Closed once, it stays closed. | From that line: two taps to the first notice on Android. The offer is never a dialog. **Built 2026-12-24**: the line shows on a phone once the app has a fix, and on any device that signed up before notices followed the bug. The one place is Settings, Display & sidebar, Notices on your devices. |
| 6 | **Signing in inside the iPhone app.** We expect that the link in our mail opens Safari and not the app; not tested on a real iPhone. If so, the mail also brings a code that you type in. Password and passkey stay. | Each way to sign in is tried on a real iPhone, and what works is written here. GitHub and Google too; a server without them shows only what it has. |
| 7 | **One bug at a time.** What broke, why, the screenshot; at the foot the decisions that make sense now. On a phone "Fix it" is the first button, because nobody pastes a prompt on a phone; "Copy the fix prompt" stays in sight in a full row under it (ADR 0069, decided 2026-12-24), and "Not a code bug" stands beside "Fix it". Where GitHub is not connected there is no "Fix it", so "Copy the fix prompt" stays the first button there. After a decision the next bug comes, with Undo where it can be undone. | Fix, merge and close are each done at 390 and 360 px with one hand, and a server without GitHub still has a first button. Merge keeps every check, hold and question that it has on a wide screen. **Built 2026-12-25**, with tests: a tap on a bug that needs you keeps the order of that moment, and only a decision that the server took brings the next one. Taking back: a started fix can be stopped and a close can be reopened (its reporter is told); a merge can't be taken back here. Not tried yet: a real phone. |
| 8 | **A report from a screenshot.** Android: "Share → Mushi Mushi" takes pictures too. iPhone: pick the picture in the app. You choose the app, write one line, and press Send. Nothing is sent by itself. | A shared picture becomes a report with that picture. A picture with the wrong type or size says so. **Built 2026-12-25**, with tests, and walked through at 390 and 360 px in a browser with the service worker, against a made-up server. One line is needed, not "may be added" as first planned: the diagnosis reads words and not the picture, so two pictures without words would count as the same bug. A picture is made smaller on the phone, up to 25 MB go in; the place where a photo was taken is left out. An older server says that it takes no pictures yet. Not tried yet: sharing on a real Android phone, choosing on a real iPhone. |
| 9 | **No connection.** The app says so in one line and shows the last list and the bugs you opened, with their age. A report waits on the phone and is sent later. A decision never waits: the bug may have changed since. Signing out removes all of it. | Tried in flight mode, signed in. After signing out nothing is left on the phone. **Built 2026-12-25**, with tests, and walked through at 390 and 360 px in a browser against a made-up server: network off, server off, and a start two hours after the session ran out. Only the app on the home screen keeps anything: the last lists, Home and up to 30 opened bugs, for seven days, for the person who read them. A browser tab keeps nothing. Signing out, being signed out by the server, and another person signing in remove it; signing out asks first when a report still waits, and ends the notices to that device. A report sent twice because no answer came back is one report: the server knows its number. Where there is a network but a slow server, the kept page comes only after the 15 seconds that a request may take. Not tried yet: a real phone in flight mode, and the first start from a real build without a network. |
| 10 | **The number on the icon** is the "Needs you" count. iPhone from 16.4 [1]; Android shows its own dot. | Icon and Home show the same number after a decision. **Built 2026-12-25**, with tests. The number is what needs you in all apps where you may decide, from the same counts as Home. It changes when the app opens, a moment after a decision made in it, and with each notice. While the app is closed and no notice comes, it stays: a bug decided on a computer still counts on the phone until then, because a web app may not change its icon in silence. Not tried yet: a real iPhone. |
| 11 | **Self-hosted servers.** `install.sh` makes the three keys once, the kit hands them to the functions, Helm too, and `mushi doctor` checks them. Without keys the app says that this server sends no notices yet and what the operator does. It needs `https`; a plain `http` address in your network gets no notices, and the app says that. | A fresh kit sends a test notice to a phone without editing a file by hand. A server with its own name shows that name (BL-392). **Built 2026-12-24**: the kit, the compose file, Helm and `mushi doctor`. Not tried yet: a fresh kit with Docker, the Helm chart, a real phone. |
| 12 | **The switch says only what is sent.** "When a transcript waits for you" goes, or is built. | Every notice named in the console and the docs has code that sends it. **Done 2026-12-24**: the console names its notices in one place (`PUSH_SENDS`), and the sentence about a transcript is gone. |
| 13 | **Measure it.** Nothing records today whether a notice was opened or switched off, or that a decision was made on a phone. Store only counts, in the server's own database. This stores something new, so it waits for the owner's yes (question 1). | The three numbers below can be read for one day. The privacy text names them. |
| 14 | **Two weeks of use.** | See below. |

**Before items 7 to 10 go out**, in this order:

1. The server before the console. Item 8 needs the field for a picture, items 9 and 10 need the report's own number
   and the counts of the server. An older server refuses a picture in words, and may file a report twice.
2. The privacy text names what the app on the home screen keeps on the phone, and for how long. Item 9 doesn't go out
   without it.
3. Item 9 rests on how the sign-in library behaves without a network, and was built with version 2.108.2. When the
   console moves to 2.120.1, `lib/withoutConnection.test.tsx` runs with that version first.

**When the app may go to a store.** The native frame may be prepared as soon as items 2 to 7 are done. It is sent in
only after two weeks of use, with at least three people on both kinds of phone:

- at least half of the notices were opened, and at most one person switched them off;
- at least ten decisions were made on a phone;
- a list exists of what the home-screen version can't do. If that list is empty, there is no reason for a store app.

**Order:** 1 and 12 first, then 2–4 and 7 together, then 5, 6 and 11, then 8–10, and 13 before 14. The numbers in
item 2 and in this list are a proposal.

## Step 3: iPhone and Android from the same code

**Which way**

| Way | For | Against |
|---|---|---|
| **Capacitor** (proposed) | One code base. Our phone screens as they are. Notices, share sheet and camera through plugins. | Two native projects to keep. Apple may see "a repackaged website" [4]. |
| Home-screen version only | No store, no fee, works for every self-hoster today. | iPhone: no share sheet, and few people know how to install it. |
| Trusted Web Activity | Little work. | Android only, and the app is tied to one website that must be ours [5]. It can't open a self-hoster's address. |
| React Native / Expo | Feels most native. | A second set of screens to write and keep. |
| Two native apps | Best on each phone. | Two more code bases. |

**What we build with.** Capacitor 8 needs Node 22 or newer, like this repo; Capacitor 9 needs Node 24 [6]. Look at it
again when step 3 starts. The screens are inside the app. Loading them from a website is "not intended for use in
production", says Capacitor [7], and Apple forbids downloading code "which introduces or changes features" [4, 2.5.2]. So a new
feature is a new store version. A small fix to a screen may go out over the air, as other apps do it; how far that may
go is decided when step 3 starts. Either way the app must work with older and newer servers. It asks the server for
its version and says in plain words when one side is too old.

**The server's address.** The first screen asks: Mushi Mushi's own server, or yours. The console can already keep
another server's address (`lib/env.ts`). Still missing: the server accepts console calls from its own address only
(`api/cors-origins.ts`, and the kit sets exactly one), so the app's origin has to be added in every server, by us and
not by each operator.

**In the home-screen version** (built 2026-12-25, with tests; not tried on a real phone): the hosted app asks once,
signed out, "Where is your Mushi Mushi?". Your own server opens at its own address in the browser, after the full
address was shown, and can be added to the home screen from there. So no server has to accept our address, and no key
or password goes through our page. Only `https` opens, or `http` inside your own network. The address is all that stays
on the phone. The app does not check whether the server answers (`lib/serverChoice.ts`).

**Signing in.**

- Google does not allow its sign-in inside an app's own web view [8]. It has to open the phone's browser and come
  back to the app.
- Apple: an app with Google or GitHub sign-in must also offer an equal way that lets you hide your email address [4,
  4.8]. An app with only our own accounts does not need that.
- **Proposed for the first version:** password, passkey and a code by mail only. That is also what a self-hosted server
  without GitHub and Google has. Whether the code also lets in somebody who only ever used GitHub is still to be
  tried.

**Notices in the store app.** A store app gets its notices through Apple or Google, with the keys of the app's maker.
A self-hosted server does not have ours. Others solve it like this:

- Rocket.Chat: its server sends for registered workspaces; the free ones up to 10,000 a month. With your own keys you
  need your own app [9].
- Mattermost: its server sends for paying customers; for your own app you run your own sender [10].
- Home Assistant: its server sends for everybody, up to 500 a day per device [11].

| Server | Home-screen version | Store app (proposed) |
|---|---|---|
| Ours | our keys | our keys |
| Self-hosted | its own keys, nothing goes through us | off at first. The operator can turn on our sender. It gets the device's address, the kind of notice and a random number, never a word of the bug. So the notice shows one general line, "Something needs you", and the bug comes from the operator's server after the tap. |
| Self-hosted with its own app build | its own keys | its own keys |

Apple also asks that notices carry no confidential text and that the app works without them [4, 4.5.4].

**The stores' rules that touch us**

| Rule | What it means for us |
|---|---|
| Apple 4.2: more than "a repackaged website" [4] | Notices, share sheet, camera, one bug at a time. A copy of the console would be refused, and would deserve it. |
| Apple 3.1: payments [4] | **Open risk.** No prices, no upgrade button, no link to them. That is needed, but we can't say it is enough. The rule for free companions names VoIP, cloud storage, email and web hosting, not developer tools (3.1.3(f)). The rule for company software leaves out sales to single people (3.1.3(c)). One possible way is that everything in the app works on the free plan; no source says that Apple accepts that. Ask Apple before we build much. |
| Google: payments [12] | Allowed: "any app to be consumption-only, even if it is part of a paid service". |
| Deleting an account: Apple 5.1.1(v) [4], Google [13] | Both ask for it if you can make an account in the app. Google also counts sending people to a sign-up page. So no sign-up in the app. "Close account" (Settings → General) is still reachable from it. |
| Apple 2.1: a demo account [4] | One with made-up bugs that stays signed in. |
| Google: new personal accounts [14] | 12 testers for 14 days before the first release, if the account is personal and from after 13 November 2023. |

**What it costs**

| | Money |
|---|---|
| Apple developer account | 99 USD a year [15] |
| Google Play account | 25 USD once [16] |
| Notices through Apple and Google | none; Google's is in its list of products without a charge [17]. Our own sender runs on the server we have. |
| Building a version | none while this repo is public: standard runners are free there [18], the Mac ones too. In a private repo a Mac minute is 0.062 USD [19]. |
| Checking by Apple | no money; 90 % within 48 hours [20] |

So about 8 USD a month, or nothing more if the accounts already exist. The real cost is our time: two native projects
and a look on real phones for each store version, but not for each small fix. **Not known yet:** how long the first version takes, and whether Apple
accepts it. **To check with a lawyer:** the console is under the AGPL. The rights to publish our own app from it come
from the contributor agreement (`docs/legal/CLA.md`).

## Questions for the owner

Answered on 2026-12-24: web first and the store later is right, and both store accounts exist.

1. May the server count opened notices, switch-offs and decisions made on a phone?
2. May our server send notices for self-hosted servers that ask for it?
3. Is the Google account personal or a company's? A new personal one needs 12 testers first (see the rules above).

## Sources (read 2026-12-24)

1. <https://webkit.org/blog/13878/web-push-for-web-apps-on-ios-and-ipados/>
2. <https://bugs.webkit.org/show_bug.cgi?id=181849> (a comment there, not Apple's documentation)
3. <https://bugs.webkit.org/show_bug.cgi?id=194593> (status: new)
4. <https://developer.apple.com/app-store/review/guidelines/>
5. <https://developer.chrome.com/docs/android/trusted-web-activity>
6. <https://capacitorjs.com/docs/main/reference/support-policy>
7. <https://capacitorjs.com/docs/config> (`server.url`)
8. <https://developers.google.com/identity/protocols/oauth2/policies> ("Use secure browsers")
9. <https://docs.rocket.chat/docs/push>
10. <https://docs.mattermost.com/administration-guide/configure/push-notification-server-configuration-settings>
11. <https://companion.home-assistant.io/docs/notifications/notification-details/>
12. <https://support.google.com/googleplay/android-developer/answer/10281818>
13. <https://support.google.com/googleplay/android-developer/answer/13327111>
14. <https://support.google.com/googleplay/android-developer/answer/14151465>
15. <https://developer.apple.com/help/account/membership/program-enrollment/>
16. <https://support.google.com/googleplay/android-developer/answer/6112435>
17. <https://firebase.google.com/docs/projects/billing/firebase-pricing-plans>
18. <https://docs.github.com/en/billing/concepts/product-billing/github-actions>
19. <https://docs.github.com/en/billing/reference/actions-runner-pricing>
20. <https://developer.apple.com/distribute/app-review/>
21. <https://webkit.org/blog/16535/meet-declarative-web-push/>
