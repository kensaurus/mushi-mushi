# @mushi-mushi/web

## 1.53.1

### Patch Changes

- 47fe3eb: The notice about your reports now asks "A fix for your bug is ready. Does it work for you?" before any other update, in every language the widget speaks. "View" opens that report. Before, the question was counted into "3 updates on your reports" and was easy to miss. A reply from the developer still comes first.
- 47fe3eb: On a narrow phone with large text, the report form shows in full who gets the report, instead of cutting it.
- Updated dependencies [47fe3eb]
  - @mushi-mushi/core@1.53.1

## 1.53.0

### Patch Changes

- 3468194: A bug report is no longer lost when Mushi Mushi has a bad hour. If the server is down, too busy or can't be reached, the report stays in the browser for up to 24 hours and is tried again until it arrives. Before, it was deleted after 8 failed tries, about 6 minutes on an open page. The tries now get further apart, up to half an hour, so an open page does not fill its console. A report the server will never accept is still dropped at once. If a report is dropped after 24 hours, the console says so.

  Your site gets this only after you update. Pages with an older version still give up after about 6 minutes of failed tries.

- Updated dependencies [3468194]
  - @mushi-mushi/core@1.53.0

## 1.52.1

### Patch Changes

- 06c9960: The web widget can speak German, French and Korean: the notice "The developer replied to your report", the report form and "Your reports". Each language is a file of its own, so an app that does not import one carries none of it. Add `import '@mushi-mushi/web/locales/de'` (or `fr`, `ko`) before or after `Mushi.init()`.

  The notice and the button now also stay clear of a dock that floats above the bottom edge. Without a button on the page, the notice no longer leaves 64 px free for one, and it keeps clear of the phone's own strip. If your app sets the place itself (`anchor`, `inset`, `--mushi-bottom` or `--mushi-top`), the 64 px stay as they were.

- Updated dependencies [06c9960]
  - @mushi-mushi/core@1.52.1

## 1.52.0

### Minor Changes

- 9afc8a0: Leave out widget languages your app does not use. Set `__MUSHI_LOCALE_TH__: false` (or `_JA__`, `_ES__`, `_ZH__`) in your bundler's `define`, and that language stays out of your files. Without it, nothing changes: all five are included.

## 1.51.0

### Minor Changes

- 2a0ccf6: Words typed in the bug form come back after a reload, in the same tab, for up to an hour. A new tab starts empty. They stay on the device, with the rules of a report saved offline: personal data removed, encrypted, not kept at all when `offline.enabled` is `false` or the browser cannot encrypt. They are deleted once the report is sent or saved, when the form is closed, when the person signs out, when the tab is closed, and after an hour.

### Patch Changes

- 2a0ccf6: The slowest answer to a tap (INP) is now counted as Web Vitals counts it: one of the slowest is left out for every 50 taps, and a wait during which the page was hidden, for example a phone that slept, no longer counts. The figure of long visits gets lower; visits of under 50 taps keep theirs. Chrome before 144 does not count taps: there it stays the slowest one.
- 2a0ccf6: When a report is kept on the device and its screenshot was too large, the receipt now says that the screenshot is not part of it. Before, only a report that was sent at once said so. In React Native, `submitReport()` returns `screenshotDropped: true` for such a kept report as well.
- 2a0ccf6: A report that the server refuses for good (not valid, or too large even without its picture) is no longer called "saved, will be sent": the form says that it could not be sent.
- 2a0ccf6: When the browser cannot open the key of the kept reports for a moment, those reports are no longer deleted; they go out later. The key is asked for again, so later reports of the same page can be kept too.
- 2a0ccf6: The bug button downloads about 3 kB less (packed): the published file carried our own notes from the widget class.
- Updated dependencies [2a0ccf6]
- Updated dependencies [2a0ccf6]
- Updated dependencies [2a0ccf6]
- Updated dependencies [2a0ccf6]
- Updated dependencies [2a0ccf6]
  - @mushi-mushi/core@1.51.0

## 1.50.5

### Patch Changes

- 417732f: Signing somebody in no longer asks Mushi Mushi whether they have reports. The SDK asks for news only on a device that has sent a report, or where the person opened "Your reports" and one was listed. After a sign-out or on a new device, a notice about an answer appears only once they have opened that list.

  The signed identity from `identifyWithToken()` no longer travels with every call. It goes with reports, the person's own reports, rewards, the assistant, and the start and pages of a counted visit. The token needs only `sub` and `exp`; `email` and `name` are optional.

- 417732f: A report keeps the person who wrote it when the first try gets no answer. The second try used to look up who is signed in once more, so a visitor's report could be listed under somebody who signed in a few seconds later.
- Updated dependencies [417732f]
- Updated dependencies [417732f]
  - @mushi-mushi/core@1.50.5

## 1.50.4

### Patch Changes

- b96267e: The last versions (core and web 1.50.2, React Native 0.30.0) went to npm only under the preview tag `next`, so a normal install still gave the ones before. This release is the same code for everybody. The release script no longer makes a preview while a finished version waits.
- Updated dependencies [b96267e]
  - @mushi-mushi/core@1.50.4

## 1.50.2

### Patch Changes

- 63dd03a: The on-device spam filter lets a report through in any language. It refused every sentence in Thai, Russian, Korean, Arabic, Hindi, Hebrew or Greek as spam, and Chinese or Japanese written without spaces as "needs at least 2 words". The person was told to add more detail, which never helped. A report in capitals arrives too.
- 63dd03a: A returning person who sends a report before the app has confirmed who they are now finds it under "Your reports", with its answer. The report waits up to 3 seconds for the sign-in, less when the page or the app is left, then goes out as before. A new guest never waits, and somebody else who signs in meanwhile gets nothing of the last person.
- 63dd03a: A report that was sent leaves an empty form. The words and the picture came back when the person went from the receipt to "Your reports" and back, and one press sent them twice. A report that was not sent keeps everything.
  "What happened?" and its answers are now there in Chinese, Thai and Spanish too.
- 63dd03a: When a developer replies to a report or asks a question, the person now always gets the update notice, once per answer. Before, any other notice on the same day kept the answer hidden. On the web the notice also comes while the page is open. Other news keeps its limit of one notice per visit and per day, and `notifications.toast: false` still turns all of them off.
- 63dd03a: The notice for a developer's reply or question now stays until the person opens or closes it. Before, it counted as seen the moment it was shown: in a phone app it could come up behind the start screen, close itself after 8 seconds and never return, and on the web leaving the page was enough. If the app is closed or the page is left before that, the next start shows the notice again, unless the answer was read in the meantime. As it stays, it leaves room for the app's bottom menu: in React Native it keeps the distance of `widget.inset.bottom` (96 without one) and sits above the floating button, and on the web it now also clears a bottom bar that appears after it, or an inset next to a bottom banner. In React Native, its View button now opens the answered report itself, as on the web; with answers on several reports it opens the list, and the list there now shows reports with unread news first. Other news still closes itself in the app and keeps its limit of one notice per visit and per day. The React Native Ask tab now says in the reader's language when the assistant can not be reached.
- 63dd03a: Text typed into "What were you trying to do?" is no longer lost when the reporter then picks "It's an idea, not a problem". It moves into the idea box, in front of anything already written there, and is sent with it. Going back to a problem puts it back where it was. If it was changed in the meantime, the new text stays.
- 63dd03a: Someone you sign in with a signed token hears about their answers again after a sign-out, and on a new phone or browser. Before, no notice came until they opened "Your reports". The SDK now asks once whether they have reports. If they have none, it does not ask again for 24 hours. Nothing changes for guests and for people named only with `identify()`.
- 63dd03a: Holding a button of the report form no longer selects its word, which opened the Copy menu over the button on a phone. A report's title and number, answers, typed text and links can still be selected.
- 63dd03a: Reports saved on the phone no longer take up so much of the app's storage that they, or the app's own data, can be lost. When the saved reports grow too large together, the oldest pictures are left out; the words always stay. If the phone's storage can not be read for a moment, a new report is not written over the saved ones: the form says it was not sent and keeps the text.

  "Sending too fast" now says, in every language, that the report is saved and is sent again by itself. It no longer promises that for about a minute later.

- 63dd03a: In Android apps whose page stays at full height behind the keyboard, the report form now moves above it: Send stays in sight and the form scrolls. The widget listens to the window events of Capacitor's Keyboard plugin. An app without that plugin needs to add `@capacitor/keyboard`; on websites nothing changes.
- 63dd03a: People who are signed in now get the notice for a developer's answer when they open the app or the page. Before, the SDK asked once at the start, when the app had not yet said who is there, and not again until they left and came back. It now asks when their reports open. An open notice goes away on a sign-out or when another person signs in, and an answer that was asked for the last person is never shown to the next one.

  `onReporterUpdate` follows the same rules, so an app can draw a lasting mark from it: it also fires when somebody signs in and after an answer was read, and with 0 at once on a sign-out or a change of person. The notice and the listeners share one request, and nothing is asked for a person who has not signed in again.

  In React Native, the "waiting on this phone" receipt turns into the normal one when the report goes out while it is still open.

- 63dd03a: On phones and tablets the report form says "Ready to send" instead of "Ctrl + Enter to send". Computers still show the keys.
- 63dd03a: In "Your reports", a reply says once that the developer replied, in the language of the widget. It used to say it twice, and it said it of news nobody wrote, such as "Fixed in v1.4".
- 63dd03a: An app that sends its own form with `captureEvent` can now pass what the person picked (`userCategory`) and a picture (`screenshotDataUrl`). A picture that is too large stays behind and the words still go, as in our own form. A report with a `userCategory` counts as written by a person, so the browser looks for a reply and shows the notice. Automatic reports work as before.

  A report that had to wait in the browser and went out later now does the same, from our own form too. Before, a browser whose first report was sent that way never looked for the reply.

- Updated dependencies [63dd03a]
- Updated dependencies [63dd03a]
- Updated dependencies [63dd03a]
- Updated dependencies [63dd03a]
- Updated dependencies [63dd03a]
  - @mushi-mushi/core@1.50.2

## 1.50.0

### Minor Changes

- 41a9abf: The rewards question remembers a no. "No thanks" used to be forgotten, so people were asked again on every visit. Nothing is recorded and no points are read before a yes. The question now speaks every language of the widget, sits by the launcher without covering your page's buttons, has 44 px buttons and closes with Escape. New: `setRewardsConsent('granted' | 'denied' | 'ask')` for a switch on your own settings page.

  A yes now names the text it answers. The question sends its own version, and now says what is recorded: pages, time, buttons and other steps, and that reports earn points unless the person says no. If your app asks by itself, pass yours: `setRewardsConsent('granted', { textVersion: 'terms-2026-12' })`; without it the yes does not count. When your app proves who the person is, the answer reaches the server and counts on every device.

  **What changes for your app**

  - `consentMode: 'auto'` no longer counts as a yes. Activity and points stay off until you pass one.
  - People who answered before, also with "No thanks", are asked once more, and see no points or tier until they say yes: an old yes does not say which text they saw, and an old no was not kept.
  - React Native has `setRewardsConsent` too, and `recordActivity()` records nothing before a yes. Before, it recorded for everybody.
  - Points for a report a person sends need no yes. After a no there are none. If your app proves who the person is (`verifyUserToken` or `identifyWithToken()`), a no counts everywhere. Without proof, a known person's no stays on their device: activity stops there, and each report they send from it carries the no and earns nothing.

### Patch Changes

- 88e8778: A visit now belongs to one signed-in person. When somebody else signs in in the same tab, in the page or after a full page load, a new visit starts with the page that is open. Signing in after an anonymous start, and signing in again as the same person, stays one visit.
- 88e8778: A visit of several full page loads keeps its numbers. Rage clicks add up over the pages of the visit, and its page speed (LCP, CLS, INP) stays that of the page it began with, instead of both being replaced by those of the last page.
- 88e8778: The Ask tab says when a question is longer than 2,000 characters, before it is sent, and keeps the text in the box so you can shorten it.
- 88e8778: `beforeSend` now also sees the reports your code sends with `captureEvent()` and `captureException()`: it can change them or return `null` to drop them, as it already could for reports from the widget. A hook that changes the report in place and returns nothing no longer loses it. The rewards option `showNotifications` is marked deprecated, because the widget shows no such notification.
- 59d6c70: The report form now fits small and unusual screens. On a phone on its side, a narrow phone, a zoomed page or with the keyboard open, the text box stays visible: the "What happened?" answers become one row you can swipe, and the form uses the full height. Pinch zoom is no longer mistaken for a keyboard, iPhones no longer zoom in when you tap a field, Send stays visible in Windows high contrast, its arrow points the right way in right-to-left pages, and the button is left out of printed pages. A button with words on it (`triggerText`) now grows around them instead of letting them spill out of a small square, and screen readers read those same words.
- 427a786: When the server cannot confirm the signed-in person, the SDK says so and gives the reason. It printed "Credentials rejected" before, as if the project ID or API key were wrong.
- 41a9abf: Page inventory (`capture.discoverInventory`) now follows Do Not Track, Global Privacy Control and the analytics consent, like visits. With `analytics: { consent: 'required' }` it starts after `setConsent('granted')`. `analytics: { respectDoNotTrack: false }` counts for it too.
- 6940369: The receipt after a report shows points only when the report earns some. A project that switched points for reports off, or a server that doesn't say, no longer shows "+0 pts" or a guess.
- 427a786: Reports arrive more reliably: one that does not get through is sent once more in another form, then kept and tried again for 24 hours.
- 41a9abf: The SDK follows the console's "Count visits" switch. When it is off, no visits, page views, product events or found pages leave the page; bug reports still do. The web SDK remembers the answer, so the next visit sends nothing from its first moment.
- 59d6c70: "Point at it" works without a mouse. With a keyboard or a switch, Tab and the arrow keys move between elements, Enter picks one and Esc cancels, and a screen reader hears each name. On a phone, tapping the hint cancels; before, the only way out was the Esc key. The form gets its focus back afterwards.
- 59d6c70: When part of the widget cannot load (offline, or a page that blocks it), it now says so and offers Retry, instead of trying again without end. `Mushi.destroy()` takes away every page listener it added, never mounts the button late, and no longer makes the next start think the page crashed. The brand banner is easier to read: black words on the red bar instead of white.
- 8c411d2: The widget no longer offers email sign-in ("Join community" in its menu and "Sign in to see your rank" under the leaderboard): no email was ever sent. Reports, replies and rewards work as before, without an account.
- Updated dependencies [88e8778]
- Updated dependencies [88e8778]
- Updated dependencies [9b16f0a]
- Updated dependencies [427a786]
- Updated dependencies [41a9abf]
- Updated dependencies [9b16f0a]
- Updated dependencies [427a786]
- Updated dependencies [41a9abf]
- Updated dependencies [41a9abf]
- Updated dependencies [59d6c70]
- Updated dependencies [8c411d2]
  - @mushi-mushi/core@1.50.0

## 1.49.1

### Patch Changes

- 90e7b6b: The report form now stays on screen while the automatic screenshot is being made. Before, the widget hid itself until the picture was ready. On a page with slow images or stylesheets that took up to about four seconds, so a tap on "report" looked as if nothing had happened. The camera button shows that a screenshot is on its way. The form was never part of the picture, and still is not.
- c60cb19: A single update on a report reads "1 update on your report", not "1 updates on your reports". Spanish matches.
- 731e67c: The widget says a report goes privately to the app's team, and that AI may read it to find the cause. It said only the developer sees it, which was not true for apps that use AI diagnosis. All five languages.
- c60cb19: The report widget's Send button now changes its words when it shows the reporter the screenshot it just took: "Send with picture", with "Send without it" beside it. Before, the button still said "Send" after the first press, so people could close the panel thinking the report had gone. A screenshot is still never sent before the reporter has seen it. All five languages.
- Updated dependencies [c60cb19]
  - @mushi-mushi/core@1.49.1

## 1.49.0

### Minor Changes

- 6c37984: The offline queue keeps a report only when it can encrypt it. Before, a browser that could not encrypt (no Web Crypto or no IndexedDB) stored the report in plain text. Now nothing is stored, and the widget says the report was not sent and keeps the person's text, so they can send it again. Apps that set `offline.encryptAtRest: false` keep plain storage, as before.

  `enqueue()` now tells you whether the report was stored (`Promise<boolean>`). `captureEvent()` emits `report:failed` with the code `NOT_SAVED` when a report could not be kept.

- 6c37984: Mark a private area with `data-mushi-private`. The older `data-private`, `data-mushi-mask` and `data-mushi-redact` mean the same and keep working. A private area is now private on every path: it is blacked out of screenshots and tab shares, blocked in replays (its images and canvases included), and its text is left out of clicks, the selected element and the page inventory summary. Lite replay records no test id from inside one.

  `privacy.redactSelectors`, `maskSelectors` and `blockSelectors` add to this and can no longer remove anything from it. Before, setting your own `redactSelectors` dropped the `data-mushi-redact` default.

  The page inventory (`discoverInventory`) now passes its page title, summary and request paths through the pattern scrubber.

- a22e9a6: The reporter token on a device now opens only its own person's reports.

  - When a person signed in on this device before, a new page load keeps their reports closed until a sign-in names them again. Until then every call uses a token for this page only, "Your reports" says "Sign in to see your reports.", and a report's receipt says "Sent. Sign in to follow its progress."
  - Anyone else who signs in becomes a new reporter: the last person's stored token and marks are removed before their first report (a report waits for the check).
  - The mark of who signed in is one set per device: `s2:` plus SHA-256 of a per-device salt and the id, whichever way the app named the person (`identify()`/`setUser()` or `identifyWithToken()`). Old marks still match and are rewritten. A second id named the other way is linked to the person only within 30 seconds (monotonic clock) of the sign-in that confirmed the page, once per page load.
  - Storage that can't be read keeps the reports closed and removes nothing.
  - `identifyWithToken(null)` now closes the reports and clears the signed-in identity, but forgets nothing else: a failed token refresh keeps this page's log, and the same person's next token opens the reports again. On a device where nobody was ever marked, a visitor's reports stay open.
  - **`reset()` on sign-out is now required.** Call it whichever way you sign people in; the docs say so, and `npx mushi-mushi` warns when it finds no reset near your sign-out code.
  - When a token is replaced, the web SDK ends that token's push subscription.
  - Core: `claimReporterToken(projectId, kind, id, settled?)` takes a callback for the result of the check; new `reporterConfirmed`, `reporterSettled`, `unconfirmReporter` and `onReporterTokenDropped`.

### Patch Changes

- d1111e4: A `Date` or a `URL` in a report's metadata arrives as its text instead of an empty object. Tags, the category and the picked element's id, classes, path, test id and route now go through the same privacy scrub as the rest of the report, and so do the text and metadata sent by `@mushi-mushi/web/headless` and `@mushi-mushi/node`. A full ISO time with its zone is never mistaken for a phone number.
- 6c37984: Every report gets one last scrub before it is sent or stored to send later, whichever SDK built it, and after your `beforeSend` / `beforeSendFeedback`. It covers the description, console and network lines, the timeline, breadcrumbs, the selected element's text and your `metadata`. Who the report is about (`user`, `userId`, `userEmail`, `userName`) is kept as you set it. Sign-in codes and tokens in an address quoted in text (`?code=…`, `?token=…`) are now scrubbed too, and an email, a JWT or a key in an address's path (`/users/jake@example.com`) is replaced. IDs in paths stay as they are, so routes still group. Capacitor's `report()` and React Native's offline queue use the same scrub. The page inventory's title, summary and request paths are scrubbed the same way.

  New in `@mushi-mushi/core`: `scrubReport()` and `scrubDiscovery()`.

- Updated dependencies [d1111e4]
- Updated dependencies [6c37984]
- Updated dependencies [6c37984]
- Updated dependencies [6c37984]
- Updated dependencies [a22e9a6]
  - @mushi-mushi/core@1.49.0

## 1.48.0

### Minor Changes

- 689485f: Reports follow the person who sent them.

  - `reset()` is new on the web and React Native SDKs. Call it on sign-out when you identify people with `identify()` or `setUser()`. `identifyWithToken(null)` does the same, and so does identifying a different person. The next person starts as a new reporter. A visitor who signs in for the first time keeps their earlier reports.
  - A report saved offline is sent with its author's identity, or with none when that person is no longer signed in. Two apps on one origin keep their saved reports apart.
  - React Native: a saved report that cannot be sent no longer drops the ones after it.
  - Page addresses are sent without the values of sensitive parameters, also in a `#name=value` ending.
  - The text of a clicked element follows your privacy selectors, as the element picker already did.
  - The rewards badge shows the tier's name.

  Upgrade notes:

  - With `identify()` alone, reports sent before a sign-out no longer show in the widget after signing back in. Use `identifyWithToken()` if people should find them again.
  - The rewards badge and the rewards question load on demand.

- b3ee456: Sessions carry the page's load time, layout jumps and slowest answer to a tap (`lcp_ms`, `cls`, `inp_ms`), so the console can describe every visit and not only people who sent a report. Three numbers, no element, text or address; they follow the same consent and privacy gate as sessions, and `capture: { performance: false }` turns them off. Layout jumps are now counted as Web Vitals does (the worst burst), so a tab left open no longer adds up a large number.
- 0611a07: The report screen now asks in the reporter's order: ① what were you trying to do (one line, optional), ② what happened (the existing choices), ③ anything else, in their own words (optional). The built-in type tiles no longer come first. Mushi Mushi works out the kind of report from the answers, and the classifier still writes the final category. A host's own `categories` show as tiles after the words, and "It's an idea, not a problem" is a link.

  There is no minimum length any more. Send needs any one thing: a line in either box, a "What happened?" answer, a quick pick, a pointed-at element or a screenshot the reporter took. With no free text, the report's description is built from ① and ②, so it is never empty. The free-text box no longer asks "What happened?" a second time.

  Upgrade notes:

  - `widget.minDescriptionLength` is deprecated and ignored. Existing configs still type-check.
  - The core pre-filter's default `minDescriptionLength` is now 1 (it was 10). A host that sets `preFilter.minDescriptionLength` keeps its own value.
  - Tests or scripts that clicked `[data-category="bug"]` to start a report should fill `[data-role="trying"]` or pick `[data-action="feeling"]` instead. Host categories keep their `data-category` tiles.

### Patch Changes

- b3ee456: The launcher's attention dot no longer keeps the host page busy. Its pulse animated `box-shadow`, which the browser restyles and repaints on every frame for as long as the launcher is on screen (measured on a host page: about 235 style recalculations and 320 ms of main-thread time per second, against 3 and 7 with the launcher hidden). The ring is now its own pseudo-element that animates only `transform` and `opacity`, so it runs on the compositor, and it beats five times after the launcher mounts instead of forever. The dot stays visible afterwards; `pulseTrigger()` still calls attention on demand. If you overrode `.mushi-trigger::after` to quiet the old pulse, you can remove that override.
- Updated dependencies [689485f]
- Updated dependencies [b3ee456]
- Updated dependencies [0611a07]
  - @mushi-mushi/core@1.48.0

## 1.47.0

### Minor Changes

- e9a545a: The web SDK now counts rage clicks in each session (three quick clicks on the same spot) and sends the total with the session's own requests, so the Judge page can show rage taps per 1,000 visits. Only the number is sent: never which button, what it said, the page address or where on the screen. A rage click never sends a request of its own. It counts whether or not the rage-click prompt is on, and it follows the same rules as sessions: nothing is sent when analytics is off, under Do Not Track or Global Privacy Control, for bots, before consent, or with `trackSessions: false`. To stop counting, set `analytics: { rageCounts: false }`. New in core: the `payloadExtra` option of `initSessionTracker` adds a host's fields to the session requests (the web SDK adds its rage total there).

### Patch Changes

- 13856c5: The report widget no longer says "Fixed" before the reporter confirms the fix. A fix in the app reads "Fix in the app" and asks "A fix is now in the app — does it work for you?" (Japanese: 「修正がアプリに入りました。直っているか確かめてもらえますか？」). A fix marked done reads "Fix coming in the next update", a release reads "Fix in v1.4", and the fix event in a report's history says what happened: "A fix is now in the app — does it work for you?", "A fix for your report was merged 7 days ago. Tap to tell us if it works for you." or "The developer made a fix for your report. Does it work for you now?". Only a report the reporter confirmed reads "Confirmed fixed". All five languages are updated, as is the "A fix for your bug is ready" notice, in the web widget and the React Native update toast. A report closed after 30 days with no progress now tells its reporter why: "We couldn't get to it for now and closed it. Reply if it still happens."
- Updated dependencies [13856c5]
- Updated dependencies [e9a545a]
  - @mushi-mushi/core@1.47.0

## 1.46.0

### Minor Changes

- b227284: My reports now links a fixed report to the change that fixed it. Some fixes are not merged through their own pull request: the change ships inside a batch or release pull request and the fix's own one is closed. Until now the reporter saw "Fixed" with no way to find what changed. The report card in My reports now shows a "See the fix" link (Japanese: 「修正内容を見る」; also Spanish, Thai and Chinese) that opens the pull request in a new tab (`rel="noopener noreferrer"`). It points to the fix's own pull request when that merged, and otherwise to the pull request the change shipped through.

  **The link is off by default.** A pull request page shows the fix, the report's summary and, for a combined fix, other reports' summaries, and Mushi Mushi does not know whether your repository is public. A project admin turns it on in the Mushi Mushi console under Notifications → Setup → "Link reporters to the fix PR" (the new `reporter_fix_link` project setting). Turn it on only if the repository is public and showing those summaries is fine.

  - `GET /v1/reporter/reports` and `GET /v1/reporter/reports/:id` return a new optional `fix_url` on `MushiReporterReport`. It is only ever a plain `https://github.com/<owner>/<repo>/pull/<n>` address in one of the project's connected repositories, only for a fixed report, and null when the project has not turned the link on or Mushi Mushi knows of no shipped fix. No pull request number, branch, commit or internal id is sent. Older servers do not send it, and the widget then shows no link.
  - `@mushi-mushi/core/reporter-ui` adds `reporterFixLink(report)`, which returns the link only for a fixed or resolved report with a GitHub pull request address, and the `ui.seeFix` string in all five locales.
  - The link sits on the report card, not on the list row, because the row is a button and a link inside a button does not work with a keyboard or a screen reader.
  - If the link is turned on for a private repository, the reporter sees GitHub's sign-in or not-found page when they follow it, and the address shows the repository's name.

  The React Native SDK does not have the "What happened?" step or this link yet; that is a recorded follow-up (plan item B5).

### Patch Changes

- Updated dependencies [b227284]
  - @mushi-mushi/core@1.46.0

## 1.45.0

### Minor Changes

- 36e218b: Experience promise (ADR 0131): a "What happened?" choice on the report screen, and an honest "fix merged" status in My reports.

  - **"What happened?" on the report screen.** Under the description the widget now offers seven optional choices, such as "Nothing happens or it takes forever", "Stuck after an error" and "The numbers or status don't add up", as one keyboard and screen reader radio group, in English and Japanese (other locales show English). The reporter can skip it: Send never waits on it, and a second tap clears a pick. It is not shown for an Idea. Only the chosen value is sent, as the new optional `MushiReport.feeling` (`MushiReportFeeling`; the list is exported as `MUSHI_REPORT_FEELINGS`), and the server keeps it as evidence for triage. On by default; `widget: { feelingStep: false }` turns it off, and `widget: { feelingStep: { labels: { not_expected: '…' } } }` changes the wording of any choice.
  - **"Fix merged · checking it's live" in My reports.** A report whose fix is merged but not yet seen in the app now says so, instead of "Fixed — coming in the next update", and the reporter is not asked to confirm the fix until it is live. The status comes from the new optional `fix_rollout` field (`'checking' | 'live' | 'unproven' | null`) on `MushiReporterReport` from `GET /v1/reporter/reports`; older servers do not send it and the old wording stays. The report timeline gains a `merged` event ("Fix merged — we'll tell you once it's in the app"), and the `fixed` event now reads "Fixed — does it work for you now?". All five locales (English, Japanese, Spanish, Thai, Chinese) are updated.

### Patch Changes

- 47c2c33: The report screen asks one follow-up question per report type. A Bug used to show its quick picks (Crash, Wrong result, Unresponsive, Data loss) above the new "What happened?" choices, so the reporter answered nearly the same question twice. Now a Bug asks only "What happened?", and `intent` is filled from the answer in the reporter's language: "Stuck after an error" sends Crash, "Not what I expected" and "The numbers or status don't add up" send Wrong result, "Nothing happens or it takes forever" sends Unresponsive, and "Something disappeared, went back, or happened twice" sends Data loss. Slow, Looks wrong and Confusing keep their own quick picks, which say where or what, and no longer show "What happened?": the type already says how it felt. No type, Other, and a host type without quick picks still show it. With `widget: { feelingStep: false }`, or a host type that replaces Bug with its own quick picks, the Bug quick picks stay as before. The bundle budget is 97.5 KB gzipped.
- Updated dependencies [699733e]
- Updated dependencies [36e218b]
  - @mushi-mushi/core@1.45.0

## 1.43.0

### Patch Changes

- bc8b169: On a device that has sent reports, a page load reads the "Your reports" list once. The toast about unread updates used to read it a second time.
- Updated dependencies [f2c3edb]
  - @mushi-mushi/core@1.43.0

## 1.42.0

### Minor Changes

- 0aa4edc: New option `analytics.idleTimeoutMs`, off by default: idle tabs can stop counting. Set it (for example `1_800_000`, 30 minutes, the usual analytics session timeout) and a visible tab nobody has used for that long stops sending its once-a-minute session heartbeat, so an open, forgotten tab no longer stretches session length or sends a request every minute for as long as it stays open. The next click, key, scroll, touch or pointer move resumes it: the same session when its last request was within the timeout, otherwise a new session (a new session id and `session_start`). The same rule decides a tab that comes back from hidden or from the back/forward cache. Closing a tab that already went idle sends no `session_end`, so the idle stretch is not counted as time on the page. Values below 60,000 ms are raised to 60,000. Unset or `0` keeps the earlier behaviour exactly: a visible tab sends heartbeats for as long as it is open, and a tab back from hidden carries on its session.
- ea0bea3: Widget switch (ADR 0122). The app's owner or admin can turn the widget off on the app's sites from the console (Health > Safety stops > Widget on your sites), for every SDK version or only listed versions. The Mushi operator can do the same for every app during an incident. The runtime config (`GET /v1/sdk/config`) then carries `paused`, and this SDK unmounts the widget, stops capture and polling, and stays off on that device until a later config lifts the pause (at most 24 hours without a fresh config confirming it). It fails open: a config that cannot be read never turns the widget off. Nothing changes unless someone turns the switch on. `runtimeConfig: false` opts a site out, as it does for every console setting.

### Patch Changes

- f1a80bc: A report sent while the page still has a revoked or changed project key is kept, not dropped. The server answers 401 (`INVALID_API_KEY`); the widget used to call that a quota or billing problem and lose the report. Now the reporter reads "This app's Mushi key was revoked or changed; your report is saved and will be sent when it's fixed.", the report waits in the offline queue, and the queue retries with a growing wait (1 minute, doubling to 30 minutes) until the page has a valid key, without charging those tries against its give-up limit. Queued reports still leave after 24 hours, as before. A 403 (a key without the report scope) is still dropped at once. Upgrade: nothing to change. Rollback: pin the previous version; queued rows are kept in the same format.
- 8803011: The core bundle is 470 B smaller (gzipped) and back under its 96 kB budget. Seven built-in locale strings the widget never shows are gone from all five languages: `widget.title`, `widget.submit`, `widget.submitted`, `widget.error`, `step3.elementButton`, `assistant.hubDescription` and `flows.featureRequest.label`. Their keys stay in `MushiLocale`, now optional and `@deprecated`, so code that sets or reads them still compiles; `getLocale()` (from `@mushi-mushi/web/i18n`) no longer returns these strings. The widget looks and behaves the same.
- f1a80bc: Typing in the report widget no longer sets off the host app's keyboard shortcuts. A keystroke inside the widget's shadow DOM used to reach the page as if it came from a plain `<div>`, so an app with single-key shortcuts (1-9 to switch sections, `?` for help) acted on it and the character was lost: typing "500" could move the page and leave "00" in the report. Key events (`keydown`, `keypress`, `keyup`) from inside the open panel now stop at the panel, after the widget has handled Escape, Ctrl/Cmd+Enter, Tab and the arrow keys. Keys typed in the page itself are unchanged.
- Updated dependencies [ab7069a]
- Updated dependencies [f1a80bc]
- Updated dependencies [0aa4edc]
- Updated dependencies [ea0bea3]
  - @mushi-mushi/core@1.42.0

## 1.41.0

### Minor Changes

- fa57067: Screenshots now mask what people typed into form fields by default. Text inputs, textareas, selects and `contenteditable` areas show dots of the same length, in DOM screenshots and in tab-share captures. Labels, placeholders and buttons stay readable. To keep the values, set `privacy: { unmaskInputs: true }`. Password and card fields stay blacked out either way. React Native capture is not covered by this change.

### Patch Changes

- fa57067: The in-app assistant now says "The assistant isn't set up yet." when the app has no AI key for it, instead of asking the user to check their connection. The "File a report instead" link stays.
- 366fe80: npm descriptions and READMEs now open with one sentence: "The bug button for apps built with AI." Each package then says what it is (ADR 0075). The MCP registry card matches the @mushi-mushi/mcp npm card, and the MCP docs index carries the new landing description.
- 366fe80: Rage-click detection no longer fires on clicks a person repeats on purpose: selecting text (a drag, or a double or triple click), tapping while a list scrolls, stepping a number (`input[type=number]`, `role=spinbutton`, the +/− buttons beside them, increment and decrement controls), and playing or pausing audio and video. Three quick clicks on a button that does nothing still open the reporter.
- e63c3b1: The widget now has a capture switch. When Mushi takes its own screenshot of a page for Screens, the report sheet stays hidden and never opens, and automatic prompts do not run. The switch is on when `window.__MUSHI_CAPTURE__` is `true`, when `sessionStorage['mushi:capture']` is `'1'`, or when the address carries `mushi_monitor`. Before, a website check could photograph the "Send feedback" sheet over the page, and the review blamed the app for it.
- fa57067: The Ask tab now always says it is an AI assistant ("You're chatting with an AI, not a person. Answers can be wrong.", translated in every SDK language), shown once above the thread, above the thread on web and React Native. Operators can still set the tab label and greeting; they cannot replace or hide this notice. Each AI reply in the web widget carries `data-ai-generated="true"`, and `MushiAssistantReply` gains optional `ai_generated` and `model` fields that the server now returns.
- fa57067: The widget says when an AI is talking or wrote the text (EU AI Act Art. 50). The Ask assistant always shows "You're chatting with an AI, not a person." above the conversation, even when the host sets its own greeting, and its answers carry `data-ai-generated`. In "Your reports", a title the classifier wrote is marked, and one line under the list says the titles are written by AI. The lines come in English, Spanish, Japanese, Thai and Chinese; a custom locale without them falls back to English. `MushiReporterReport` gains the optional `title_ai_generated` field.
- Updated dependencies [fa57067]
- Updated dependencies [366fe80]
- Updated dependencies [fa57067]
- Updated dependencies [fa57067]
- Updated dependencies [fa57067]
  - @mushi-mushi/core@1.41.0

## 1.40.0

### Minor Changes

- 7b51ddb: The report panel is now graphical (ADR 0070). Reporters pick what the report is about from six colour-coded tiles with icons (Bug, Slow, Looks wrong, Confusing, Idea, Other), and the picked type tints the panel header and sets a matching prompt in the text box ("What did you do, and what happened?" for a bug). The length check is a small ring under the text box that counts down; Send is never greyed out, and pressing it too early turns the ring red and puts the cursor back in the text box. Screenshot and "point at it" are icon buttons, and an attached screenshot shows as a thumbnail. The beta notice is a "Beta" chip in the header that opens on tap, the privacy note is one line with a lock, and the success view draws a check with "Got it" and the reply-time chip. The panel edge is darker by default so a light panel stays visible on a light page (WCAG 1.4.11); `--mushi-border` still overrides it.

  `@mushi-mushi/core` adds `MUSHI_REPORT_TYPE_COLORS` and `MUSHI_REPORT_TYPE_WASH`, the tile colours for light and dark mode (every pair is tested for WCAG AA). The web bundle budget goes from 89.8 KB to 94 KB gzipped: the tiles' CSS, the icons and the per-type prompts in five languages add 4.1 KB.

  New optional locale keys (`panel.privacyShort`, `typeQuestion`, `prompts`, `charsLeft`, `ready`, `delivered`); a custom locale without them falls back to English. The Japanese panel title is now 「フィードバック」, short enough for one line.

  `@mushi-mushi/mcp`: the docs index is regenerated for the updated theming page and ADR 0070.

### Patch Changes

- Updated dependencies [7b51ddb]
  - @mushi-mushi/core@1.40.0

## 1.39.2

### Patch Changes

- b2573c9: Reopening the report panel right after sending now starts a fresh report. Before, closing and reopening within half a second of Send jumped the new panel to the previous report's "sent" receipt and cleared what the reporter had typed.

## 1.39.1

### Patch Changes

- 48f44f6: - **The README's brand example no longer locks the look in code.** It sets only the app's identity (project id and key), says that look and position come from the console and that a value set in code wins (ADR 0068), and shows locking the accent and corner in code as a separate example.

## 1.39.0

### Minor Changes

- ef79529: - **Your code now wins over the console for the widget's look.** If `Mushi.init({ widget: … })` (or a `data-*` attribute on the script tag) sets `position`, `theme`, `triggerText`, `accent`, a banner field or any other widget option, that value is used even when the console sets the same option; the console fills only what your code leaves out (ADR 0068). Before, the console won for position, theme, trigger text and the banner fields. **To let the console decide an option, remove it from your code.**
  - **The console can set the widget's brand colour.** A colour saved in the console (or with `mushi widget set --accent`, or the MCP tool `set_widget_settings`) arrives as `widget.accent` with a black or white `widget.accentText` that Mushi checked for contrast; the two always apply together. Auto (no colour) keeps matching your site as before.
- facd8c1: - **More settings on the script tag** — `data-accent`, `data-accent-text`, `data-locale` and `data-hide-on-routes` (comma-separated), so Lovable, Bolt and plain HTML sites can brand the widget without code.
  - **Script tag typos no longer slip through** — every attribute is checked. A value the widget does not take is skipped with one console warning naming the attribute and the values it accepts; it never throws or breaks the page.
  - **Route rules take simple globs** — `hideOnRoutes: ['/admin/*', '/blog/**']`. An entry without `*` still matches anywhere in the path, exactly as before.
  - **Text on your accent stays readable** — when `accentText`, `data-accent-text` or a CSS `--mushi-accent-fg` is under 3:1 contrast on the accent, the widget uses black or white instead and says so in `Mushi.diagnose().warnings` (and in the console with `debug: true`). Your accent colour itself is never changed. A CSS `--mushi-accent` now also gets matching text colour instead of the panel background.
  - **oklch and lab accents are measured correctly** for these contrast checks.
  - `MushiDiagnosticsResult` gains an optional `warnings` list (core).
  - New docs page: [Theming the bug widget](https://kensaur.us/mushi-mushi/docs/sdks/theming), with all 13 `--mushi-*` CSS tokens, now guarded by a test.
  - The core web bundle budget moves from 89.2 KB to 89.8 KB gzipped for these checks (the script tag parser only ships in the script tag file).

### Patch Changes

- bdaa2dd: - **Closing the panel mid-screenshot sends nothing.** Thanks to [PeepSo](https://peepso.com), whose question led to these tests. With a host `screenshotProvider` the panel stays on screen while it captures, so the reporter can close it before the capture returns. The late screenshot then went out unseen with their next report, and a Send pressed in the closed panel could still post whatever they had started typing after reopening it. Every report now opens with no screenshot attached, a capture that lands after its panel closed (automatic, button, tab share or Mark up) is thrown away, and a Send from a closed panel stops there.
- Updated dependencies [facd8c1]
  - @mushi-mushi/core@1.39.0

## 1.38.0

### Minor Changes

- c98879e: - **A screenshot is never sent without the reporter seeing it.** With `capture.screenshot: 'on-report'`, pressing Send took the screenshot and sent it in the same moment, so the reporter never saw it. Send now takes it, shows it with Mark up and Remove and the line "Check the screenshot below, then press Send again", and the second Send sends it. Thanks to [PeepSo](https://peepso.com) for flagging this.
  - **A removed screenshot stays removed.** With `'auto'` or `'on-report'`, pressing Remove and then Send took a new screenshot and sent it. Remove now holds until that report is sent or closed.
  - **The selected element's text follows the privacy rules.** Pointing at an element sent up to 200 characters of its text unscrubbed, even inside `data-private`. Text from inside (or around) a redacted, masked or blocked area is now left out, and the rest goes through the PII scrubber.

## 1.37.3

### Patch Changes

- 3f060d3: Reports now keep the error that caused a bug. Uncaught errors and unhandled promise rejections are recorded in the console log: an exception thrown in an event handler never passes through `console.*`, so it was missing. An `Error` passed to `console.error` (for example `console.error("save failed", err)`) is recorded as its name and message with its stack, where it used to be stored as `{}`.
- 56dd276: Screenshots attached to reports now show what the user was looking at.

  - **Scroll position** — the capture shows the part of the page the user had scrolled to, including pages that scroll inside an app shell (`<main>`) and sticky headers. It used to always show the top of the page.
  - **Layout** — sections above the viewport keep their live size, so the visible part no longer drifts out of frame on long pages. Each stylesheet's own text is used, in document order. Chrome's CSSOM dropped `font: … var()` shorthands, and the old order broke `@layer` cascades. CSS-in-JS rules added with `insertRule` are kept.
  - **Images and canvases** — they are embedded at their natural size and keep transparency, so pixel sprites no longer turn into black boxes. CSS background images (sprites, hero art, icons) are embedded too. Running animations keep their current frame. Unreadable media becomes a grey box of the same size.
  - **Hidden stays hidden** — what the page hides (display, visibility, opacity) stays hidden, so hover-only buttons no longer show up.
  - **Pages that failed outright** — pages with a `--` comment, framework attribute names (`@click`, `:href`) or control characters in text no longer fail with reason `error`.
  - **Speed and size** — off-screen media is never read. The capture code is a separate chunk that loads with the first screenshot, so the core bundle is smaller (88.5 KB budget).

## 1.37.0

### Minor Changes

- fd05f9a: **`setDiagnosticsProvider()`** attaches your app's own diagnostics (load timings, recent errors, connection) at the moment the reporter presses Send. The function gets 300 ms, its strings are scrubbed for personal data, and the result is size-capped. A slow or throwing provider never blocks or drops the report. Its keys merge into the report's metadata, and triage now reads `screenLoading` / `timings` lines as evidence.

  React Native also gets:
  - **App version.** `reports.app_version` now comes from the new `appVersion` option, then `expo-application` (version and build) or `react-native-device-info`. It never falls back to the OS version, which made Expo apps report Android's `36`.
  - **`loadMyReports()`.** It resolves `null` when the list could not be loaded, so the report sheet shows an error with Retry instead of "no reports". `listMyReports()` keeps returning `[]` on failure.

### Patch Changes

- Updated dependencies [fd05f9a]
  - @mushi-mushi/core@1.37.0

## 1.35.0

### Patch Changes

- f318574: Stopping a Journeys recording window now takes effect on the next page load. With `trackSessions: 'on-demand'` the SDK reads its settings past the browser's HTTP cache, which could keep serving a stopped window for up to about 6 minutes. Apps on the default setting keep the cached read. The core bundle budget goes from 25.9 to 26.0 kB for this option.
- Updated dependencies [f318574]
  - @mushi-mushi/core@1.35.0

## 1.34.1

### Patch Changes

- 0bc9bde: `trackSessions: 'on-demand'` now decides from the freshly fetched runtime config only. The cached copy the SDK applies on load could still hold a recording window that had been stopped in the console, so a returning visitor kept recording until the window's original end time. If the fetch fails, nothing is recorded.

## 1.34.0

### Minor Changes

- d597fb0: New `trackSessions: 'on-demand'` for the Journey optimizer. In this mode the SDK sends no session, heartbeat or page-view request until you ask for one. You can open a recording window on the console's Journeys page (for 1 hour, 1 day or 1 week, for 10%, 50% or all visitors), or open your app with `?mushi_journeys=1` to record your own tab. Each device is drawn into or out of the sample once and keeps that result, so a visitor is never half recorded. The check uses the runtime config the SDK already loads, so outside a window it adds no request. `true` (the default) and `false` work as before.

### Patch Changes

- d597fb0: New npm description and README hero (ADR 0058): Mushi Mushi is one place to improve AI-built apps. It fixes bugs, smooths the journeys people take through the app and cleans up the code, from your editor. Bug fixing is now one of three pillars instead of the whole product. No API changes.
- Updated dependencies [d597fb0]
- Updated dependencies [d597fb0]
  - @mushi-mushi/core@1.34.0

## 1.33.8

### Patch Changes

- b6062d2: The Japanese widget text reads more naturally. It says 報告 throughout, uses a consistent polite tone, and no longer shows developer words (要素, ペイロード, キュー, API, Billing) to the people reporting a bug. No keys or placeholders changed.

## 1.33.7

### Patch Changes

- 7f3dd9a: The widget's footer mark now uses the product's full name: "Bug reports by Mushi Mushi" (and the same in Japanese, Spanish, Thai and Chinese), matching the terms and the console settings page.

## 1.33.6

### Patch Changes

- 184d4ea: The README and the npm description now use the full product name, Mushi Mushi, everywhere instead of a shortened "Mushi". In `@mushi-mushi/mcp`, `search_mushi_docs` and `get_mushi_doc` also return the updated docs pages and the corrected auto-fix-loop blog post.
- Updated dependencies [184d4ea]
  - @mushi-mushi/core@1.33.6

## 1.33.3

### Patch Changes

- 271abb8: The npm pages now open with what the package does, how to install it, a short example that matches the current API, and a link to its docs page. The examples that named options or functions the SDKs no longer have are corrected.
- 15ba9ce: The widget no longer says "Sent" when a report never left the device. When the pre-filter, an on-device classifier, `sampleRate`, the host's `beforeSend` or the SDK's own send limiter stops a report, the reporter stays on the report step with their text and attachments and sees a plain "Not sent" line saying why. The submit outcome carries `failureKind: 'blocked'` or `'throttled'` for these cases.
- Updated dependencies [271abb8]
  - @mushi-mushi/core@1.33.3

## 1.33.1

### Patch Changes

- f220653: Comment-only change: no code changed in these packages. Helpers that are exported only so the package's own tests can reach them now carry an `@internal` doc tag. None of them is reachable from a package entry point, and the published type declarations differ only by that comment.
- Updated dependencies [f220653]
  - @mushi-mushi/core@1.33.1

## 1.33.0

### Minor Changes

- 5ad0452: The floating launcher takes far less room on phones and no longer covers a host's bottom tab bar.

  - `trigger: 'edge-tab'` is now a 22×48px tab flush with the screen edge, inside the safe area, with a 44px-wide tap area. It used to draw a 44×88px card. A horizontal `inset` or `anchor` value no longer moves the tab off the edge; it still places the panel.
  - On phones (768px wide or less), `trigger: 'auto'` draws the edge tab instead of the 52px round button. Hosts that shaped the button themselves (a left or right `anchor` or `inset`, `draggable`, or a word `triggerText`) keep it. Set `mobileTrigger` to choose either way.
  - New `avoidFixedBars` (default `true`): the launcher, panel and toasts lift above fixed or sticky elements that touch the bottom of the viewport. The lift is a floor, so an `inset.bottom` or `anchor.bottom` that already clears the bar wins.
  - New `tuckOnScroll` (default `true`): the launcher fades while the page scrolls, and the edge tab slides mostly off its edge. It never tucks while focused or while the panel is open. It is ignored when `smartHide.onScroll` is set.
  - The edge tab can be dragged up and down its edge, or nudged with the arrow keys, even without `draggable`. The position is saved per site, separately from the FAB position, when a drag ends rather than on every move. `draggable: false` still pins it. Dragging never goes below a detected bottom bar.
  - New `dismissible` (default `true`): the report panel offers "Hide the bug button for this visit". It lasts until the tab closes, also through `Mushi.show()` calls; `Mushi.open()` still works.
  - The launcher's pulsing dot now stops under `prefers-reduced-motion`.
  - Core: the widget config types gain `mobileTrigger`, `avoidFixedBars`, `tuckOnScroll` and `dismissible`, and `MUSHI_GEOMETRY.edgeTabWidth` is now 22 (the drawn width of the tab).

### Patch Changes

- c37eff3: The banner pill now reads "Feedback" by default, not "Beta" (`MUSHI_COPY.bannerLabel`, and the web banner's rich layout).
  Apple rejected an app under guideline 2.2 partly because of a "Beta" pill in a production build: beta testing belongs in TestFlight.
  Pass `bannerConfig.label` to set your own text, or `label: false` to hide the pill. React Native's `MushiBanner` reads the same default from core.
- 5ad0452: `Mushi.getTier()` no longer answers one user's rewards tier for another. The tier was cached for 5 minutes without noting whose it was, so when one person signed out and another signed in on the same page, the second person saw the first person's tier and badge until the cache expired. The cache is now kept per user.
- Updated dependencies [c37eff3]
- Updated dependencies [5ad0452]
  - @mushi-mushi/core@1.33.0

## 1.32.3

### Patch Changes

- 8378a94: `identifyWithToken()` sends a SHA-256 of the token's `sub` as the session `user_id_hash`, not the raw subject, and clears it on logout.
  The shared history patch wraps whatever `history.pushState` / `replaceState` was installed before it, so a host router or analytics wrapper keeps seeing navigations and is restored on teardown.
  An `XMLHttpRequest.send()` that throws synchronously no longer leaves its correlation id stamped on every later console entry.
  A `screenshotProvider` result that is not a `data:image/` URL, such as a native `file://` URI, is ignored with a warning instead of being attached and dropped by the server.
  A report the user opened themselves no longer resets the proactive prompts' dismissal streak.
  If the rewards activity listeners fail part-way through setup, the next init installs them again instead of skipping them for the rest of the session.
  `Mushi.init()` accepts a config without `projectId` / `apiKey` (`MushiInitConfig`) when env vars supply them, and the widget's recorder hooks are tagged `@internal`.
  `avoidSelectors` only moves the widget away from elements in the half of the viewport it is anchored to, so an avoided top header no longer pushes the default bottom-anchored trigger and panel off-screen (and a bottom tab bar no longer does the same to a top-anchored one).
  `createTimelineCapture()` no longer throws without a DOM (SSR or headless); it skips the click and hashchange listeners and still records `setScreen()` entries.
  Calling `open()` again on an `XMLHttpRequest` that is still in flight no longer leaves the aborted request's correlation id stamped on later console entries.
- a3224b7: The banner pill now reads "Feedback" by default, not "Beta" (`MUSHI_COPY.bannerLabel`, and the web banner's rich layout).
  Apple rejected an app under guideline 2.2 partly because of a "Beta" pill in a production build: beta testing belongs in TestFlight.
  Pass `bannerConfig.label` to set your own text, or `label: false` to hide the pill. React Native's `MushiBanner` reads the same default from core.
- 11e2176: `bannerConfig.zIndex` now works. The widget's host element used to sit at z-index 99999 and capped everything inside it, so the banner covered your own sheets and dialogs whatever number you gave it. Set it below your overlays (for example `130` under a `200` sheet) and they cover the banner. The launcher and panel keep their own `zIndex` (default 99999, panel one above).
  Report types you pass in `categories` with a built-in id (`slow`, `visual`, `confusing`) now relabel that chip instead of showing a second copy of it after "More…". "More…" only appears when there are other types to show.
  The session tracker sends far fewer requests. Opening and closing a sheet that pushes a history entry on the same page no longer counts as a page view, closing a tab sends one `session_end` instead of two, and heartbeats pause while the tab is hidden. One minute of reading went from about 10 requests to 2. Session durations are measured the same way as before.
- Updated dependencies [8378a94]
- Updated dependencies [a3224b7]
- Updated dependencies [11e2176]
  - @mushi-mushi/core@1.32.3

## 1.32.2

### Patch Changes

- d5849a1: `denyUrls` / `allowUrls` now work for `captureException()`. They match the script URL of the frame that threw, read from the stack unless you pass `metadata.filename`. Before, `allowUrls` dropped every `captureException()` call that didn't pass a filename. A `/g` or `/y` RegExp filter now matches on every call, not every other one. On pagehide the SDK replays only a POST that is still in flight, not one already delivered. MCP `check_sdk_version` reads a package.json range such as `^1.27.0` as its version.
- b1bcc44: `denyUrls` and `allowUrls` now apply to unhandled promise rejections too. A rejection has no `filename` the way an error event does, so these filters used to let every rejection through. The SDK now reads the script URL from the innermost stack frame of the rejected `Error`.
- Updated dependencies [b1bcc44]
- Updated dependencies [d5849a1]
  - @mushi-mushi/core@1.32.2

## 1.32.1

### Patch Changes

- db20d23: A host `trigger: 'manual'` or `'attach'` now keeps its launcher when the console sets one. A console `banner`, `auto` or `edge-tab` used to replace it, so an app that draws its own "Report a bug" button got a second, SDK-drawn banner. Only an explicit console `hidden` still applies, so the console can still hide the widget.

## 1.32.0

### Minor Changes

- ead9f42: The bug widget and reporter updates now speak Simplified Chinese. `locale: 'zh'` (or a `zh-*` browser language) used to fall back to English, so a Chinese-language app showed English buttons around its own Chinese categories.

### Patch Changes

- Updated dependencies [ead9f42]
  - @mushi-mushi/core@1.32.0

## 1.31.2

### Patch Changes

- 9556ab2: Shorter READMEs with a diagram of how the package fits, a copy-paste quick start and a table of what is inside. Fixes three wrong examples: the Node handlers and `attachUnhandledHook` take `{ client }` (Hono's handler also takes `next`), and `useMushi()` has no `open`, `close` or `setUser`.
- 2b66be6: Pages using the widget no longer fail to build under Turbopack (Next 16's default dev bundler) with "Module not found: Can't resolve 'rrweb'". The optional session-replay import is now marked `webpackIgnore`, which both webpack and Turbopack leave to the runtime, so apps without `rrweb` installed load normally and replay stays off.
- Updated dependencies [9556ab2]
  - @mushi-mushi/core@1.31.2

## 1.31.1

### Patch Changes

- 90d0603: Vite apps without `rrweb` installed no longer fail to load the SDK. Vite's dependency pre-bundle folded the SDK's optional rrweb lookup into a literal `import("rrweb")`, so the dev server answered "Failed to resolve import \"rrweb\"" on 1.31.0. The lookup now stays a runtime import, and replay falls back to click capture as documented.

## 1.31.0

### Minor Changes

- 5ad0800: New reporter-loop methods on the Mushi instance: `getReporterUpdates()`, `markReportRead(id)`, `onReporterUpdate(cb)` (draw your own unread badge; it refreshes with the inbox), `getNotificationPrefs()` / `setNotificationPrefs({ email })` (email updates with double opt-in — a confirmation email goes out first, every email has one-click unsubscribe) and `subscribeReporterPush()` (call it from a "Notify me" click; needs `notifications: { webPush: { serviceWorkerPath } }` and push turned on for the project). Nothing is opted in by default; offer email or push only when `/v1/sdk/config` says the project has them.
- 5ad0800: The widget is now one screen, looks like part of your app, and keeps reporters in the loop (Plan 018, Phase 1).

  - **One-screen report.** The 3-step category → intent → details flow is gone. Reporters type first, optionally pick a type chip (Bug, Slow, Looks wrong, Confusing, Idea, plus your own categories under "More…"), optionally narrow it with a sub-chip, attach a screenshot or point at an element, and press Send. `minDescriptionLength` now defaults to 8 (halved for Japanese, Chinese and Korean); an element the reporter picked, or a screenshot they asked for, also enables Send. With no chip picked the report is sent as `category: 'other'` and the classifier assigns the type.
  - **Looks like your app.** The panel uses your page's font and system light/dark colours. The accent comes from `widget.accent`, then your `--mushi-accent`, `accent-color` or `<meta name="theme-color">` (a page colour that would vanish against the panel is ignored). Every colour is a `--mushi-*` CSS token you can set on `:root` or `#mushi-mushi-widget`, and CSS wins over JS config. The banner now defaults to the `subtle` variant; `brand` and `neon` are opt-in.
  - **Your reports.** A header pill opens the list with an unread badge. Rows show a plain-English status ("Looking into it", "Waiting on you", "Fixed in v1.4"), the reporter's own type and page, and the news: the developer's words or "Update to v1.4. Does it work for you now?". Internal statuses, categories and severities are never shown. The detail view shows the report, a timeline, developer replies, "Yes / Not yet" on fixes, and a composer whose replies appear at once ("Sending…", then sent, or "Failed · Retry"). Opening a report marks its updates read.
  - **Toast on the next visit.** When a device's reports have unread updates, one toast appears near the launcher ("The developer replied to your report"), at most once per session and per 24 hours, wherever the launcher is allowed. Turn it off with `notifications: { toast: false }`.
  - **Email and push, opt-in only.** The receipt and the report view offer "Get updates by email" (never pre-ticked; the address is prefilled from `identify()` only with `notifications.emailFromIdentity`) and, when you pass `notifications.webPush: { serviceWorkerPath }`, a "Notify me" button that asks for browser permission from the click. Each appears only when your project offers that channel (`/v1/sdk/config` → `reporter`); `notifications.email: false` hides the email box.
  - **Uses the new reporter routes, works with old servers.** Report detail, mark-read and the toast feed use `GET /v1/reporter/reports/:id`, `POST …/:id/read` and `GET /v1/reporter/updates`; against a server without them the widget falls back to the comments call and the in-app notification routes.
  - **Less polling.** The reporter list is checked every 5 minutes while the page is visible (was 60 s), plus when the tab becomes visible, and never from a device that has not filed a report.
  - **Smoother and more accessible.** The panel is built once and patched region by region, so a poll or a config update no longer rebuilds what the reporter is typing. Focus moves into the dialog, Tab stays inside, Escape closes (or goes back from a report), focus returns to the launcher, chips are a roving radio group, and "Sent" / reply status / errors are announced. All motion respects `prefers-reduced-motion`.
  - New on the `Mushi` instance, for hosts that draw their own badge or controls: `getReporterUpdates()`, `markReportRead(id)`, `onReporterUpdate(cb)` (returns an unsubscribe), `getNotificationPrefs()`, `setNotificationPrefs({ email, channels })` and `subscribeReporterPush()` (call it from a click). Config gains `notifications: { toast, email, emailFromIdentity, webPush }`.
  - `MushiLocale` gains a `panel` section; keys used only by the retired steps are now optional and deprecated.

### Patch Changes

- 5ad0800: Screenshots no longer come out blank on pages with entrance animations. CSS animations never run inside the SVG image the capture draws, so elements with fade-in keyframes stayed at opacity 0 and the whole capture was transparent ("This browser can't capture the page"). The capture now freezes animations and transitions after every page style, so it shows the settled page the reporter sees. The capture canvas also asks for `willReadFrequently`, which silences Chrome's Canvas2D readback warning. Short pages no longer come out half black: the page background now fills the whole capture, as it does on screen.
- Updated dependencies [5ad0800]
- Updated dependencies [5ad0800]
  - @mushi-mushi/core@1.31.0

## 1.30.0

### Patch Changes

- f48d15b: Widget polish from live QA on Windows Chrome:

  - Screenshots work in Chrome again. Chrome taints the canvas when a foreignObject SVG is loaded from a `blob:` URL, so every capture failed; the capture now uses a `data:` URL, which also passes CSPs whose `img-src` allows `data:` but not `blob:`. When the host's CSP blocks `data:` too, the reason reads "This site's security policy blocks screenshots."
  - After a failed capture the reporter can choose "Share this tab instead": a user-consented `getDisplayMedia` tab capture that grabs one frame and stops the share at once. It loads on demand, as does screenshot markup: the ESM build now code-splits those two into `dist/chunks/`.
  - Screenshots always black out `input[type="password"]`, `input[autocomplete^="cc-"]`, `[data-private]` and `[data-mushi-mask]` before any pixel exists, in both the DOM capture and the tab share. `privacy.redactSelectors` now adds to that baseline, replacing only the `[data-mushi-redact]` default; previously a host's own list silently dropped password redaction.
  - The "Mushi SDK x · latest is y · Update @mushi-mushi/web" notice no longer appears to end users. Under the default `outdatedBanner: 'auto'` it shows only on a dev host (localhost, loopback, `*.localhost`, `*.local`, `file:`) or with `debug: true`. `'banner'` still shows it everywhere, and `'console-only'` keeps it out of the widget; the console warning is unchanged.
  - Report threads no longer sit on "Loading thread…" forever. Core's reporter-inbox requests go through the same client path as every other call, with a timeout and retries, and resolve `{ ok: false }` instead of hanging or rejecting. They stay outside the circuit breaker in both directions, so a flaky inbox can never push report submissions into the offline queue. Reporter replies are no longer replayed on `pagehide`.
  - The thread paints its summary at once and shows comment placeholders while the comments load. A load failure shows an error with "Try again". Replies, fix confirmations and reopens keep the conversation on screen and stay on the thread; their errors appear beside the composer. The composer is pinned in a footer, so Reply can't be clipped.
  - A background re-render (runtime config, rewards, inbox poll) no longer swallows a click: renders are deferred while a pointer is down inside the panel.
  - Feature requests now send `userCategory: 'feature'`, so they land as `reports.user_category = 'feature'` instead of a generic `other`, whether they come from the ✨ card or from Other → Feature request. A host's custom category id still wins. The details step's placeholder and starter chips follow the mode: feature, bug or other.
  - The shortcut hint reads "Ctrl + Enter" outside Apple platforms and is localized.
  - The description counter shows "N more characters" until the minimum is met, then `length/4000`. It used to show length over the minimum, such as "397/12".
  - A failed screenshot shows why: permission blocked, browser unsupported, blocked by another site's content, blocked by the site's security policy, timed out, or generic. The button becomes "Try again". The `mushi:screenshot_failed` document event can now carry `timeout`, `unsupported` and `csp`; these used to arrive as `error`.
  - The success step is titled "Thanks — report received". A rate-limited, queued or failed send gets its own title instead. The step shows the receipt id and a localized date-time with time zone, has a Done button and no Back button, and no longer closes itself after 2.8 s.
  - "Track this report" opens that report's thread in My Reports. It is hidden when there is no reporter inbox, or no report id yet.
  - The stylesheet's comments and insignificant whitespace, and the HTML templates' indentation, are stripped at build time; they used to ship inside string literals that no minifier touches.

- Updated dependencies [f48d15b]
- Updated dependencies [f48d15b]
- Updated dependencies [f48d15b]
- Updated dependencies [f48d15b]
  - @mushi-mushi/core@1.30.0

## 1.29.0

### Minor Changes

- f5e94ce: Add product analytics: `Mushi.track(event, properties)`, `setConsent()`, `getAnonymousId()` and the `analytics` config block (consent mode, per-person sampling, DNT/GPC, PII key filter). Events batch to the new `POST /v1/sdk/events` route and back the console's Users & Funnels page. `@mushi-mushi/react` gains `useMushiTrack()`; `@mushi-mushi/react-native` gains `useMushi().track()` / `setConsent()` (batched, AsyncStorage spill, flush on app background) and `@mushi-mushi/node` gains `client.track(event, { distinctId, properties })` (one `POST /v1/sdk/events` per call, `surface: 'server'`). The shared vocabulary lives in `@mushi-mushi/core` (`MUSHI_EVENTS`, `sanitizeEventProperties`).

  The web widget's `brandFooter` becomes the "Bug reports by Mushi" mark: a new-tab link to the Mushi site carrying `utm_source=widget&utm_medium=powered-by&ref=<hashed project id>` that emits `loop_impression` (once per page) and `loop_click` through the tracker. It is on by default only for Free Cloud projects via the runtime config; an explicit `widget.brandFooter: false` in `Mushi.init` always wins over the remote value.

### Patch Changes

- f5e94ce: Product analytics no longer travel with the reporter token.

  - **Own analytics id.** `Mushi.track()` events are keyed on a random per-project id the tracker creates, stored only once analytics consent is granted. They used to reuse the reporter token, a credential for the end user's report threads. Visitors get a new analytics id once; nothing else changes.
  - **Refused batches are not replayed forever.** A batch the server rejects with a 4xx (bad shape, wrong key, too large) is dropped. Network errors, 429 and 5xx are still kept and resent on the next page.
  - **`page_view`.** `analytics.autoPageviews` now emits `page_view`, the taxonomy name (it emitted `pageview`).
  - **`error.status`.** Failed API calls now include the HTTP status in `MushiApiResponse.error.status` when the server answered.
  - `initSessionTracker`'s `reporterTokenHash` option is renamed `reporterToken` (it always carried the raw token); the old name still works.

- f5e94ce: npm metadata. Each entry package's description is now a short role followed by one shared pitch — "The bug mediator for AI-built apps: plain-English diagnosis + a ready fix, in your editor." — so the `mushi-mushi` card no longer stops mid-word at npm's 255-character cut. The author link points at the maintainer's GitHub account (the Bluesky handle it used to name was never registered), the Node floor is `>=20.19.0` everywhere to match `@mushi-mushi/core`, and the `sentry-alternative` keyword is gone (Mushi runs alongside Sentry). The `funding` field is gone too, because it pointed at a GitHub Sponsors page that is not enabled. `@mushi-mushi/react-native` no longer packs its 60 KB CHANGELOG.
- b1f5b88: Record SPA page views. The session tracker's history patch decided push-vs-replace with `original === history.pushState` _inside_ the wrapper — always false once the wrapper is installed — so no `page_view` was ever emitted from a `pushState` navigation. In `@mushi-mushi/web` it was doubly dead: the shared history patch captures the native `History.prototype.pushState` and replaces `history.pushState`, discarding core's wrapper entirely. Two of five live projects had zero `session_page_views` across more than a thousand sessions each.

  - `@mushi-mushi/core`: the navigation kind is fixed at wrap time; new `patchHistory: false` option for hosts that own the history patch and call `trackPageView()` themselves.
  - `@mushi-mushi/web`: initialises the tracker with `patchHistory: false` and reports `pushState` / `popstate` through its own shared history subscriber, torn down on `destroy()`.

  No API change for hosts. Apps that already call `trackPageView()` from a router hook are unaffected: the web layer only reports history navigations, and a router hook that fires on the same navigation would now double-count — pass `trackSessions: false` or drop the hook.

- f5e94ce: Smaller install. The package no longer ships the repository's `CONTRIBUTING.md`, `CODE_OF_CONDUCT.md` and `SECURITY.md` — 32 KB in every tarball, more than the code in some packages. They are still in the GitHub repository the npm page links to.
- f5e94ce: Session replay with rrweb works in bundled apps, and rrweb is no longer installed for everyone.

  - **New `capture.rrweb` loader.** Pass `capture: { replay: 'rrweb', rrweb: () => import('rrweb') }`. The SDK used to load rrweb with a runtime import that no bundler can see, so in a bundled app replay quietly fell back to recording clicks only. Your own dynamic import is code-split like any other. A global `rrweb` from the UMD script tag still works without a loader, and when `replay: 'rrweb'` cannot load rrweb the SDK now warns once in the console.
  - **Rendered text is masked.** rrweb 2.x ignores the `maskAllText` option the SDK passed, so page text would have been recorded in clear. Replay now masks every text node and every input, and blocks `privacy.redactSelectors` (plus password fields and `[data-mushi-redact]`) from the recording.
  - **`rrweb` is an optional peer dependency.** As an optional dependency it was downloaded with every install of `@mushi-mushi/web`, about 8 MB of replay code most apps never load. Apps that use `replay: 'rrweb'` now install it themselves: `npm install rrweb`.

- f5e94ce: `unpkg` and `jsdelivr` now point at `dist/mushi.loader.global.js`, so `https://cdn.jsdelivr.net/npm/@mushi-mushi/web@1` and `https://unpkg.com/@mushi-mushi/web@1` serve the self-initialising script-tag loader instead of the CommonJS bundle, which throws inside a `<script>` tag.

  The exports map nests `types` under `import` and `require`, so CommonJS consumers get the `.d.cts` declarations instead of ESM types (the "masquerading as ESM" resolution error), and `typesVersions` resolves the `test-utils`, `i18n`, `otel` and `headless` subpaths under `moduleResolution: "node"`. The loader's 1.2 MB source map is no longer packed.

- Updated dependencies [f5e94ce]
- Updated dependencies [f5e94ce]
- Updated dependencies [f5e94ce]
- Updated dependencies [f5e94ce]
- Updated dependencies [b1f5b88]
- Updated dependencies [f5e94ce]
- Updated dependencies [f5e94ce]
- Updated dependencies [f5e94ce]
  - @mushi-mushi/core@1.29.0

## 1.28.0

### Patch Changes

- bb64f3c: Localize the last hardcoded-English widget strings: the "More issue types / {n} more" progressive-disclosure toggle, the beta strip's default message + "Reports go to {email}" contact hint + aria-label, and the "What's new in {version}" changelog summary now come from the widget locale (en/ja/es/th). A Japanese-locale widget no longer shows a mixed-language category step.
- Updated dependencies [4af54f0]
- Updated dependencies [73d4c89]
- Updated dependencies [4af54f0]
  - @mushi-mushi/core@1.28.0

## 1.27.0

### Minor Changes

- 76ec932: **SDK: PII scrubbing, XHR capture, hash-router inventory, and Node middleware hardening**

  ### @mushi-mushi/core
  - New `scrubUrl(url, options?)` export: scrubs sensitive query-param keys (`token`, `password`, `api_key`, `secret`, `auth`, `session`, `email`, `phone`, `ssn`, JWT-shaped values under innocent keys) to `[Scrubbed]`, decodes percent-encoding before matching, handles hash-router query fragments (`#/path?query`), and never throws on malformed input.
  - New `scrubPii(text)` export: redacts emails → `[REDACTED_EMAIL]`, phones → `[REDACTED_PHONE]`, JWT-shaped tokens (three dot-separated `eyJ…` segments) → `[REDACTED_JWT]`, SSNs → `[REDACTED_SSN]`, and CC-shaped strings → `[REDACTED_CC]`.

  ### @mushi-mushi/web
  - **Global XHR capture**: `init()` now patches both `XMLHttpRequest` and `window.fetch`. Every network request — including legacy jQuery/axios XHR calls — is captured as a `MushiNetworkEntry` and appears in the Network breadcrumbs tab. `destroy()` removes the patches; if another APM tool (Sentry, Datadog) has since wrapped the same globals the SDK detects the unsafe state and leaves the native references alone.
  - Network entries include `captureMethod: 'fetch' | 'xhr'` and an optional `correlationId` linking to synchronous console errors captured during the same request. URLs are PII-scrubbed at capture time (before truncation).
  - **Hash-router inventory**: `discovery` now subscribes to `hashchange` and stores `'/#' + hashPath` entries so hash-routed SPAs appear in Inventory. `routeTemplates` authored with or without the `/#` prefix are both matched. Hash query params (`#/path?key=value`) are stripped before template matching; param _keys_ (never values) are still collected for filter metadata.
  - Timeline route/href fields are now passed through `scrubUrl` before storage.
  - `beforeSend` hook 2s timeout now applies per-report (not globally).

  ### @mushi-mushi/node
  - `captureReport` scrubs `description`, `environment.url`, `error.message`, and `error.stack` before the payload leaves the process.
  - `mushiExpressErrorHandler` scrubs `req.originalUrl` with `scrubUrl` before embedding it in the report description.
  - `mushiTraceMiddleware` scrubs the request URL for span names and `http.url` trace attributes.
  - `mushiExpressErrorHandler` and `ExpressMiddlewareOptions` are now exported from the main entry point (`@mushi-mushi/node`).

  ### @mushi-mushi/cli
  - `mushi doctor --host-app` (Check 7b) detects `HashRouter`/`createHashRouter`/`location.hash`/`hashchange` in host source files and warns when `/#/`-prefixed `routeTemplates` are missing from the Mushi init call. Advisory-only; runs under `--full` mode.

- b858f5d: Phase 3 SDK capability parity:

  - **`@mushi-mushi/web/otel`** — new subpath: `createBrowserOtelSpanProcessor(mushi, { otelPresent: context })` forwards OTel error spans to Mushi as programmatic reports. Dependency-injection design (caller passes an import from `@opentelemetry/api`) avoids dynamic-import probing that breaks Vite's static analysis. Size-limit gated at ≤5 KB gzip. 16 unit tests.
  - **`@mushi-mushi/web/headless`** — new subpath: zero-widget capture bundle. Exports `createHeadlessCapture({ projectId, apiKey })` (programmatic `captureEvent`/`captureException` over fetch, no DOM mutations), browser capture primitives (`createConsoleCapture`, `createNetworkCapture`, `createPerformanceCapture`, etc.), and the OTel bridge. Size-limit gated at ≤35 KB gzip. 17 unit tests. Both subpaths are tree-shakeable and independently published — applications that skip the widget pay zero widget bytes.

### Patch Changes

- Updated dependencies [b858f5d]
- Updated dependencies [76ec932]
  - @mushi-mushi/core@1.27.0

## 1.26.0

### Minor Changes

- 26e038f: SDK polish from the UI/UX audit pass:

  - **web**: the widget now live-restyles when the OS `prefers-color-scheme`
    changes under `theme: 'auto' | 'inherit'`, and mount is hardened so a host
    page whose `matchMedia` lacks the modern `addEventListener` can never throw.
    Richer banner layout (pill + message + flat actions), `hideOnSelector`
    suppression, submit failure-kind surfacing, and expanded i18n copy
    (en/es/ja/th).
  - **react-native**: banner, bottom-sheet, and floating-button polish;
    `submitReport()` now resolves to a typed failure result instead of
    `undefined` when called before the provider finishes initializing.
  - **core**: additional shared design tokens consumed by the surfaces above.

### Patch Changes

- Updated dependencies [26e038f]
  - @mushi-mushi/core@1.26.0

## 1.25.0

### Minor Changes

- 0d018ba: Add SDK session tracking (session start/heartbeat/end, page views, identity propagation) that powers the new per-project Activity dashboard and portfolio Overview page in the console. Opt out via `trackSessions: false` in `MushiConfig`.

### Patch Changes

- Updated dependencies [0d018ba]
  - @mushi-mushi/core@1.25.0

## 1.24.0

### Minor Changes

- 5ce3db6: Screenshots and the element picker now work on real-world pages: same-origin stylesheets are inlined into the capture (SVG-in-img loads no subresources), silent WebKit failures degrade to "no screenshot" via a decode timeout and blank-canvas detection, and the picker uses a full-viewport capture layer with `elementsFromPoint` and shadow-root descent so iframes and shadow DOM are selectable. When a screenshot is shed for payload size, `report()` returns `screenshotDropped: true` and the widget receipt says so instead of dropping it silently. CLI setup now resolves IDE config directories with `path.isAbsolute`, fixing Zed setup on Windows.

## 1.23.0

### Minor Changes

- 0c1639b: Config presets and loud env diagnostics — a mis-prefixed env var can no longer silently disable the SDK.

  - New `preset: 'minimal' | 'standard' | 'full'` expands to a documented config baseline (your explicit keys always win); `validateConfig` warns loudly about unknown keys and invalid enum values instead of silently ignoring them (suppress with `MUSHI_SILENT=1`).
  - New `diagnoseEnvConfig()` detects near-miss prefixes (e.g. `NEXT_PUBLIC_MUSHI_API_KEY` set in a Vite app) and names the expected prefix for the detected bundler. `@mushi-mushi/web` init errors now include that diagnosis instead of a generic "apiKey is required", so "the repo is added but nothing happens" has an actionable message. Opt out with `MUSHI_SILENT=1`.

### Patch Changes

- Updated dependencies [0c1639b]
  - @mushi-mushi/core@1.23.0

## 1.22.5

### Patch Changes

- 371f057: ## CLI browser sign-in

  - Two-phase token claim: browser waits until the CLI actually picks up the token (`GET /device/status`), fixing "browser says connected, terminal stuck"
  - Per-machine `client_id` stored in `~/.config/mushi/config.json`; a new login on the same machine supersedes older pending approvals
  - Token poll retries on **429** and **408** automatically
  - Re-run validates saved credentials via `GET /v1/sync/whoami` before reinstalling

  ## SDK runtime config & widget
  - Single server normalizer (`_shared/sdk-config.ts`) — explicit-only emission so console defaults cannot clobber host-wired banner trigger or capture flags
  - Client `mergeRuntimeConfig()` preserves host `trigger: 'banner'` when runtime sends default `launcher: 'auto'`
  - Capture flags merge key-by-key; only console-explicit values override host init
  - Report description/email/reply drafts persist across widget re-renders
  - Screenshot and element-picker buttons hide when unavailable; inline error when capture fails

  ## Admin console
  - Shared `runStatusChipTone()` for status chips across pages
  - CLI auth page shows waiting → connected based on actual token claim (stale-tab help after 45s)

- Updated dependencies [371f057]
  - @mushi-mushi/core@1.22.5

## 1.22.4

### Patch Changes

- b0820ca: `installActivityListeners` no longer treats `history.replaceState` as a route change for `screen_view_unique_per_day` activity tracking. Frameworks like Next.js shallow routing call `replaceState` heavily, and counting it would widen the activity signal surface beyond the original rewards contract (pre-history-hub behavior). Only `pushState` and `popstate` are tracked.
- Updated dependencies [b0820ca]
  - @mushi-mushi/core@1.22.4

## 1.22.3

### Patch Changes

- 1d435cf: Centralize History API patching in a single subscriber hub (`history-patch.ts`) so timeline, discovery, breadcrumbs, rewards, and proactive-triggers no longer stack nested `pushState`/`replaceState` wrappers. Fix `Mushi.destroy()` LIFO teardown order (rewards → breadcrumbs → discovery → timeline).

## 1.22.2

### Patch Changes

- 7a7f2db: Fix `Mushi.destroy()` leaving stale global wrappers after teardown. `history.pushState`, `globalThis.fetch`, and `console.error/warn` are now restored with an identity check (only unwrap if our wrapper is still installed), preventing clobbering of Sentry, Datadog, or other instrumentation that wrapped the same globals after Mushi. Teardown order is now LIFO (breadcrumbs before timeline) to correctly unwind the wrapper chain.
- 7a7f2db: Fix rewards activity tracker double-wrapping `history.pushState` on re-init (stack overflow). `Mushi.destroy()` now tears down rewards listeners.
- Updated dependencies [7a7f2db]
  - @mushi-mushi/core@1.22.2

## 1.22.1

### Patch Changes

- 58cadc6: - **Crypto-strong session ids**: the SDK now derives its session correlation id from the WebCrypto capability ladder (CSPRNG) the same way `newUuid()` does, instead of `Math.random()` — falling back to `Math.random` only on runtimes without WebCrypto. Resolves CodeQL `js/insecure-randomness`; a session id is a correlation identifier, not a secret, so behaviour is unchanged. `@mushi-mushi/web` is bumped because its `<script>`-tag global loader inlines `@mushi-mushi/core` and must be rebuilt to ship the fix.
- Updated dependencies [58cadc6]
  - @mushi-mushi/core@1.22.1

## 1.22.0

### Minor Changes

- 8544e22: Harden the SDK so it can't break or visibly thrash a host app — across web, SSR, and native-WebView (Capacitor/Cordova/React-Native) integrations — and make transport resilient on flaky networks.

  **Web (`@mushi-mushi/web`)**

  - **SSR / non-DOM safety:** `Mushi.init()` returns a no-op instance when `document`/`window` are unavailable (Next.js / Remix / Nuxt server components, plain Node SSR) instead of throwing when the widget constructs DOM nodes. A stray server-side init no longer takes down the host page.
  - **Public-API error isolation:** every public method is wrapped so a throw or rejection is logged + breadcrumbed and swallowed with a type-safe fallback. A malformed build or unexpected SDK state can never crash the host (including `diagnose()`, which still resolves to a valid result on the error path).
  - **Screenshot provider fallback:** a custom `screenshotProvider` that returns `null` now falls through to the built-in DOM capturer instead of silently producing no screenshot.
  - **Identify de-duplication:** `identify()` / `identifyWithToken()` skip the widget re-render and rewards/inbox refetch when the same user/token-subject is re-applied — hosts that re-identify on every focus / `visibilitychange` / auth re-check no longer flash the banner or thrash the rewards API.
  - **Runtime-config banner re-assert:** a console-pushed banner change (re-enabled trigger or new copy) clears a stale session dismissal so it actually reappears.
  - **Proactive triggers** no longer force-open the reporter while offline.

  **Core (`@mushi-mushi/core`)**

  - **Endpoint circuit breaker:** after consecutive unreachable failures the API client fast-fails for a cooldown (then half-opens) instead of hammering a down endpoint; fast-failed reports still reach the offline queue. Opt out via `circuitBreaker.enabled: false`.
  - **Configurable transport:** `timeout`, `maxRetries`, and `circuitBreaker` are now exposed on `MushiConfig` and threaded into the API client. `DEFAULT_TIMEOUT` / `DEFAULT_MAX_RETRIES` are exported.
  - **Native-shell detection:** best-effort `capacitor` / `cordova` / `reactNative` flags on `MushiEnvironment.native` (SSR-guarded) so triage can distinguish native-WebView reports from browser ones.

### Patch Changes

- Updated dependencies [8544e22]
  - @mushi-mushi/core@1.22.0

## 1.21.1

### Patch Changes

- 5feac27: # v1.21.1 — Post-release SDK reliability fixes

  - **Rewards listeners install once**: web rewards now wires its route/click/dwell listeners exactly once per page. Previously every `identify()` / `identifyWithToken()` call re-wrapped `history.pushState` and re-added the `popstate`/`click`/`MutationObserver` handlers, leaking listeners and double-counting activity and reward events. Re-identifying a user no longer re-installs DOM hooks.

## 1.21.0

### Minor Changes

- 90bc9d5: Widget UX unification + theming:

  - New `getWidgetPreviewTokens` / `getWidgetThemeVars` exports (with `WidgetThemeVars`) so the console can render an accurate live widget preview from the same theme contract the runtime uses.
  - Banner/accent theming driven by the shared `@mushi-mushi/core` tokens, with all operator-configurable strings HTML-escaped (`escapeHtml`) and accent colours passed through the CSS-injection-safe `safeWidgetHex` sanitizer.
  - i18n coverage for the More-nav overflow, localized assistant/widget strings (en/es/ja/th), open-shadow hook for testability, and a category-step recorder QA hook.

### Patch Changes

- Updated dependencies [90bc9d5]
  - @mushi-mushi/core@1.21.0

## 1.20.0

### Minor Changes

- 3604d25: Add `capture.screenshotProvider` and surface the identified host-app user in the widget.

  - **`capture.screenshotProvider`** — an optional `() => Promise<string | null>` that lets a host (e.g. a Capacitor/WebView app) supply a real pixel-accurate screen grab from a native plugin instead of the built-in DOM-snapshot capturer. The built-in capturer is used as a fallback when the provider throws.
  - **"Reporting as &lt;name&gt;"** — when the host calls `Mushi.identify()` / `Mushi.identifyWithToken()`, the report details step now shows who the report will be attributed to. Cleared when `identifyWithToken(null)` is called.

### Patch Changes

- Updated dependencies [3604d25]
  - @mushi-mushi/core@1.20.0

## 1.19.2

### Patch Changes

- 8a58313: Render the project's app icon in the widget using a favicon-candidate fallback chain (`renderAppIconHtml` + `bindFaviconFallbacks`), and show the host page's favicon in the report-flow header when available. Generic/placeholder favicons are detected and skipped in favor of clean initials, so the widget never shows a broken or default browser icon.

  This ships the app-icon rendering that already landed in source but was never published (the web package was not version-bumped in the previous release).

- Updated dependencies [7b44c97]
  - @mushi-mushi/core@1.19.2

## 1.19.0

### Minor Changes

- a8f183e: Show the captured screenshot as a visible preview with a configurable
  "remove anything sensitive" privacy caption, so reporters can see and consent to
  exactly what gets sent.

  - **core/types**: new `widget.screenshotSensitiveHint?: boolean | string` config.
    `true` (default) shows the localized caption, a string overrides it verbatim,
    `false` hides the caption (the preview + remove control always remain). Travels
    in the `widget` block of `GET /v1/sdk/config`, so it's settable per-host via the
    SDK and remotely via the Mushi console runtime config.
  - **web/widget**: the details step now renders the attached screenshot as an
    `<img>` preview (previously only a "Screenshot attached ✓" label) with an
    optional privacy caption beneath it. The preview stays in sync through the
    annotate/markup flow and clears when the screenshot is removed. Image `src` and
    caption are HTML-escaped. New `en`/`es`/`ja`/`th` strings.
  - **react-native**: the bottom sheet's existing screenshot thumbnail gains the
    same configurable privacy caption, resolved by the provider from
    `widget.screenshotSensitiveHint`.

  This lets privacy-sensitive hosts (e.g. finance apps) enable screenshot capture
  with an explicit user-facing review-and-remove step instead of disabling it
  outright.

### Patch Changes

- a8f183e: Fix offline-queue retry loop and widget back-navigation state, harden widget HTML escaping.

  - **core/queue**: A transient submit failure whose bumped attempt-counter could
    not be persisted (e.g. an IndexedDB write error) previously re-flushed the row
    forever, bypassing `MAX_DELIVERY_ATTEMPTS` until the 24h age sweep. Row
    mutation now goes through backend-aware `removeRow`/`persistRow` helpers (no
    silent cross-backend no-op), and a report whose counter can't be saved is
    dropped immediately instead of looping (Sentry 14751132/0).
  - **web/widget**: Pressing Back to the category step now collapses an
    expanded "more issue types" list instead of leaving it open across navigation
    (Sentry 14751132/1).
  - **web/widget-render**: `aria-label`, `placeholder`, and the header eyebrow
    now route their interpolated locale strings through `escapeHtml`, closing a
    latent XSS vector if a translation contains markup.

- Updated dependencies [a8f183e]
- Updated dependencies [a8f183e]
  - @mushi-mushi/core@1.19.0

## 1.18.0

### Minor Changes

- 3e1a441: Widget: progressive disclosure for category list + offline queue delivery guard

  - **web**: Category step now shows only the primary "bug" option by default; a "More issue types →" toggle reveals the remaining categories. Back navigation added for `success`, `account`, and `cross-app-reports` steps. Back button now renders with "← Back" label. Panel width 384px→360px and max-height 640px→480px for better fit on smaller viewports.
  - **core**: Offline queue no longer retries forever on undeliverable reports. `MAX_DELIVERY_ATTEMPTS = 8` drops a row after 8 transient failures; `MAX_QUEUE_AGE_MS = 24h` hard-evicts stale rows on the next flush, including legacy rows that predate the per-row attempt counter.

### Patch Changes

- Updated dependencies [3e1a441]
  - @mushi-mushi/core@1.18.0

## 1.17.0

### Minor Changes

- 679b158: Page-aware in-SDK assistant, signed end-user identity, and shared design tokens.

  - **In-SDK assistant ("Ask" tab):** the web widget gains a knowledge-grounded `Ask` tab backed by `apiClient.askAssistant({ message, threadId, context })`. New `MushiAssistantConfig` / `MushiAssistantStep` / `MushiAssistantReply` types in `@mushi-mushi/core`.
  - **Page context:** `publishPageContext()` lets the host publish the current route/title/summary/filters/selection so the assistant and reports are page-aware. New `MushiPageContext` type.
  - **Signed identity:** `identifyWithToken({ token })` forwards a host-minted identity JWT on the `X-Mushi-User-Token` header (verified server-side) — the trust anchor for "My Reports", rewards, and the per-user assistant index. Added on web and the Capacitor bridge. `@mushi-mushi/core` exports `buildIdentityClaims`, `parseIdentityToken`, and `MUSHI_IDENTITY_TOKEN_PREFIX`.
  - **Design tokens:** `@mushi-mushi/core` now exports `mushiTokens` / `mushiPalette` plus `MUSHI_COLORS_LIGHT`, `MUSHI_COLORS_DARK`, `MUSHI_SPACING`, `MUSHI_RADIUS`, `MUSHI_TYPE`, `MUSHI_Z`, `MUSHI_MOTION`, `MUSHI_GEOMETRY`, and `MUSHI_COPY` so every SDK skins the widget from one source.

### Patch Changes

- Fix banner height overlap, screenshot taint fallback, and add "Track this report" shortcut on submission success.

  - `widget.ts`: measure real banner height via `ResizeObserver` and write it to `--mushi-banner-offset`; re-measure on resize so `safe-area-inset-top` and wrapped text are handled correctly (fixes header overlap on glot.it and similar apps)
  - `capture/screenshot.ts`: strip cross-origin CSS `url()` references before rasterising; return `null` and emit `mushi:screenshot_failed` instead of a degraded gray placeholder when the canvas is tainted
  - `widget-render.ts` / `styles.ts`: add a "📬 Track this report" link button on the submission success step that opens the reporter's "Your reports" list

- Updated dependencies [679b158]
  - @mushi-mushi/core@1.17.0

## 1.14.1

### Patch Changes

- 654fe87: Harden the web widget and make the cross-app community bootstrap resilient.
  - **Security**: `getWidgetStyles` now validates the `accent` / `accentText`
    config values against a strict hex-colour pattern (`#rgb` … `#rrggbbaa`)
    before interpolating them into the shadow-DOM `<style>` template. Non-hex
    values are ignored and fall back to the default palette, closing a
    CSS-injection vector from untrusted host configuration.
  - **Reliability**: the community load (global leaderboard + tester reputation)
    is wrapped in `try/catch` so a failed leaderboard or reputation fetch can no
    longer reject during widget bootstrap.
  - **Maintainability**: the widget's rendering and stateless helpers were
    extracted into `widget-render.ts` / `widget-helpers.ts` (behaviour preserved;
    all user-controlled HTML continues to route through `escapeHtml`).

## 1.14.0

### Minor Changes

- 499b716: **Mushi SDK Uplift — Draggable FAB, Themed Popup, Keyboard-Safe Form, Cross-App Community**

  ### Draggable / repositionable FAB
  - **Web**: Pointer Events drag with tap-vs-drag threshold (6 px), safe-area clamping, optional edge-snap on release, per-project `localStorage` persistence, arrow-key nudge for keyboard accessibility. New `draggable?: boolean | { persist?, snapToEdge?, axis? }` config type in `@mushi-mushi/core`.
  - **React Native**: `PanResponder`-based drag + `AsyncStorage` persistence + safe-area clamping.
  - **Flutter**: Long-press-to-drag via `GestureDetector` + `SharedPreferences` persistence + edge-snap.
  - **iOS**: `UIPanGestureRecognizer` via `MushiFabDragController` + `UserDefaults` persistence + animated edge-snap.
  - **Android**: `OnTouchListener` tap-vs-drag + `SharedPreferences` persistence + optional edge-snap. New `DraggableConfig` data class.

  ### Theme inherit + accent + contrast fixes
  - **All platforms**: New `theme: 'inherit'` resolves the host app's dark mode at runtime (`prefers-color-scheme` / `color-scheme` on web, `traitCollection.userInterfaceStyle` on iOS, `UiModeManager` on Android, `Brightness` on Flutter). New `accent` + `accentText` config tokens for brand-color override.
  - **Web**: Parameterized `getWidgetStyles(theme, accent)` with `widgetAccent` / `widgetAccentWash` / `widgetAccentInk` tokens; fixed undefined `var(--mushi-text-dim)` references; WCAG AA re-verified in both themes.
  - **React Native / Android**: Explicit disabled-state colors (no more white-on-white disabled buttons).

  ### Keyboard-safe "tell us more" form
  - **Web**: `visualViewport` manager on `open()`; lifts panel above mobile keyboard; scrolls focused `textarea` / `input` into view; `100dvh` bottom-sheet layout on narrow viewports; torn down on `close()` / `destroy()`.
  - **React Native**: `KeyboardAvoidingView` `behavior="height"` (Android) + `ScrollView(keyboardShouldPersistTaps)`.
  - **Flutter**: `SingleChildScrollView` + `MediaQuery.viewInsets.bottom` inset.
  - **iOS**: `keyboardWillShow` / `keyboardWillHide` observers + `CGAffineTransform` lift.
  - **Android**: `SOFT_INPUT_ADJUST_RESIZE` + `ScrollView` wrapper.

  ### Cross-app community layer
  - New **in-widget Mushi sign-in** (magic link / OTP) — no password required.
  - **Account step**: sign-in form → signed-in profile card with global rank + cross-app navigation.
  - **Cross-app reports step**: all reports filed by this tester across every app, grouped by app.
  - **Global leaderboard**: top-N ranking from `tester_leaderboard_30d_public`, with my rank highlighted.
  - **Server** (Supabase, mushi-mushi project): three new SECURITY DEFINER RPCs — `mushi_link_reporter_token`, `mushi_get_my_cross_app_reports`, `mushi_get_my_reputation`; magic-link route; public leaderboard route. Deployed + verified on remote.
  - **Community footer** added to the category-select step: "Join community" entry-point + leaderboard shortcut.
  - Cross-domain identity unifies server-side via `tester_id`; per-domain magic-link re-auth is required for different origins (localStorage is per-origin by browser design).

  ### Size budget

  Bundle budget raised from 63 KB → 70 KB gzip (with 3.5 KB headroom) to accommodate the community layer. Community CSS compacted to single-line rules.

### Patch Changes

- Updated dependencies [499b716]
- Updated dependencies [499b716]
  - @mushi-mushi/core@1.14.0

## 1.13.0

### Minor Changes

- 2f08da2: Add config-driven custom categories to the Mushi SDK.
  - `MushiWidgetConfig.categories` accepts an array of `MushiCustomCategory` objects, each with an `id`, `label`, optional `description`, `intents`, `icon`, and `baseCategory` mapping to a built-in `MushiReportCategory`.
  - When `categories` is set, the widget renders the host-defined list instead of the default built-in categories.
  - Custom categories with `intents` show the intent selection step; those without skip straight to the details step.
  - `MushiReport.userCategory` carries the raw custom category id through to the server for storage in `reports.user_category`.
  - `openWith` and `report` deep-link APIs now accept `MushiReportCategory | string` so host apps can pre-select a custom category.
  - `MushiCustomCategory` is now exported from `@mushi-mushi/core`.

### Patch Changes

- Updated dependencies [2f08da2]
  - @mushi-mushi/core@1.13.0

## 1.12.1

### Patch Changes

- e422d40: Polish the MCP and Cursor integration path with a shared MCP tool catalog, subpath exports for catalog/server consumers, publish-readiness checks, Cursor plugin bundle validation, and marketplace documentation.

  Fix the web SDK export map so TypeScript consumers consistently resolve generated declarations through package exports, and refine the React Native bottom-sheet reporter experience.

## 1.12.0

### Minor Changes

- 03fabb9: Session replay + screenshot annotation capture, client-side payload guarding, and a full-stack audit-hardening pass across the SDK, CLI, and MCP.

  ## @mushi-mushi/core
  - **New:** `checkReportPayloadSize`, `estimateJsonBytes`, `formatBytes`, and `MAX_REPORT_PAYLOAD_BYTES` payload-guard helpers. `checkReportPayloadSize` serializes once and reports a distinct `serializeFailed` outcome (e.g. circular references in metadata) instead of a generic "too large".
  - `submitReport` now surfaces a `SERIALIZE_FAILED` error code (separate from `PAYLOAD_TOO_LARGE`) so callers can tell an oversized report apart from one that could not be serialized.
  - **Hardening:** the offline retry queue now treats `PAYLOAD_TOO_LARGE` and `SERIALIZE_FAILED` as permanent failures, so a single oversized report can no longer poison-pill the queue and block every later report.

  ## @mushi-mushi/web
  - **New — session replay:** opt-in `capture.replay: 'rrweb' | 'lite' | 'sentry' | 'off'` records a rolling buffer that attaches to the report on submit. rrweb recording masks all text and inputs by default (`maskAllText` + `maskAllInputs`), records continuously from init, and trims the buffer while preserving the most recent full snapshot so replays stay playable. `'off'` is the default.
  - **New — screenshot annotation:** the report panel's "Mark up" button opens an interactive overlay (highlight / blur / arrow) so reporters can circle the problem and redact sensitive regions before submitting. The annotation session stays open until the reporter confirms with "Done"; touch strokes now resolve correctly on lift (`touchend`).
  - **New — screenshot compression** before upload to keep payloads small.
  - **Hardening:** oversized reports are progressively degraded — drop the replay buffer, then the screenshot — before being dropped entirely with a `report:failed` event, so the offline queue is never wedged. The replay capture is now torn down on `Mushi.destroy()` (no observer/listener leak) and guarded against an init/`updateConfig` race that could install a stale capture.

  ## @mushi-mushi/react-native
  - Fix `onReportQueued` / `onReportSynced` callback timing: `onReportQueued` now fires after the report is persisted to the offline queue, and `onReportSynced` fires only when a queued report is actually delivered (wired to the async-storage queue drain) rather than misleadingly firing on direct submission.

  ## @mushi-mushi/mcp
  - Fix `get_reporter_thread`: it now calls the existing `GET /v1/admin/reports/:id/timeline` endpoint (which includes the reporter/admin comment lane plus fix, QA, and status lanes) instead of a non-existent `/comments` route that returned 404.

  ## @mushi-mushi/cli
  - `mushi feedback board` now reads the feature board via `GET /v1/admin/feature-board` with an operator API key (`mcp:read`), fixing the previous 401, and renders real vote counts.
  - `mushi doctor --fix` re-runs its checks after applying fixes, so the printed result and exit code reflect the post-fix state.
  - Endpoints are normalized consistently (trailing slashes stripped on sub-paths) to prevent double-slash request URLs.

### Patch Changes

- Updated dependencies [03fabb9]
  - @mushi-mushi/core@1.12.0

## 1.11.0

### Minor Changes

- 59d6fce: Reporter two-way loop + fix-merge surface across the SDKs.

  ## @mushi-mushi/core
  - Add reporter verify/reopen API client methods and the `not_fixed` feedback signal to the public types.

  ## @mushi-mushi/web
  - Reporter widget can confirm a fix (verify) or flag a regression (reopen), and opt into email delivery for status updates.

  ## @mushi-mushi/cli
  - New fix-merge lifecycle commands wired to the console merge endpoints.

  ## @mushi-mushi/mcp
  - New MCP tools: `merge_fix`, `refresh_ci`, and `reopen_report`; `transition_status` now covers the `verified` / `reopened` states.

  ## @mushi-mushi/mcp-ci
  - CLI surface updated for the new fix-merge and CI-refresh tools.

  ## @mushi-mushi/react-native
  - Bottom-sheet widget gains reporter verify/reopen actions and notification opt-in.

  ## @mushi-mushi/capacitor
  - Plugin definitions and web bridge updated for the reporter verify/reopen flow.

### Patch Changes

- Updated dependencies [59d6fce]
  - @mushi-mushi/core@1.11.0

## 1.10.0

### Minor Changes

- c0eb84b: Add a cross-platform Reporter API, contributor hall-of-fame, and a headless fix-merge CLI.

  ## @mushi-mushi/core
  - Add the Reporter API to `MushiSDKInstance`: `listMyReports()`, `listMyComments(reportId)`, and `replyToReport(reportId, body)` let an anonymous reporter view and follow up on their own submissions, keyed to the persistent reporter token.
  - Add `getHallOfFame(limit?)` plus the matching `MushiApiClient.getHallOfFame()` and the new `MushiHallOfFameEntry` type for the public contributor leaderboard.

  ## @mushi-mushi/web
  - Implement the Reporter API and `getHallOfFame()` on the web SDK instance. All methods fail soft (return `[]` / `null` instead of throwing) when offline or before a reporter token exists, so they are safe to call on first render.

  ## @mushi-mushi/react
  - Expose the Reporter API on the `useMushi()` hook (`listMyReports`, `listMyComments`, `replyToReport`, `getHallOfFame`, `getReputation`, `getTier`) as memoised, render-stable callbacks with no-op fallbacks before the SDK is ready.
  - Re-export `MushiReporterReport`, `MushiReporterComment`, `MushiHallOfFameEntry`, `MushiReputationResult`, and `MushiTierResult` for host-app typing.

  ## @mushi-mushi/react-native
  - Add optional in-app screenshot capture via `react-native-view-shot` (declared as an optional peer dependency — no-ops gracefully when not installed).
  - Re-export `MushiReporterReport`, `MushiReporterComment`, and `MushiHallOfFameEntry` so React Native host apps can type the Reporter API.

  ## @mushi-mushi/cli
  - Add `mushi fixes merge <fixId> [--method squash|merge|rebase]` to squash-merge a fix PR and mark the linked report Fixed without leaving the terminal (auto-readies draft PRs first).
  - Add `mushi fixes refresh-ci <fixId>` to pull the latest GitHub Actions check-run status on demand. Both commands accept `--json` for scripting and require an admin API key with `mcp:write` scope.

### Patch Changes

- Updated dependencies [c0eb84b]
  - @mushi-mushi/core@1.10.0

## 1.9.0

### Minor Changes

- 144906a: Integrations & QA notification wave, plus correctness/security hardening.

  **Web SDK** — Added opt-in W3C trace-context propagation: when `capture.tracePropagation.enabled` is set with a `corsUrls` allowlist, outbound fetch requests carry `traceparent` and `x-mushi-session` headers and the generated `traceId` is recorded on the network entry, so frontend reports correlate with backend spans. Fixed a wiring bug where the config and session id were never passed through to the network capture, leaving the feature unreachable.

  **Node SDK** — New Express/Hono-style middleware (`@mushi-mushi/node`) that reads `traceparent` / `x-mushi-session` and posts backend spans to `/v1/ingest/spans` for trace correlation.

  **CLI** — New `integrations`, `slack`, `qa`, `tdd`, and `keys` commands. `mushi doctor --qa-stories` now queries the real `/qa-coverage` endpoint (the previous `/qa-stories` list path returned 404).

  **MCP** — New TDD and notification tools. `get_qa_story_run` now resolves the run via the runs list instead of a non-existent single-run route.

  **plugin-slack-app** — Manifest OAuth redirect URL and scopes corrected.

  **Security** — Slack OAuth `state` is now HMAC-signed and verified (with expiry and constant-time comparison) on the callback, closing a cross-tenant token-write vector, and the OAuth `redirect_uri` now points at the registered Supabase functions callback. (Server-side; ships via the edge-function deploy.)

### Patch Changes

- Updated dependencies [144906a]
  - @mushi-mushi/core@1.9.0

## 1.8.0

### Minor Changes

- be12eae: feat(web,core): rich banner layout — `message`, `label`, and flat `links`

  `MushiBannerConfig` gains `message` (body copy on the strip), `label` (pill label before the message, `false` to hide), and `links` (extra flat actions after the bug/feature CTAs, each opening an external URL or the feature-request widget). When `message` is set the banner switches to the rich pill + message + flat-actions layout used by the Mushi admin console's beta banner. `MushiBannerLink` is exported from `@mushi-mushi/core`.

### Patch Changes

- Updated dependencies [be12eae]
  - @mushi-mushi/core@1.8.0

## 1.7.8

### Patch Changes

- Strip cross-origin media from screenshot clones and fall back to a degraded viewport receipt when canvas export is tainted.

## 1.7.7

### Patch Changes

- Hide the SDK chrome during screenshot capture and strip `#mushi-mushi-widget` from the DOM clone so `on-report` auto-screenshots reliably produce attachments.

## 1.7.6

### Patch Changes

- Auto-capture screenshots on report submit when `capture.screenshot` is `on-report` or `auto`, and add 15-minute rewards API backoff after permanent 4xx responses to prevent retry storms.

## 1.7.5

### Patch Changes

- fe51f6e: fix(widget): replace generic indigo beta-strip with brand vermillion palette

  The beta-mode strip, beta-tag, and beta-success-footer inside the report panel
  were using raw `rgba(99, 102, 241)` (generic SaaS indigo/purple) — the single
  most recognisable AI-template colour. All three surfaces now use the widget's
  own `widgetAccent` / `widgetAccentWash` / `widgetAccentInk` tokens so the beta
  panel reads as a Mushi-native surface rather than a plug-in from a different
  product. The BETA pill is promoted to a solid vermillion stamp (matching the
  header mark and submit button) rather than a tinted amber chip.

- fix(widget): host pointer-events pass-through so banner never blocks page taps

  The shadow-host element no longer intercepts touches on underlying page content.
  `:host` is `pointer-events: none` with zero-size fixed positioning; banner, panel,
  and FAB surfaces opt back into `pointer-events: auto`. Adds `syncHostChromeState`,
  `isSuppressedByHost`, and `getWidgetDiagnostics` (`widgetHostPointerSafe`,
  `widgetHostBounds`, `bannerRendered`) for integration health checks. Unifies
  `hideOnSelector` suppression across trigger and banner paths.

- Updated dependencies
  - @mushi-mushi/core@1.7.5

## 1.7.4

### Patch Changes

- fix(web): stop proactive prompts re-opening on every load of a broken/reloading page

  The proactive fatigue guard only persisted its cooldown after a clean widget
  `onClose` recorded a dismissal. A page reload or crash (e.g. an offline WebView,
  an API-cascade error state) tears down the JS context before that, so the
  in-memory session counter reset and the panel re-opened on every subsequent
  load.

  Proactive shows now persist a `mushi:lastShown` timestamp, and a fresh session
  (new JS context) suppresses prompts shown within a configurable
  `reshowCooldownMinutes` window (default 30, `0` disables). Within a live session
  the existing per-session limit/dedup still governs, so legitimate second
  triggers are unaffected. `reset()` (explicit teardown / re-init) clears the
  timestamp. Adds `MushiCooldownConfig.reshowCooldownMinutes`.

- Updated dependencies
  - @mushi-mushi/core@1.7.4

## 1.7.2

### Patch Changes

- 5ab88d1: fix(widget): remove body nudge on all banner early-return paths + destroy()

  Two bugs where the banner body-nudge (paddingTop/paddingBottom + CSS custom
  property set by applyBodyNudge) was left behind after the banner was removed:
  1. `renderBanner()` now calls `removeBodyNudge()` before returning early when
     `triggerVisible` is false (e.g. after `sdk.hide()`) or when the current
     route matches `hideOnRoutes`. Previously only the `bannerDismissed` early
     return called removeBodyNudge; the other two paths left host-page padding
     permanently altered.
  2. `destroy()` now calls `removeBodyNudge()` before removing the host element.
     A widget destroyed while banner mode was active left the document root's
     `--mushi-banner-offset` CSS property and body padding-top/bottom in place.

- 5ab88d1: polish(console): PDCA loop microinteractions, loop-back arc, opaque arrows, chart x-axis labels

  ### Dashboard — PDCA Loop Status canvas
  - **Layout changed from diamond to horizontal row** (Plan → Do → Check → Act) for left-to-right reading flow.
  - **Act→Plan loop-back arc**: hand-crafted cubic-bezier `M act.bottom C act.bottom+120 plan.bottom+120 plan.bottom` so the return path sweeps 120 px below the node row rather than producing a flat line (the previous `getBezierPath` Bottom→Bottom path with equal source/target Y resolved to zero curvature).
  - **Arrow opacity**: all edge main-stroke paths are now `opacity: 1` unconditionally — inactive edges were previously rendered at 88 % which read as transparent at fitView zoom. Track layer raised from 12 % to 22 %, glow layer from 13 % to 22 %.
  - **Auto-fit on init**: added `onInit` callback that defers `rf.fitView()` one animation frame. The `fitView` prop fires before edge paths are measured, so without this the loop arc's bounding box was excluded and the view was clipped on first load.
  - **Canvas height** raised from 320 → 380 px (live variant) to accommodate the loop arc.
  - **Minimap removed** — unnecessary for a fixed 4-node diagram; reclaims ~88 px of vertical canvas.

  ### Node microinteractions
  - Hover: `scale-[1.016]`, `shadow-xl`, `border-edge` — 150 ms ease transition.
  - Click press: one-shot `mushi-node-press` keyframe (scale dip to 0.97 then bounce back, 220 ms).
  - Focus-stage blink: `mushi-focus-blink` — slow 2.2 s opacity pulse on the ring of the active stage.
  - Running glow: dual-layer box-shadow (`inner ring + diffuse ambient`) with `ease-in-out` timing.

  ### Edge microinteractions
  - 16 px transparent SVG hit-area path so the edge is easy to hover/click.
  - On hover: track opacity `0.22 → 0.38`, glow opacity `0.22 → 0.42`, glow blur `2.5 → 3.5 px` — all 180 ms ease.
  - `LOOP_DEPTH` constant promoted to module scope.

  ### Report Intake chart (`SeverityStackedBars`)
  - **X-axis**: 5 evenly-spaced date tick labels (was only first + last).
  - **Y-axis**: max + midpoint + 0 reference lines (was max + 0 only).
  - **Value labels**: suppressed when bar < 20 % of max to prevent overlap on dense data.
  - **Ghost bars**: zero-report days now show a 4 px dashed placeholder so the grid is visually consistent.
  - **Chart height**: raised from `h-24` (96 px) to `h-[7rem]` (112 px) for better vertical resolution.
  - **Segment min-height**: each severity span gets `minHeight: 2px` so a 1-report slice of 100-report day is always visible.
  - **Hover brightness**: `group-hover:brightness-110` replaces per-segment `opacity-90` — avoids flattening the stacked colours.

  ### Beta banner
  - Lime-green colour scheme (`--color-lime` oklch tokens for both dark and light themes).
  - Reduced to `py-0.5` single-line height; action links are flat text separated by `|` dividers (no pill borders).
  - Works correctly in both dark and light themes.

  ### Sidebar mode toggle
  - Redesigned from `rounded-full` pill to a `rounded-md` segmented control.
  - Active segment: `bg-brand/25 ring-1 ring-brand/20 font-semibold` for clear selection affordance.
  - Inactive segments: `hover:bg-surface-overlay hover:text-fg-secondary` micro-interaction.

  ### PDCA receipt strip
  - Long proof strings (file paths, stack traces) no longer overflow the container; wrapped with `[overflow-wrap:anywhere] line-clamp-3` and a `title` tooltip for the full value.

- Updated dependencies [b2089cb]
  - @mushi-mushi/core@1.7.2

## 1.7.1

### Patch Changes

- fix: pin @mushi-mushi/core to ^1.7.0 in published package.json

  The `workspace:^` protocol was leaking into published tarballs because
  `changeset publish` does not trigger pnpm's native workspace: rewriting.
  External consumers using npm/yarn were getting `EUNSUPPORTEDPROTOCOL` on
  every install. This patch pins the dep to the real semver range. The
  `check-workspace-protocol` guard blocks `workspace:*` plus `link:`, `file:`,
  `portal:` and `catalog:`; `workspace:^` / `workspace:~` stay allowed.

## 1.7.0

### Minor Changes

- 740df06: Add `trigger: 'banner'` — a slim, full-width header strip launcher that replaces the floating action button as the recommended default.

  **@mushi-mushi/core**
  - New `trigger: 'banner'` value on `MushiWidgetConfig` — renders a full-width strip pinned to the top (or bottom) of the viewport instead of a floating action button.
  - New `MushiBannerConfig` interface exported for configuring the banner: `variant` (`'neon' | 'brand' | 'subtle'`), `position` (`'top' | 'bottom'`), `bugCta`, `featureCta`, `featureCtaLabel`, `zIndex`.
  - New `bannerConfig?: MushiBannerConfig` field on `MushiWidgetConfig`.

  **@mushi-mushi/web**
  - Banner launcher renders inside the widget's Shadow DOM as a `position: fixed` strip — no layout impact on the host page.
  - Three variants: `neon` (electric lime, high-contrast dev/beta feel), `brand` (vermillion, editorial app-quality feel), `subtle` (hairline muted strip, least disruptive).
  - Per-session dismiss via ✕ button; re-appears on next page load.
  - "🐛 Report a bug" and optional "✨ Request feature" buttons open the report panel directly.
  - Runtime config from the Mushi console (`launcher`, `bannerVariant`, `bannerPosition`, `bannerBugCta`, `bannerFeatureCta`) is applied automatically — no SDK re-init required.
  - Console configurator: live preview + banner style/position/label controls in `SdkInstallCard`.
  - Database: new `sdk_widget_launcher`, `sdk_banner_variant`, `sdk_banner_position`, `sdk_banner_bug_cta`, `sdk_banner_feature_cta` columns in `project_settings`.

### Patch Changes

- 137203b: **Banner & Slack dispatch fixes**
  - Banner dismiss button is now more visible (increased opacity, padding, hover background).
  - Body nudge (`paddingTop` / `paddingBottom`) is applied correctly so host-app content doesn't slide under a top- or bottom-positioned banner.
  - Fixed: `EdgeRuntime.waitUntil` is now used in the Slack interactions handler so the background dispatch promise is not killed when the HTTP response returns. Previously the Deno isolate was terminated before the `fix_dispatch_jobs` insert landed, silently dropping every Slack-triggered fix dispatch.

- Updated dependencies [ef25a84]
- Updated dependencies [740df06]
  - @mushi-mushi/core@1.7.0

## 1.6.0

### Minor Changes

- a7d6ae8: Release tester marketplace, rewards program, dispatch preflight, proactive triggers, and SDK improvements.

  ## @mushi-mushi/core
  - Add `MushiReputationResult`, `MushiTierResult`, `MushiActivityEvent` types for the rewards subsystem.
  - Add `pulseTrigger()` method to `MushiSDKInstance` interface — briefly animates the bug-report trigger to invite feedback without opening the widget.
  - Add `inpAttribution` field to `MushiPerformanceMetrics` for detailed INP breakdown (eventType, targetSelector, inputDelay, processingDuration, presentationDelay).
  - Add `minDescriptionLength` to `MushiWidgetConfig` — enforces a minimum character count before the submit button enables.
  - Add `beforeSendFeedback` hook to `MushiConfig` — called before a report is dispatched; return `null` to cancel.
  - Add `onCrashedLastRun` hook to `MushiConfig` — called on init if the previous session ended in a crash.
  - Add `'report:dispatched'` to `MushiEventType`.

  ## @mushi-mushi/web
  - **Rewards subsystem** (`src/rewards.ts`): full tester-rewards API — `initRewards`, `updateRewardsUser`, `getTier`, `enqueueActivity`. Connects to `/v1/rewards/*` backend endpoints.
  - **Proactive triggers** (`src/proactive-triggers.ts`): schedule-based and event-based triggers that surface the widget at the right moment without developer code.
  - **`pulseTrigger()`**: widget-level pulse animation accessible from `Mushi.pulseTrigger()`.
  - **Screenshot simplification**: `screenshot.take()` now returns `Promise<string | null>` — callers no longer need to check an `{ ok, dataUrl }` result object.
  - **`beforeSendFeedback` + `onCrashedLastRun`**: lifecycle hooks wired into the init flow.

  ## @mushi-mushi/mcp
  - Refactored all tool registrations from the `registerScopedTool` wrapper to the canonical `server.tool()` API — removes a layer of indirection and aligns with the latest `@modelcontextprotocol/sdk` surface.
  - Added rewards management tools: `list_top_contributors`, `award_bonus_points`, `set_tier`, `promote_champion`.

  ## @mushi-mushi/cli
  - **`mushi project create`** command: provisions a new Mushi project, mints an API key with `mcp:read+write` scope, and writes `.env.local` + `.cursor/mcp.json`.
  - **`mushi doctor`**: pre-flight checks — verifies CLI config, endpoint reachability, SDK install, and optional server preflight.
  - **`mushi nudge`**: generates a paste-ready `Mushi.init()` snippet tuned for alpha / beta / ga release phases.
  - Improved `mushi init` prompts: clearer placeholders and error messages for Project ID and API key fields.

  ## @mushi-mushi/node
  - Remove stale `warnedOnce` variable and fix `buildNodeEnvironment` JSDoc comment separation that caused a syntax error on combined branches.

  ## @mushi-mushi/react

  **Breaking change**: `useMushi()` now returns `UseMushiResult` (`{ report, pulseTrigger, isReady }`) instead of the raw `MushiSDKInstance | null`. The raw instance accessor is now `useMushiSdk()`.

  **Migration**: replace `const sdk = useMushi(); sdk?.report()` with `const { report } = useMushi(); report()`.
  - New primary hook `useMushi()` returns a stable, destructurable `{ report, pulseTrigger, isReady }` — covers 90% of use cases without the optional-chain dance.
  - New `useMushiSdk()` replaces the old `useMushi()` for callers that need direct SDK access.
  - Re-export new core types (`MushiReputationResult`, `MushiTierResult`, `MushiActivityEvent`).
  - Export new `UseMushiResult` interface.

  ## @mushi-mushi/react-native
  - Updated peer dependency range for latest Expo SDK compatibility.

### Patch Changes

- Updated dependencies [a7d6ae8]
  - @mushi-mushi/core@1.6.0

## 1.5.0

### Minor Changes

- ## Mushi Mushi End-to-End Uplift (v1.5.0 / v0.13.0 / v0.8.0)

  Single coordinated release shipping six user feedback items, RN widget UX
  hardening, MCP server compliance, CLI ergonomics, and admin console improvements
  in one coordinated bump.

  ### Phase 1 — Six glot.it feedback items

  **1.1 `MushiRN.getInstance()` global singleton** (`react-native`)
  - Add `packages/react-native/src/instance.ts` with `MushiRN.getInstance()`.
    Eliminates the `MushiInstancePublisher` bridge component consumers were
    building. `MushiProvider` writes/clears the singleton on mount/unmount via
    `setRNInstance` / `clearRNInstance`.
  - Export `MushiRN` from `@mushi-mushi/react-native`.

  **1.2 Functional `widget.inset`** (`react-native`)
  - `MushiRNConfig.widget.inset` now accepts a function form:
    `(ctx: MushiRNInsetCtx) => MushiRNInsetSpec` evaluated live as safe-area
    insets or screen dimensions change.
  - New `widget.respectSafeArea` option (default `true`) replaces the hardcoded
    `Platform.OS === 'ios' ? 50 : 28` bottom offset.
  - Shared types `MushiRNInsetSpec` + `MushiRNInsetCtx` added to `@mushi-mushi/core`.

  **1.3 Trigger vocabulary parity** (`react-native`, `core`)
  - `MushiRNConfig.widget.trigger` now uses the shared `MushiRNTrigger` type
    (superset of `MushiWebTrigger`).
  - `'notification-only'` trigger added to both web and RN (see Phase 1.6).
  - RN README trigger table updated to list all 8 values with consistent
    definitions.

  **1.4 `identify()` dual-call-shape overload** (`core`, `web`, `react-native`)
  - Both call shapes now type-check and produce identical output:
    ```ts
    mushi.identify('usr_42', { email, segment }); // string form (original)
    mushi.identify({ id: 'usr_42', email, segment }); // object form (new)
    ```
  - Runtime fork in web + RN detects `typeof userId === 'object'` and normalises.
  - TypeScript overload added to `MushiSDKInstance` in `@mushi-mushi/core`.

  **1.5 `ENOTEMPTY` install doctor** (`cli`)
  - New `mushi doctor install` command scans `node_modules/@mushi-mushi/.*-tmp*`
    and removes stale npm temp directories that cause ENOTEMPTY on Windows/OneDrive.
  - `scripts/mushi-install-doctor.mjs` added for direct invocation.
  - Troubleshooting sections added to web + RN READMEs.

  **1.6 Bell-only / `'notification-only'` trigger** (`core`, `web`, `react-native`)
  - New `widget.trigger: 'notification-only'` — renders only the unread-reply
    badge bubble, not the full trigger button. Tapping opens the reporter panel
    ("Your reports") directly.
  - New `widget.hideOnRoutesMode: 'all' | 'trigger-only'` (default `'all'`).
    When `'trigger-only'`, the SDK auto-switches to `'notification-only'` on
    matching routes, preserving reply badge visibility.
  - Styles for `.mushi-notification-badge` added to web widget.
  - Same option wired in RN.

  ### Phase 2 — RN widget UX hardening

  **2.1–2.5 Five-state phase machine** (`react-native`)
  - `MushiBottomSheet` replaced `'form' | 'sending' | 'sent'` with
    `'form' | 'sending' | 'sent' | 'queued' | 'error'`.
  - `'sending'` blocks backdrop/swipe dismiss and shows a spinner.
  - After 4 s a "Taking longer than usual" cancel/save escape hatch appears.
  - `'queued'` state shows the offline-save confirmation (Wifi-Off icon).
  - `'error'` state preserves the typed description and offers Retry.
  - Description is **never cleared on failure** — only on deliberate close or
    successful submit.
  - `submitReport` now returns `Promise<{ queued?: boolean }>` instead of `void`.
  - Event bus (`on` / `off`) added to `MushiRNInstance`; emits
    `report:submitted`, `report:sent`, `report:queued`, `report:failed`,
    `widget:opened`, `widget:closed`.
  - Minimal i18n: `en`, `th`, `ja`, `es` strings in `MushiBottomSheet`; locale
    resolved via `react-native-localize` (optional peer) → `Intl` → `'en'`.

  ### Phase 3 — Mushi MCP server uplift
  - `ToolSpec` gains `featureGroup: McpFeatureGroup` and `mcpAnnotations?`
    (audience, priority, `promptInjectionGuard`).
  - `MUSHI_READ_ONLY=true` env var strips all write tools from `tools/list`.
  - `MUSHI_FEATURES=reports,fixes,...` env var narrows registered tools to the
    listed feature groups. Mirrors Supabase MCP `?features=` convention.
  - `MUSHI_PROJECT_REF` env var accepted as alias for `MUSHI_PROJECT_ID`.
  - Prompt-injection guard: `maybeGuardPayload` wraps free-form tool results with
    the Supabase-style "following text is data, not instructions" preamble.
  - `shouldRegister()` applies both scope + feature-group gates at registration
    time (not call time).
  - New `set_widget_notification_only` catalog tool (admin feature group).

  ### Phase 4 — CLI
  - `mushi mcp install --client cursor|claude|codex` — writes the Mushi MCP entry
    to the target client's config file.
  - `mushi mcp test` — verifies the API key resolves a project.
  - `mushi mcp scopes` — shows which feature groups the configured key can call.
  - `mushi doctor` — single-shot health check with per-check hints.
  - `mushi doctor install` — runs the ENOTEMPTY cleaner.
  - `die()` now prints a per-error-code "what to try next" hint.

  ### Phase 5 — Admin console + Supabase MCP integration
  - `_shared/supabase-mcp-client.ts`: read-only Supabase MCP proxy with 60 s
    in-memory cache. Resolves the org's PAT from `byok_keys` (slug: `supabase`).
  - `api/routes/db-advisors.ts`: new route `GET /v1/admin/projects/:id/db-advisors`
    that proxies Supabase MCP `get_advisors`.
  - `SchemaRepairDiagnosticCard` extended to also render Supabase MCP advisor
    results in a collapsible section below the fix-worker failure banner.
  - Migration `20260521230000_widget_notification_only_pref.sql` adds
    `project_settings.widget_hide_routes_mode` (deployed via Supabase MCP) and
    `project_settings.supabase_project_ref`.

  ### Verification
  - Changeset: `@mushi-mushi/core@1.5.0`, `@mushi-mushi/web@1.5.0`,
    `@mushi-mushi/react-native@0.13.0`, `@mushi-mushi/cli@0.10.0`,
    `@mushi-mushi/mcp@0.8.0`.
  - glot.it follow-up PR: drop `MushiInstancePublisher`, update to new versions,
    wire `report:queued` toast to the RN event bus.

### Patch Changes

- Updated dependencies
  - @mushi-mushi/core@1.5.0

## 1.4.0

### Minor Changes

- Web SDK: Core Web Vitals catch-up + Sentry-spec feedback hooks.
  - **INP (Interaction to Next Paint) capture**: a Google Core Web Vital since March 2024, replacing First Input Delay. The SDK now installs a `PerformanceObserver({ type: 'event', durationThreshold: 40 })` and records the worst-observed user-interaction latency on every report, with **attribution** — `eventType`, `targetSelector` (e.g. `button#submit.primary`), and per-phase timings (input delay / processing / presentation) so the triage UI can render "1200 ms click on `<button.checkout>`" instead of a bare number. Falls back to a `first-input` observer for FID on Safari < 16.4. Adds ~700 B gzipped to the bundle (still under the 44 KB budget at 43.07 kB).
  - **`beforeSendFeedback` hook** (Sentry SDK feedback spec §4): last-chance synchronous or async hook fired AFTER pre-filter / on-device classifier / rate-limit gates pass and BEFORE the report is sent or queued. Returning `null` drops the report silently; throwing or timing out (>2 s) ships the unmodified report so a buggy hook never swallows feedback.
  - **`onCrashedLastRun` hook** (Sentry SDK feedback spec §6): fires once on `Mushi.init` after detecting that the previous tab session ended without a clean `pagehide`. The SDK never auto-opens the widget — copy and timing are the host's call. Implementation uses a `localStorage` sentinel that's set on init and cleared on `pagehide` (the only reliably-fired end-of-session event in 2026).

  No breaking changes. New unit tests in `packages/web/src/capture/performance.test.ts` lock the INP attribution math against the official web-vitals algorithm.

### Patch Changes

- Updated dependencies
  - @mushi-mushi/core@1.4.0

## 1.3.0

### Minor Changes

- 387bcbc: Improve `screenshot` and `element selector` capture UX in the floating
  widget.

  **Screenshot capture** — the widget now distinguishes between
  "capturing in progress", "capture cancelled by user (no error)", and
  "capture failed (error)". Previously a cancelled `getDisplayMedia`
  picker (the user closing the OS screen-picker dialog) was silently
  treated identically to a capture failure, leaving the widget stuck in
  an ambiguous state. New states surface via three new widget setters
  (`setScreenshotCapturing`, `setScreenshotAttached`,
  `setScreenshotError`).

  **Element selector** — the widget now hides itself while the element
  selector is active and re-shows after selection (or cancel), so the
  panel can no longer occlude the element the user is trying to click.
  A `setElementCapturing` indicator surfaces the active state on
  re-show.

  **Example starter chips** — the report panel now shows three
  contextual "starter" chips above the textarea (e.g. "Layout looks
  broken on this card", "I clicked X and nothing happened", "The error
  message wasn't helpful") to reduce first-report activation energy.
  Tapping a chip pre-fills the description for the user to refine.

  **New `--mushi-ok` CSS custom property** for the success-tone affordance
  on the screenshot-attached pill.

  All changes are additive on the public widget surface; existing
  embedders see no behavioural difference unless they explicitly opt in
  to the new starter chips via the upcoming `examples` config option
  (default off).

## 1.2.1

### Patch Changes

- 5b91779: Add dev-only marketing recorder bridge (`exposeMarketingRecorder`) to `@mushi-mushi/web`.

  Exposes `window.__mushiRecorder` when the SDK is initialised with `debug: true`,
  giving Playwright scripts DOM-independent access to the shadow-DOM widget steps
  (trigger, category, intent, description, submit) for GIF/screenshot recording.
  The bridge is tree-shaken in production builds where `debug` is false.

## 1.2.0

### Minor Changes

- 506df78: Release the full SDK + closed-loop evolution backlog since v0.5.0
  (`cf27d81`, 2026-05-10). Covers headless SDK, QA Coverage Suite,
  rewards program, native 0.4.0 parity, closed-loop Phases 0–6, and
  operator UX hardening for beta users.

  ### Headless SDK (minor — core / web / react / react-native)

  `MushiTrigger` (React + React Native) and `MushiAttach` (React) — wrap
  any element or DOM selector to trigger the Mushi widget without the
  floating button. The matching `SdkInstallCard` in the console now
  generates copy/paste snippets for both patterns.

  ### QA Coverage Suite (minor — core / web)

  Automated user-story tests run on cron through Playwright, Browserbase,
  or Firecrawl. Ships with `qa_stories` / `qa_story_runs` /
  `qa_story_evidence` schema, the `qa-story-runner` edge function, a
  pluggable browser-provider abstraction, and the full admin UI
  (`QaCoveragePage` + `QaCoverageTile`).

  ### Rewards program (minor — core / web / react / react-native)

  End-user rewards across all layers: configurable point rules,
  GDPR export, Stripe Connect payouts (Enterprise-gated), multi-step
  quests, SDK activity batching + tier badges, MCP catalog tools
  (`list_top_contributors`, `award_bonus_points`, `set_tier`).

  ### Closed-loop evolution — CLI + MCP (minor)
  - **`mushi sync-lessons`** — pulls promoted lessons from
    `/v1/admin/lessons` and writes `.mushi/lessons.json` into the
    connected repo (supports `--dry-run` and `--json`). Designed for
    CI and scheduled refresh PRs.
  - **MCP** — `lessons.query(diff_text, max_tokens)` tool for
    token-budget-ranked lesson injection into agent / PR-review flows;
    expanded catalog surface for Migration Hub and closed-loop resources.

  ### Native parity (Capacitor minor; iOS/Android via Cocoapods/Maven)

  Capacitor re-exports `addBreadcrumb` / `getBreadcrumbs` and the 0.4.0
  native parity modules (BreadcrumbCollector, ProactiveDetector,
  PIIScrubber, ExceptionNormaliser). iOS/Android SDKs ship at 0.4.0 via
  native package managers — not npm.

  ### Plugin packaging (patch)

  PR #98 fixed six plugin packages that shipped with `workspace:*`
  instead of `workspace:^`, which broke `npm install` for end users.

  ### Patch surfaces
  - `@mushi-mushi/{vue,svelte,angular}` — re-export headless trigger helpers.
  - `@mushi-mushi/plugin-sentry` — expanded inbound adapter surface.
  - `@mushi-mushi/plugin-sdk` — event schema extensions for rewards +
    experiment hooks.

  ### Server + admin (not in this npm release)

  The following ship via Supabase Edge Functions + admin deploy, not npm:
  - Closed-loop Phases 1–6: mistake clustering, releases + credits, PDCA
    iterate loop, contract drift walker, A/B experiments, anomaly detection,
    `/cost` panel.
  - Beta banner + structured project-create error UX + personal-org
    bootstrap on signup.
  - Seven new admin tabs: `/lessons`, `/releases`, `/iterate`, `/drift`,
    `/experiments`, `/anomalies`, `/cost`.
  - Docs: `closed-loop.mdx`, `EvolutionDiagram`, `LoopComparison`.
  - `SELF_HOSTED.md` updated with `mushi.edge_function_post()` cron
    patterns (replaces broken `current_setting('app.settings.*')` GUCs).

### Patch Changes

- Updated dependencies [506df78]
  - @mushi-mushi/core@1.2.0

## 1.1.0

### Minor Changes

- 59627e2: Release the full SDK + closed-loop evolution backlog since v0.5.0
  (`cf27d81`, 2026-05-10). Covers headless SDK, QA Coverage Suite,
  rewards program, native 0.4.0 parity, closed-loop Phases 0–6, and
  operator UX hardening for beta users.

  ### Headless SDK (minor — core / web / react / react-native)

  `MushiTrigger` (React + React Native) and `MushiAttach` (React) — wrap
  any element or DOM selector to trigger the Mushi widget without the
  floating button. The matching `SdkInstallCard` in the console now
  generates copy/paste snippets for both patterns.

  ### QA Coverage Suite (minor — core / web)

  Automated user-story tests run on cron through Playwright, Browserbase,
  or Firecrawl. Ships with `qa_stories` / `qa_story_runs` /
  `qa_story_evidence` schema, the `qa-story-runner` edge function, a
  pluggable browser-provider abstraction, and the full admin UI
  (`QaCoveragePage` + `QaCoverageTile`).

  ### Rewards program (minor — core / web / react / react-native)

  End-user rewards across all layers: configurable point rules,
  GDPR export, Stripe Connect payouts (Enterprise-gated), multi-step
  quests, SDK activity batching + tier badges, MCP catalog tools
  (`list_top_contributors`, `award_bonus_points`, `set_tier`).

  ### Closed-loop evolution — CLI + MCP (minor)
  - **`mushi sync-lessons`** — pulls promoted lessons from
    `/v1/admin/lessons` and writes `.mushi/lessons.json` into the
    connected repo (supports `--dry-run` and `--json`). Designed for
    CI and scheduled refresh PRs.
  - **MCP** — `lessons.query(diff_text, max_tokens)` tool for
    token-budget-ranked lesson injection into agent / PR-review flows;
    expanded catalog surface for Migration Hub and closed-loop resources.

  ### Native parity (Capacitor minor; iOS/Android via Cocoapods/Maven)

  Capacitor re-exports `addBreadcrumb` / `getBreadcrumbs` and the 0.4.0
  native parity modules (BreadcrumbCollector, ProactiveDetector,
  PIIScrubber, ExceptionNormaliser). iOS/Android SDKs ship at 0.4.0 via
  native package managers — not npm.

  ### Hermes compatibility fix (react-native — patch within minor)

  `packages/react-native/src/provider.tsx` — replaced `new Function()` with
  dynamic `import()` (which Hermes 0.84 rejects with `SyntaxError`) with
  `require()` wrapped in `try/catch` for both `@react-native-community/netinfo`
  and `expo-sensors`. The `shake` and `network` auto-triggers now work correctly
  on all Hermes-based RN apps. Companion admin-console improvements:
  - `apps/admin/src/lib/frameworkDetect.ts` (new) — paste-your-`package.json`
    framework + monorepo detector (React, Vue, Svelte, RN/Expo/Capacitor,
    Angular, Vanilla; npm/yarn/pnpm workspaces, Turborepo, Nx, Lerna, Rush)
    with confidence scoring, ELI5 guidance, and Hermes version warnings.
  - `SdkInstallCard.tsx` — integrates the detector: framework tab is auto-
    selected and monorepo install guidance is surfaced on paste.
  - `McpPage.tsx` — collapsible monorepo detector panel for workspace-scoped
    `mushi-mcp` install guidance.
  - `ProjectsPage.tsx` — copyable `MUSHI_PROJECT_ID` chip under each project
    card (answers the #1 "where do I find my project ID?" support question).
  - `packages/mcp/src/index.ts` — actionable warning when `MUSHI_PROJECT_ID`
    is not set, with direct link to the console.

  ### Plugin packaging (patch)

  PR #98 fixed six plugin packages that shipped with `workspace:*`
  instead of `workspace:^`, which broke `npm install` for end users.

  ### Patch surfaces
  - `@mushi-mushi/{vue,svelte,angular}` — re-export headless trigger helpers.
  - `@mushi-mushi/plugin-sentry` — expanded inbound adapter surface.
  - `@mushi-mushi/plugin-sdk` — event schema extensions for rewards +
    experiment hooks.

  ### Server + admin (not in this npm release)

  The following ship via Supabase Edge Functions + admin deploy, not npm:
  - Closed-loop Phases 1–6: mistake clustering, releases + credits, PDCA
    iterate loop, contract drift walker, A/B experiments, anomaly detection,
    `/cost` panel.
  - Beta banner + structured project-create error UX + personal-org
    bootstrap on signup.
  - Seven new admin tabs: `/lessons`, `/releases`, `/iterate`, `/drift`,
    `/experiments`, `/anomalies`, `/cost`.
  - Docs: `closed-loop.mdx`, `EvolutionDiagram`, `LoopComparison`.
  - `SELF_HOSTED.md` updated with `mushi.edge_function_post()` cron
    patterns (replaces broken `current_setting('app.settings.*')` GUCs).

### Patch Changes

- Updated dependencies [59627e2]
  - @mushi-mushi/core@1.1.0

## 1.0.0

### Major Changes

- 84118af: SDK observability v1 — Sentry-style breadcrumbs, sticky tags, structured `captureException`, and a rich Sentry handshake.

  The SDK now ships a first-class observability surface so the bug your monitoring missed lands in Mushi alongside the route, the breadcrumb trail, the active Sentry trace, and any tags you've stuck on the session — without the embedder having to plumb that context through the report payload by hand.

  This is the **1.0** milestone we've been tagging in the readmes: the public APIs introduced here are the ones we'll keep stable through the rest of the v1 line. There are no breaking changes from v0.9 — every new method is additive — but the version bump signals "this surface is now the supported way to enrich Mushi reports".

  ### `@mushi-mushi/web` — power-user instance methods

  ```typescript
  const mushi = Mushi.init({ projectId: 'proj_xxx', apiKey: 'mushi_xxx' });

  // Identify the active reporter (also forwarded to @sentry/browser if loaded).
  mushi.identify({ id: 'usr_42', email: 'aya@example.com', segment: 'beta' });

  // Sticky scalar tags. Up to 64 keys; values are string | number | boolean.
  // Tags ride on every subsequent report and are GIN-indexed server-side
  // (`?tag=plan:pro` filter on /v1/admin/reports).
  mushi.setTag('feature', 'checkout-v2');
  mushi.setTags({ plan: 'pro', region: 'apac', experiment: 'B' });
  mushi.clearTag('experiment');

  // Manual breadcrumbs. Route changes / console.error / [data-testid] clicks
  // are captured automatically by `installAutoBreadcrumbs()`.
  mushi.addBreadcrumb({
    category: 'business',
    level: 'info',
    message: 'cart.checkout_started',
    data: { itemCount: 3, currency: 'JPY' },
  });

  // Structured exception capture. Accepts Error, string, plain object, null,
  // or undefined — anything `try { } catch (e) { }` can land on. The SDK
  // normalises the throw, attaches the breadcrumb buffer + sticky tags +
  // active Sentry context, and submits as a `bug` report.
  try {
    await runCheckout();
  } catch (err) {
    mushi.captureException(err, {
      level: 'error',
      tags: { surface: 'checkout' },
      extras: { orderId: 'ord_123' },
    });
  }
  ```

  ### `@mushi-mushi/web` — Sentry handshake v2

  The widget now auto-detects `@sentry/browser` v7 / v8 / v9 and captures the full active scope into `MushiReport.sentryContext`: `eventId`, `replayId`, `traceId`, `spanId`, `transaction`, `release`, `environment`, `user`, breadcrumbs, tags, and a deep-link `issueUrl`. In the other direction, every Sentry event raised after a Mushi report is tagged with `mushi.report_id`, so the admin's report drawer can render `Open in Sentry →` and the Sentry issue page can deep-link back into Mushi without any host-app glue code.

  ### `@mushi-mushi/core` — new public modules
  - **`createBreadcrumbBuffer(options?)`** — 50-entry ring buffer of `{ timestamp, category, level, message, data? }`. Long messages truncate at 500 chars _at insert time_ so a runaway log line can't push useful crumbs out of the buffer. PII scrubbing runs at report-snapshot time (not at insert) so in-app debugging stays unredacted while the wire payload stays clean.
  - **`normaliseThrown(thrown)`** — turns any thrown value (`Error`, string, plain object, `null`, frozen `DOMException`) into `{ name, message, stack?, cause? }` with an 8 KB stack cap and cyclic-cause guards. Powers `Mushi.captureException()`; exposed so adapters (Vue / Svelte / Angular / RN) can ship their own thin wrappers without re-implementing the normalisation.
  - **`captureEnvironment()` expansion** — same one-call API, richer payload: viewport + screen + DPR, **User-Agent Client Hints** when supported (`brands`, `mobile`, `platform`, `model`, plus the high-entropy values resolved out-of-band and folded back in on the next capture), accessibility prefs (`prefers-reduced-motion`, `prefers-color-scheme`, `prefers-contrast`), online / displayMode / page title, and a one-shot **page-load timing** read from `PerformanceNavigationTiming` (TTFB, DOMContentLoaded, FCP, LCP). Every individual field stays optional so a Safari / Firefox / iOS WebView still produces a useful payload.

  ### New public types

  | Type                           | Notes                                                                                                                                                                                                                  |
  | ------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
  | `MushiBreadcrumb`              | `{ timestamp, category, level: 'debug' \| 'info' \| 'warning' \| 'error' \| 'critical', message, data? }`. Mirrors the Sentry breadcrumb shape so the admin can interleave Mushi + Sentry breadcrumbs on one timeline. |
  | `MushiSentryContext`           | Rich Sentry handshake captured via `@sentry/browser`. Exposed as `SentryContext` re-export from `@mushi-mushi/web`.                                                                                                    |
  | `MushiCaptureExceptionOptions` | `{ level?, tags?, extras?, category?, userIntent? }` overrides passed to `captureException(err, opts)`.                                                                                                                |
  | `NormalisedException`          | Return type of `normaliseThrown(err)`.                                                                                                                                                                                 |

  ### Server-side enrichment (already shipped)

  The Mushi server promotes the new fields to dedicated columns: `reports.breadcrumbs` (jsonb, GIN-indexed), `reports.tags` (jsonb, GIN-indexed), and `reports.sentry_trace_id` / `reports.sentry_release` / `reports.sentry_environment` (each backed by a partial b-tree index). The admin's `GET /v1/admin/reports` endpoint accepts `?tag=key:value`, `?trace=<sentry_trace_id>`, `?release=<…>`, and `?sentryEnv=<…>` for filtered/cross-linked views. Deduplication groups still apply, and the list-row hover popover (`BreadcrumbPeek`) renders the last 5 SDK breadcrumbs without an N+1 fetch.

  ### Migration

  No breaking changes. `Mushi.init()` keeps its existing config shape; the new instance methods are additive. To opt in to auto-breadcrumbs, call `installAutoBreadcrumbs()` once after `init()` (or omit it — manual `addBreadcrumb()` continues to work either way). PII scrubbing remains opt-out per the existing `capture.scrubPii` config.

  `@mushi-mushi/react` re-exports the new types and methods through its hook surface; no consumer code change needed beyond bumping the dependency.

### Patch Changes

- Updated dependencies [84118af]
  - @mushi-mushi/core@1.0.0

## 0.9.0

### Minor Changes

- 5e04203: Mushi v2 + v2.1 — bidirectional inventory + agentic-failure gates + passive SDK discovery.

  Mushi now models the **positive** side of your app (user stories, pages, elements, actions) alongside the negative reports it has always tracked, then verifies the two stay in sync via five pre-release gates and a synthetic monitor. New in v2.1: the SDK can passively discover routes / testids / outbound APIs and Claude drafts the inventory.yaml for you, so most teams will never hand-author one.

  **SDK (`@mushi-mushi/web` + `@mushi-mushi/core` + `@mushi-mushi/react`)**
  - New `capture.discoverInventory` config (off by default) — `Mushi.init({ capture: { discoverInventory: { enabled: true, captureDomSummary: true, throttleMs: 60_000, routeTemplates: ['/practice/[id]', '/tags/[slug]'], userIdSource: 'auto' } } })`. The SDK observes navigation, picks out `data-testid` attributes, the most prominent heading, and the recent network paths captured for repro, then POSTs a sparse, PII-safe payload to `/v1/sdk/discovery`. User identifiers are SHA-256 hashed in the browser; query string values are dropped (only the keys are kept).
  - New public types: `MushiDiscoverInventoryConfig`, `MushiDiscoveryEventPayload`.
  - New API client method: `postDiscoveryEvent`.

  **`@mushi-mushi/inventory-schema` (new package, 0.1.0)**
  - Zod + JSON-Schema source-of-truth for `inventory.yaml` v2 (`schema_version: 2.0`). Used by the admin ingester, the CI gate runner, the LLM proposer, and the GitHub Action.
  - Exports: `parseInventory` (yaml string → typed inventory), `validateInventory` (already-parsed object → typed inventory), `inventorySchema`, `inventoryJsonSchema`, `computeStats`, plus the per-node Zod schemas (`appSchema`, `pageSchema`, `elementSchema`, `userStorySchema`, `apiDepSchema`, `dbDepSchema`, `testRefSchema`, `authConfigSchema`).

  **`eslint-plugin-mushi-mushi` (new package, 0.1.0)**
  - Two rules wired into the v2 gate suite (Gates 1 + 2):
    - `mushi-mushi/no-dead-handler` — flags JSX props matching `/^on[A-Z]/` (and same-named object properties) whose handler body is empty (`() => {}`), returns only `null` / `undefined`, contains only `console.log` / `console.warn` calls, or `throw new Error('not implemented')`. Unwraps `useCallback` / `useMemo`, ignores `*.stories.*` / `*.test.*` / `*.spec.*` by default, and accepts a `// mushi-mushi-allowlist: <reason>` opt-out comment.
    - `mushi-mushi/no-mock-leak` — flags imports of `@faker-js/faker` / `faker` / `msw` / `nock` / `axios-mock-adapter` from non-test paths, arrays of placeholder objects with names like `John Doe` / `Jane Doe` (≥2 entries, ≥50% of array), and stringly-typed `lorem ipsum` / `placeholder@example.com` content. Test paths (`__tests__/`, `tests/`, `*.test.*`, `*.spec.*`, `*.mock.*`, etc.) are ignored entirely.
  - Ships a `recommended` config preset that turns both rules on at `error`.

  **`@mushi-mushi/mcp-ci` (0.2.2 → 0.3.0)**
  - Five new commands (also exposed via the `mushi-mushi-gates` GitHub Action):
    - `gates` — runs the v2 pre-release gates against a project and posts a composite GitHub status check.
    - `discover-api` — emits an OpenAPI / inventory contract doc from the project's current inventory snapshot.
    - `discovery-status` — prints a human-readable summary of routes / events / users / freshness from the SDK's discovery stream.
    - `propose` — kicks the LLM proposer for a project and waits for the draft to land.
    - `auth-bootstrap` — refreshes the crawler's authenticated session by running the `inventory.yaml` `auth.scripted` block via Playwright (used by the new `@mushi-mushi/inventory-auth-runner` service).
  - New action inputs / outputs documented in `packages/mcp-ci/README.md`; the GitHub Action `action.yml` exposes the new commands directly.

### Patch Changes

- Updated dependencies [5e04203]
  - @mushi-mushi/core@0.9.0

## 0.8.0

### Minor Changes

- ef0036d: Ship SDK dogfood hardening and a two-way reporter channel.
  - Ignore Mushi's own config/report/notification requests in network capture and proactive API cascade detection.
  - Add `Mushi.diagnose()` for endpoint, CSP, widget, capture, runtime-config, and SDK-version health checks.
  - Send `sdkPackage` and `sdkVersion` with reports, expose `/v1/sdk/latest-version`, and surface outdated SDK state in the widget.
  - Add `widget.anchor`, deployment presets, privacy screenshot masks/blocks, screenshot removal, `setScreen()`, and normalized repro timelines.
  - Add reporter history/reply APIs so the widget can show report status, developer replies, and reporter responses.
  - Add Capacitor bottom-dock trigger inset presets.

### Patch Changes

- Updated dependencies [ef0036d]
  - @mushi-mushi/core@0.8.0

## 0.7.0

### Minor Changes

- 15462c8: Add production-grade trigger controls for embedded apps: manual and attach modes, runtime show/hide APIs, edge-tab and smart-hide behavior, configurable insets, and React Native custom launcher/shake support.

### Patch Changes

- Updated dependencies [15462c8]
  - @mushi-mushi/core@0.7.0

## 0.5.1

### Patch Changes

- b441c55: Fix runtime SDK config delivery and native mobile trigger behavior.
  - Add public SDK runtime config endpoints, admin persistence, cache headers,
    and typed runtime config support.
  - Let web capture modules follow runtime config changes after startup.
  - Add native user/metadata/category context wiring and harden mobile overlay
    lifecycle behavior.
  - Add Swift Package Manager support for the Capacitor iOS plugin.

- Updated dependencies [b441c55]
  - @mushi-mushi/core@0.5.1

## 0.5.0

### Minor Changes

- 48858bb: Bug-capture widget redesign — "Mushi Mushi Editorial" (2026-04-24)

  The floating widget has been redesigned end-to-end to lean into the brand
  (虫々 = "bug, bug" in Japanese) instead of the generic SaaS chatbot look it
  shipped with. No API or config changes — purely visual + a few quality-of-life
  keyboard wins.

  **Visual**
  - Paper + sumi ink palette (`#F8F4ED` cream / `#0E0D0B` ink) replaces the
    previous purple-on-white. Single 朱 vermillion accent (`#E03C2C`) used as
    a hanko stamp colour.
  - Trigger is now a rounded paper card with a vermillion bottom edge and a
    pulsing 朱 dot — reads as a real 印鑑 stamp, not a floating round button.
  - System serif display stack (Iowan/Palatino/Georgia) for headings; mono
    for the new `01 / 03` step-counter ledger and the "REPORT · HH:MM:SS"
    receipt timestamp. Zero web-font fetches.
  - Editorial contents-list category step (1px hairline rules, no card
    stacking), arrow-on-hover cues, vermillion focus underline.
  - Success step renders a 朱印 ring with the kanji `受` ("received").
  - All design tokens are named by **material** (`paper`, `ink`, `rule`,
    `vermillion`) rather than role (`primary`, `secondary`).

  **Keyboard / a11y**
  - New `⌘ / Ctrl + Enter` shortcut submits from anywhere in the panel.
  - Footer hint advertises the shortcut.
  - Textarea autofocus on the details step (one fewer Tab to start typing).
  - `prefers-reduced-motion` is fully honoured — animations collapse to
    instant, success stamp jumps to the final frame.
  - Panel gets `aria-modal="true"`; trigger advertises `aria-haspopup` /
    `aria-expanded`.

  **Reliability**
  - `MushiWidget.destroy()` now clears the success-state and auto-close
    timers, preventing a host that unmounts mid-submit from holding a
    reference to the destroyed widget for ~3.3s.

### Patch Changes

- Updated dependencies [48858bb]
  - @mushi-mushi/core@0.5.0

## 0.4.1

### Patch Changes

- d4d6933: Growth plan — storefronts pass (2026-04-24)

  Phase 0 of the zero-budget 90-day growth plan: polishing the npm pages and
  README so they convert attention into stars and installs. No behaviour changes;
  metadata only.
  - **npm keyword arrays expanded across all 14 publishable packages.** Added
    discoverability terms developers actually type into npm search:
    `user-report`, `feedback-widget`, `sentry-alternative`, `auto-fix`,
    `llm-ops`, `ai-agent`, plus framework-appropriate specifics (e.g.
    `claude-code`, `codex`, `copilot` on `@mushi-mushi/mcp`). Keyword counts
    after the pass: 14–32 per package.
  - **README star CTA footer.** Added the bilingual _"もしMushi-chanのお役に立てたら、
    ⭐ をひとつ"_ line with links to the stargazers page, issue tracker, and
    Bluesky handle. Research says a single explicit star ask converts 2–5% of
    lurkers.
  - **New `docs/marketing/` folder** with the full growth kit: `VOICE.md`,
    `STOREFRONTS.md`, `snippets.md` (drafted hooks, Show HN, Reddit, LinkedIn,
    dev.to, Product Hunt, YouTube Short), `launch-week.md`, `content-plan.md`
    (8 compounding blog post outlines), `drip-channels.md` (11 awesome-lists,
    9 newsletter targets, Discord / Slack etiquette), `social-cadence.md`
    (Bluesky / X weekly rhythm), and `measurement.md` (the 5 numbers to watch
    each Friday).

  No SDK surface or runtime changes — safe to land before any launch week.

- Updated dependencies [d4d6933]
  - @mushi-mushi/core@0.4.1

## 0.4.0

### Minor Changes

- 71b2fe8: Full-PDCA dogfood hardening wave (2026-04-22).

  Web SDK:
  - New `@mushi-mushi/web/test-utils` entry-point exposing `triggerBug()`,
    `openReport()`, and `waitForQueueDrain()` for deterministic Playwright
    round-trips. Import from `@mushi-mushi/web/test-utils` — zero cost at
    runtime for production bundles.
  - Tightened size-limit budget to 15 KB gzipped (previously 30 KB
    uncompressed). No API changes.

  Core SDK:
  - No code changes; bumped for consistency with the `web` SDK so
    downstream frameworks pick up the new test-utils exports transitively.

  Framework SDKs (react / vue / svelte / angular / react-native /
  capacitor / node):
  - No code changes. Coupled minor bump so the workspace stays on a single
    MAJOR.MINOR track; patch-only drift across adapters has historically
    caused dependency-resolution confusion for customers.

  Launcher:
  - Rewired the Claude Code agent adapter behind the new
    `MUSHI_ENABLE_CLAUDE_CODE_AGENT=1` flag and wired it up to the local
    `claude` CLI (binary path overridable via `MUSHI_CLAUDE_CODE_BIN`).
    The README "Status" column now reflects "working — opt-in".

### Patch Changes

- Updated dependencies [71b2fe8]
  - @mushi-mushi/core@0.4.0

## 0.3.1

### Patch Changes

- 6e01dc7: Ship `CONTRIBUTING.md`, `CODE_OF_CONDUCT.md`, and `SECURITY.md` inside every published tarball, and enable npm provenance (sigstore-signed build attestation) for every publishable package. Both changes target package-health signals surfaced by Snyk (`security.snyk.io/package/npm/<name>`) and Socket (`socket.dev/npm/package/<name>`):
  - **Community files in-tarball.** Snyk and Socket only credit community signals when the files are shipped inside the npm tarball, not when they live at the monorepo root. A pre-commit guard (`scripts/sync-community-files.mjs --check`) and the `pnpm release` script now auto-sync from the canonical root copies to prevent drift.
  - **`publishConfig.provenance: true` everywhere.** The Release workflow already set `NPM_CONFIG_PROVENANCE=true` at the job level, but per-package `publishConfig` is the explicit signal Socket reads for its Supply Chain score. `@mushi-mushi/cli`, `create-mushi-mushi`, and `mushi-mushi` already had it; the remaining 20 publishable packages now match.
  - **`.github/FUNDING.yml`** points at GitHub Sponsors so the repo exposes a funding signal to scanners and the GitHub UI.

  No runtime behaviour changes. No breaking changes for consumers.

- Updated dependencies [6e01dc7]
  - @mushi-mushi/core@0.3.1

## 0.3.0

### Minor Changes

- 81336e9: Wave S1 — security hot patches.
  - `@mushi-mushi/core`: client-side PII scrubbing parity with server (emails, phone, credit cards, US SSN, bearer tokens, API keys, UK IBAN/sort codes, IPv4/IPv6); new `MushiOfflineConfig.encryptAtRest` option that wraps the offline queue in AES-GCM 256 via Web Crypto + IndexedDB (non-extractable key). Legacy plaintext rows remain readable during a one-time migration.
  - New `MushiSDKInstance.captureEvent(input)` for programmatic bug reports outside a user-driven click (obeys rate-limit, PII scrub, and offline queue) and `identify(userId, traits?)` as an ergonomic alias for `setUser` with merged traits.

### Patch Changes

- Updated dependencies [81336e9]
  - @mushi-mushi/core@0.3.0

## 0.2.1

### Patch Changes

- fc5c58e: **One-command setup wizard + npm discoverability sweep.**
  - **`@mushi-mushi/cli` `0.3.0`**: New `mushi init` command — interactive wizard built on `@clack/prompts` that auto-detects framework (Next, Nuxt, SvelteKit, Angular, Expo, Capacitor, plain React/Vue/Svelte, vanilla), package manager (npm/pnpm/yarn/bun), installs the right SDK, writes env vars with the right prefix (`NEXT_PUBLIC_`, `NUXT_PUBLIC_`, `VITE_`), warns when `.env.local` isn't gitignored, and prints the framework-specific snippet. Idempotent: never overwrites existing `MUSHI_*` env vars. Exposes new `./init` and `./detect` subpath exports for downstream packages.
  - **`mushi-mushi` `0.3.0` (NEW, unscoped)**: One-command launcher — `npx mushi-mushi` runs the wizard. Gives the SDK a single brand entry point on npm so users don't have to know to look under `@mushi-mushi/*` first.
  - **`create-mushi-mushi` `0.3.0` (NEW)**: `npm create mushi-mushi` — same wizard via the standard npm-create convention.
  - **All 16 published packages**: keyword sweep — every package now ships `mushi-mushi` plus its framework-specific terms (`react`, `next.js`, `vue`, `nuxt`, `svelte`, `sveltekit`, `angular`, `react-native`, `expo`, `capacitor`, `ionic`, etc.) plus product terms (`session-replay`, `screenshot`, `shake-to-report`, `sentry-companion`, `error-tracking`, `ai-triage`) for npm search ranking.
  - **All SDK READMEs**: discoverability cross-link header at the top — points users to the wizard and to every other framework SDK so people who land on `@mushi-mushi/react` can find `@mushi-mushi/vue` and vice-versa.
  - **Root README**: quick-start now leads with `npx mushi-mushi`, with the manual install path documented as the fallback. Packages table gains a row for the launcher.

- 41b6aa7: **admin console UX overhaul + microinteraction sweep + 4 frontend bug fixes (no SDK behaviour change).**

  The published SDKs are unchanged in this release; the bump is to align the npm tarball with the updated cross-link README + the new admin console (`@mushi-mushi/admin@0.1.0`) that SDK consumers are pointed at from the dashboard.

  What ships behind it (admin-side, visible to anyone running `npx mushi-mushi` and landing in the console):
  - `PageHelp` defaults open only on the user's first ever visit (single global `mushi:visited` flag) instead of bombarding returning admins with re-opened help on every page.
  - `PageHeader` accepts a `projectScope` prop; `Reports / Fixes / Judge / Graph / Health / Compliance` thread the active project name through so headers read `Reports · glot-it`.
  - New `<ResultChip>` primitive — persistent inline `✓ Connection OK · 2s ago` receipt for every Test / Run / Trigger button. Adopted across BYOK / Firecrawl / Health quick-tests.
  - Layout-shaped skeletons (`DashboardSkeleton`, `TableSkeleton`, `DetailSkeleton`, `PanelSkeleton`) replace 22 page-level spinner-on-blank loaders so first paint matches the loaded layout.
  - Microinteractions: animated toasts (in 180ms / out 140ms), modal scrim fade-in + panel scale-in, sliding-underline tab indicator on Settings (with `ResizeObserver` so it stays aligned on viewport resize).
  - Pre-setup dashboard reveal: brand-new admins see `SetupChecklist + HeroIntro` only until the first report lands.

  Frontend bug fixes:
  - `ByokPanel` `testedAt` no longer recomputes `new Date()` on every render — the `<RelativeTime>` chip now correctly reads "X seconds ago" instead of perpetually "just now".
  - `toast` exit-timer guard prevents double-dismiss from leaking the original timer.
  - `ReportsKpiStrip` surfaces `/v1/admin/reports/severity-stats` failures inline with retry instead of silently rendering zeros.
  - `Compliance` DSAR creation switched to snake_case + explicit `projectId` to match the backend validator (was producing a persistent 400).
  - `Sentry.withSentryReactRouterV7Routing` wrapper moved to the auth-gate inner Routes so transactions report parametrized names (`/reports/:id`) instead of being collapsed to `/*`.
  - `SeverityStackedBars` no longer composes two scale ratios — non-max columns now render at their true height.

  Server-side compliance fixes (deployed separately to Supabase Edge Functions, not part of the npm tarball but part of this release):
  - `logAudit()` calls in `compliance/retention`, `compliance/dsars` (POST + PATCH), and `compliance/evidence/refresh` rewritten to use positional args; new `'compliance.dsar.updated'` audit added to PATCH (was a missing audit row); `cronRun.complete()` corrected to `cronRun.finish()` in `soc2-evidence`.

- Updated dependencies [fc5c58e]
- Updated dependencies [41b6aa7]
  - @mushi-mushi/core@0.2.1

## 0.2.0

### Minor Changes

- 7567cee: # v0.6.0 — hardening + agentic-fix orchestration

  This release closes the highest-priority gaps between the V5 whitepaper and the
  running code. It is the first of four releases on the [V5.3 roadmap](../MushiMushi_Whitepaper_V5.md#appendix-c-implementation-roadmap)
  and the breaking-change surface is **zero** for SDK consumers.

  ## Highlights
  - **Vision air-gap**: Stage-2 vision analysis now sees the screenshot only with
    trusted metadata; visible text in the image is captured separately and
    flagged so prompt-injection attempts (e.g. an attacker writing "ignore all
    previous instructions" inside their screenshot) cannot influence
    classification. (V5.3 §2.3.2)
  - **Judge OpenAI fallback**: `judge-batch` now falls back to OpenAI
    (`gpt-4.1` by default) when Anthropic is unavailable, restoring the
    self-improvement loop during outages. Configure via
    `project_settings.judge_fallback_provider`. (V5.3 §2.7)
  - **Blast-radius MV refresh**: `blast_radius_cache` is now refreshed every
    15 minutes via `pg_cron` with a `REFRESH MATERIALIZED VIEW CONCURRENTLY`
    guarded by an advisory lock. Per-project graph-edge pruning runs nightly.
    (V5.3 §2.4)
  - **RAG codebase indexer**: GitHub App webhook + `mushi index <path>` CLI
    fallback for non-GitHub git hosts. Symbol-aware chunking (TS/TSX, JS/JSX,
    Python, Go, Rust). (V5.3 §2.3.4)
  - **Fix dispatch end-to-end**: Admin can dispatch fixes from the report detail
    page; status streams over Hono `streamSSE` with Bearer auth and
    CVE-2026-29085-safe sanitization. (V5.3 §2.10, §2.16)
  - **Sandbox provider abstraction**: `local-noop` (tests) and `e2b` (managed
    sandbox) implementations behind a `SandboxProvider` interface; per-event
    audit log in `fix_sandbox_events`. The orchestrator refuses `local-noop` in
    production. (V5.3 §2.10)
  - **True MCP adapter**: `McpFixAgent` speaks JSON-RPC 2.0 with `tools/call`
    and supports SEP-1686 long-running Tasks. The misnamed `generic_mcp` agent
    is renamed to `rest_fix_worker`; the old export is kept as a deprecated
    alias for one more minor. (V5.3 §2.10)
  - **BYOK schema**: `byok_anthropic_key_ref` / `byok_openai_key_ref` columns
    with audit log; resolver helper falls back to env when no BYOK is set.
    End-to-end wiring lands in v0.8.0. (V5.3 §2.18)

  ## Cross-cutting fixes
  - Widget min description length raised from 5 to 20 chars (server zod schema
    matched). Empirically removes ~30% of unactionable reports.
  - `recordPromptResult` now scopes by `(project_id, stage, version)` so two
    projects sharing a version label cannot corrupt each other's running
    averages. New unique index enforces this.
  - Cloud URL: SDK default endpoint now points at the live Supabase Cloud
    function URL instead of the unbound `api.mushimushi.dev` placeholder.
    Self-hosted users MUST override `apiEndpoint` (no behaviour change).
  - README updated to honestly reflect what's shipped vs. scaffolded.

  ## Migrations included

  `20260418000000_vision_air_gap`, `20260418000100_judge_fallback`,
  `20260418000200_blast_radius_mv_refresh`, `20260418000300_codebase_indexer`,
  `20260418000400_fix_dispatch_jobs`, `20260418000500_sandbox_audit`,
  `20260418000600_mcp_agent_enum`, `20260418000700_prompt_versions_unique`,
  `20260418000800_byok_keys`.

  ## Breaking changes

  None for SDK consumers. Operators with custom `autofix_agent = 'generic_mcp'`
  should migrate to `'rest_fix_worker'` (deprecated alias still works through v0.7).

- 7567cee: # v0.7.0 — on-device classification, real-time triage, AG-UI, fine-tune pipeline, intelligence reports, AGE phase 1

  focuses on intelligence and operator UX: cheaper inference (move junk
  filtering on-device), live collaboration on the report queue, a typed
  agent↔frontend streaming protocol, and a real fine-tune lifecycle.

  This release is **non-breaking** for SDK consumers. New surface only.

  ## Highlights
  - **On-device pre-classifier** (`@mushi-mushi/wasm-classifier`, public 0.1.0):
    ships both a zero-dependency heuristic mode and an ONNX mode (lazy-loads
    `onnxruntime-web` only when wired up). Plugs into `submitReport` via
    `preFilter.wasmClassifier`. Cuts LLM cost by ~25-40% on noisy widgets and
    keeps obvious junk on-device. (V5.3 §2.13)
  - **Real-time collaboration on reports**: `report_comments` (threaded,
    optionally visible to the reporter) and `report_presence` (15-second TTL,
    pruned via `pg_cron`). Admin `ReportDetailPage` now shows presence badges
    and a comments panel powered by Supabase Realtime. (V5.3 §2.14)
  - **AG-UI streaming protocol** (v0.4): the fix-dispatch SSE stream now emits
    typed envelopes (`run.started`, `run.status`, `run.tool_call`,
    `run.completed`, `run.failed`, `run.heartbeat`) alongside the legacy
    `event: status` frames. Backwards compatible. CVE-2026-29085 sanitization
    re-validated for the structured envelope. (V5.3 §2.15)
  - **Fine-tune pipeline**: extended `fine_tuning_jobs` with
    `export_format`, `validation_report`, `promote_to_stage` and friends.
    New helpers `gatherTrainingSamples`, `renderJsonl`, `validateTrainedModel`,
    `promoteFineTunedModel`. New REST endpoints
    `POST /v1/admin/fine-tuning/:id/{export,validate,promote,reject}`.
    Admin UI surfaces the full pipeline stepper with PII-leakage and accuracy
    gates before promote is allowed. (V5.3 §2.15 self-improvement loop)
  - **Bug intelligence reports**: weekly digests are now persisted to
    `intelligence_reports`, listable via `GET /v1/admin/intelligence`, and
    exportable as PDF via the browser's native print pipeline (zero new
    npm dependencies). New admin page surfaces history + a printable HTML
    preview per week. (V5.3 §2.16)
  - **Opt-in cross-customer benchmarking**: `intelligence_benchmarks_mv`
    enforces k-anonymity ≥ 5 contributing projects per bucket. Per-project
    opt-in toggle in Settings; off by default. No project IDs, names, or PII
    leak across tenants. Refreshed nightly via `pg_cron`. (V5.3 §2.16)
  - **Apache AGE parallel-write graph backend (Phase 1)**: opt-in
    `graph_backend = 'sql_age_parallel'` setting mirrors every node/edge into
    AGE through SECURITY DEFINER helpers. AGE failures are logged, never
    fatal. New `mushi_age_snapshot_drift()` and admin
    `GET /v1/admin/graph-backend/status` for drift visibility. SQL stays
    authoritative; cutover is reserved for Phase 3 in V5.5. (V5.3 §2.17)

  ## Migrations included

  `20260418000900_realtime_collab`, `20260418001000_finetune_pipeline`,
  `20260418001100_intelligence_reports`, `20260418001200_age_parallel_write`.

  ## New dependencies
  - `@mushi-mushi/wasm-classifier@0.1.0` — published as a separate package so
    consumers who don't want the ONNX runtime in their bundle can stay on the
    heuristic mode.

  ## Breaking changes

  None.

  ## Operator notes
  - AGE parallel-write is **disabled by default** and requires the AGE
    extension to be installed in your Postgres. Managed Supabase Postgres
    does not currently ship AGE; the helpers degrade to graceful no-ops.
    See `packages/server/supabase/functions/_shared/age-graph.README.md`
    for the rollout phases and acceptance criteria for Phase 2 / Phase 3.
  - Cross-customer benchmarking opt-in writes a timestamp + the user id who
    flipped the switch to `project_settings.benchmarking_optin_*`. There is
    no automatic opt-in based on contract type — it is always explicit owner
    action.
  - The fine-tune validation gate refuses promotion if any of the following
    hold on the latest validation report: `accuracy < 0.85`, `driftScore > 0.25`,
    or `piiLeakageDetected = true`. Override requires re-running validation
    against a corrected eval set; there is intentionally no force-promote.

- 7567cee: # v0.8.0 — mobile parity, A2A discovery, SOC 2 readiness, residency, BYO storage, BYOK

  closes the platform-parity gap with the V5.3 whitepaper. Mobile gets
  first-class native SDKs, the public agent surface becomes A2A-discoverable,
  and customers gain the operational levers (residency, storage, keys, audit
  evidence) needed to run Mushi in regulated environments.

  This release is **non-breaking** for existing SDK consumers. New surface only.

  ## Highlights
  - **Native iOS SDK** (`MushiMushi`, SwiftPM + CocoaPods): shake-to-report
    widget, offline queue with SQLite-backed retry, automatic device context
    capture, screenshot capture via `UIGraphicsImageRenderer`, optional Sentry
    bridge for unified breadcrumbs, and a macOS GitHub Actions matrix.
    (V5.3 §2.18)
  - **Native Android SDK** (`dev.mushimushi:sdk`, Maven Central + AAR):
    feature-equivalent to the iOS SDK — shake detection via `SensorManager`,
    bottom-sheet capture UI, `OfflineQueue` with `WorkManager`-style retry,
    Sentry breadcrumb bridge, and Android CI. (V5.3 §2.18)
  - **Flutter SDK** (`mushi_mushi` on pub.dev): pure-Dart with platform
    channel bridges, `RepaintBoundary`-driven screenshot capture, shake
    detection via `sensors_plus`, and reuses the same offline-queue
    contract as the JS Core SDK. (V5.3 §2.18)
  - **Capacitor plugin** (`@mushi-mushi/capacitor`): web fallback delegates
    to `@mushi-mushi/core`; native iOS/Android delegate to the standalone
    native SDKs so a hybrid app gets the same shake/screenshot UX as a
    native app. (V5.3 §2.18)
  - **A2A Agent Card discovery**: public endpoints
    `GET /.well-known/agent-card` and `GET /v1/agent-card` advertise the
    Mushi agent's identity, skills, supported A2A versions, MCP transport
    details and auth requirements per the A2A protocol. Other agents can
    now negotiate with the Mushi platform without out-of-band config.
    (V5.3 §2.19)
  - **SOC 2 Type 1 readiness module**: new tables
    `project_retention_policies`, `data_subject_requests`, `soc2_evidence`,
    the `mushi_apply_retention()` and `mushi_rls_coverage_snapshot()`
    SECURITY DEFINER helpers, a nightly `soc2-evidence` Edge Function, and
    a new admin **Compliance** page that surfaces the latest control
    evidence (CC6.1, CC6.7, CC7.2, CC8.1, A1.2), DSAR queue, and per-table
    retention policies. (V5.3 §2.20)
  - **Data residency regions (US / EU / JP)**: opt-in pinning per project,
    cluster-aware `regionRouter` middleware that 307-redirects cross-region
    calls, an SDK-side `resolveRegionEndpoint` that primes a localStorage
    cache so subsequent calls go straight to the right cluster, and a
    public `region_routing` lookup table. The US cluster remains the
    catalog of record for project metadata. (V5.3 §2.21)
  - **BYO Storage abstraction** (`s3` / `r2` / `gcs` / `minio` / `supabase`):
    per-project `project_storage_settings`, a vault-backed credential model
    (no raw keys in DB), a zero-dependency `StorageAdapter` with inline
    SigV4 and GCS JWT signing, a healthcheck endpoint, and a new admin
    **Storage** page. Screenshots are now uploaded through the adapter
    end-to-end. (V5.3 §2.22)
  - **BYOK Anthropic / OpenAI keys end-to-end**: `resolveLlmKey` now
    flows through `fast-filter`, `classify-report` (text + vision), and
    `judge-batch`. Every LLM invocation records `key_source` (`byok`
    vs `env`) for billing reconciliation and SOC 2 evidence. New admin
    endpoints `GET / PUT / DELETE /v1/admin/byok/:provider` write keys
    to Supabase Vault via SECURITY DEFINER `vault_store_secret`, never
    to plain DB columns. New **Settings → LLM Keys** panel exposes
    rotation, clearing, and last-used timestamps with `…<last4>` hints.
    (V5.3 §2.23)

  ## Migrations included

  `20260418001300_soc2_readiness`, `20260418001400_data_residency`,
  `20260418001500_byo_storage`, `20260418001600_byok_key_source`.

  ## New packages
  - `@mushi-mushi/capacitor@0.2.0` — Capacitor plugin published to npm.
  - `MushiMushi` (iOS) — published to CocoaPods + SwiftPM.
  - `dev.mushimushi:sdk` (Android) — published to Maven Central.
  - `mushi_mushi` (Flutter) — published to pub.dev.

  ## Breaking changes

  None.

  ## Operator notes
  - **Region rollout**: a single-region deploy continues to work unchanged.
    To enable EU/JP, deploy a sibling Supabase project per region, set
    `MUSHI_REGION` on each Edge Function deployment, and CNAME
    `eu.api.mushimushi.dev` / `jp.api.mushimushi.dev` to the corresponding
    cluster. SDKs auto-discover via `/v1/region/resolve` — no SDK upgrade
    required for old clients (they just won't get the redirect optimization).
  - **BYO Storage**: secrets MUST be loaded into Supabase Vault before being
    referenced from `project_storage_settings`. The settings table only
    stores the _vault entry name_; misconfiguration falls back to the
    cluster default Supabase bucket and surfaces in the storage healthcheck
    as `degraded` rather than failing reports.
  - **BYOK**: rotating a key is non-destructive — the old vault entry is
    overwritten and the next LLM call picks up the new value within one
    second (settings cache TTL). To force every node to drop its cached
    resolution, the admin UI's **Clear** button issues a Vault delete plus
    a settings upsert that nulls the ref column.
  - **SOC 2**: the nightly evidence sweep and retention sweep are scheduled
    via `pg_cron`. Verify both jobs are active with
    `SELECT jobname, schedule FROM cron.job WHERE jobname LIKE 'soc2-%' OR jobname LIKE 'mushi-%';`.
  - **A2A Agent Card** is intentionally public (no auth) so peer agents can
    discover Mushi. It advertises auth requirements but never the keys
    themselves.

### Patch Changes

- 7567cee: Republish all SDK packages with resolved dependency specifiers.

  The 0.1.0 tarballs were published with `"@mushi-mushi/core": "workspace:*"` (and similar) baked into `dependencies` because `changeset publish` ran without `changeset version` having rewritten the workspace protocol. Every external `npm install` failed with `EUNSUPPORTEDPROTOCOL`.

  This patch republishes every SDK package with real semver ranges in its dependencies. A new pre-publish guard (`scripts/check-workspace-protocol.mjs`) and post-publish verifier (`scripts/verify-published-tarballs.mjs`) prevent recurrence.

- Updated dependencies [7567cee]
- Updated dependencies [7567cee]
- Updated dependencies [7567cee]
- Updated dependencies [7567cee]
  - @mushi-mushi/core@0.2.0

## 0.1.0

### Minor Changes

- Initial public release of the Mushi Mushi SDK platform.
  - `@mushi-mushi/core` — universal bug-report engine with structured logging, PII scrubbing, offline queue
  - `@mushi-mushi/web` — browser SDK with session replay, console/network/click capture, proactive detection
  - `@mushi-mushi/react` — React hooks and provider (`MushiProvider`, `useMushi`, `useMushiReport`)
  - `@mushi-mushi/react-native` — React Native SDK with shake-to-report and bottom sheet widget
  - `@mushi-mushi/vue` — Vue 3 composables (`useMushi`) and plugin
  - `@mushi-mushi/svelte` — Svelte stores and context integration
  - `@mushi-mushi/angular` — Angular service and module
  - `@mushi-mushi/mcp` — Model Context Protocol server for AI-assisted triage
  - `@mushi-mushi/cli` — CLI for project setup and report management

### Patch Changes

- Updated dependencies
  - @mushi-mushi/core@0.1.0
