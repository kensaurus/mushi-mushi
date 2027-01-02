# @mushi-mushi/react-native

## 0.30.6

### Patch Changes

- 47fe3eb: The notice about your reports now asks "A fix for your bug is ready. Does it work for you?" before any other update, in every language the widget speaks. "View" opens that report. Before, the question was counted into "3 updates on your reports" and was easy to miss. A reply from the developer still comes first.
- Updated dependencies [47fe3eb]
- Updated dependencies [47fe3eb]
  - @mushi-mushi/core@1.53.1
  - @mushi-mushi/web@1.53.1

## 0.30.5

### Patch Changes

- 3468194: A report sent while the app's API key is rejected is now kept on the phone, as on the web. It arrives once the key works again. Before, the form said it was not sent, and nothing kept it. Now the person reads that it is saved and will be sent when the key is fixed. `submitReport()` answers `queued: true` with `failureKind: 'credentials'`.
- Updated dependencies [3468194]
  - @mushi-mushi/core@1.53.0
  - @mushi-mushi/web@1.53.0

## 0.30.4

### Patch Changes

- 04dea64: The report form keeps what was typed when it closes before Send, by a swipe, a tap beside it or the back button: the words are there at the next opening. They stay in memory only, never on the phone's storage, and go when the report is sent, when the person clears them, and at sign-out.

## 0.30.3

### Patch Changes

- 2a0ccf6: When a report is kept on the device and its screenshot was too large, the receipt now says that the screenshot is not part of it. Before, only a report that was sent at once said so. In React Native, `submitReport()` returns `screenshotDropped: true` for such a kept report as well.
- Updated dependencies [2a0ccf6]
- Updated dependencies [2a0ccf6]
- Updated dependencies [2a0ccf6]
- Updated dependencies [2a0ccf6]
- Updated dependencies [2a0ccf6]
- Updated dependencies [2a0ccf6]
- Updated dependencies [2a0ccf6]
- Updated dependencies [2a0ccf6]
  - @mushi-mushi/web@1.51.0
  - @mushi-mushi/core@1.51.0

## 0.30.2

### Patch Changes

- 417732f: Signing somebody in no longer asks Mushi Mushi whether they have reports. The SDK asks for news only on a device that has sent a report, or where the person opened "Your reports" and one was listed. After a sign-out or on a new device, a notice about an answer appears only once they have opened that list.

  The signed identity from `identifyWithToken()` no longer travels with every call. It goes with reports, the person's own reports, rewards, the assistant, and the start and pages of a counted visit. The token needs only `sub` and `exp`; `email` and `name` are optional.

- 417732f: A report keeps the person who wrote it when the first try gets no answer. The second try used to look up who is signed in once more, so a visitor's report could be listed under somebody who signed in a few seconds later.
- Updated dependencies [417732f]
- Updated dependencies [417732f]
  - @mushi-mushi/core@1.50.5
  - @mushi-mushi/web@1.50.5

## 0.30.1

### Patch Changes

- b96267e: The last versions (core and web 1.50.2, React Native 0.30.0) went to npm only under the preview tag `next`, so a normal install still gave the ones before. This release is the same code for everybody. The release script no longer makes a preview while a finished version waits.
- Updated dependencies [b96267e]
  - @mushi-mushi/core@1.50.4
  - @mushi-mushi/web@1.50.4

## 0.30.0

### Minor Changes

- 63dd03a: The report form, "Your reports" and the update notice now speak the person's language: English, Japanese, Thai, Spanish or Chinese. On phones they were always in English. New option `widget.locale`: pass your app's own language, for example `widget={{ locale: 'th' }}`. Without it the widget follows the phone. The default caption under the screenshot is translated too, and a report now carries the phone's real language, which was `en` for everyone on React Native's new architecture.

### Patch Changes

- 63dd03a: A report saved on the phone now arrives once, and its answer is announced.

  - Saved reports also go out when the app comes back to the front, not only when it starts or the connection returns.
  - A report saved while others are being sent is no longer lost, and nothing is sent twice.
  - A saved report that the server will never accept no longer holds back the ones behind it. A wrong key, a key without the right scope or a used-up quota still keeps them, as these can be put right.
  - A send that gets no answer ends after a minute instead of waiting for good.
  - When the first report of a phone was saved and sent later, the notice for the developer's reply was never shown. It is now.
  - When a picture makes a report too large, the report goes without it, as on the web, and the receipt says so. `submitReport` then returns `screenshotDropped: true`.

- 63dd03a: A returning person who sends a report before the app has confirmed who they are now finds it under "Your reports", with its answer. The report waits up to 3 seconds for the sign-in, less when the page or the app is left, then goes out as before. A new guest never waits, and somebody else who signs in meanwhile gets nothing of the last person.
- 63dd03a: A report that was sent leaves an empty form. The words and the picture came back when the person went from the receipt to "Your reports" and back, and one press sent them twice. A report that was not sent keeps everything.
  "What happened?" and its answers are now there in Chinese, Thai and Spanish too.
- 63dd03a: When a developer replies to a report or asks a question, the person now always gets the update notice, once per answer. Before, any other notice on the same day kept the answer hidden. On the web the notice also comes while the page is open. Other news keeps its limit of one notice per visit and per day, and `notifications.toast: false` still turns all of them off.
- 63dd03a: The notice for a developer's reply or question now stays until the person opens or closes it. Before, it counted as seen the moment it was shown: in a phone app it could come up behind the start screen, close itself after 8 seconds and never return, and on the web leaving the page was enough. If the app is closed or the page is left before that, the next start shows the notice again, unless the answer was read in the meantime. As it stays, it leaves room for the app's bottom menu: in React Native it keeps the distance of `widget.inset.bottom` (96 without one) and sits above the floating button, and on the web it now also clears a bottom bar that appears after it, or an inset next to a bottom banner. In React Native, its View button now opens the answered report itself, as on the web; with answers on several reports it opens the list, and the list there now shows reports with unread news first. Other news still closes itself in the app and keeps its limit of one notice per visit and per day. The React Native Ask tab now says in the reader's language when the assistant can not be reached.
- 63dd03a: Someone you sign in with a signed token hears about their answers again after a sign-out, and on a new phone or browser. Before, no notice came until they opened "Your reports". The SDK now asks once whether they have reports. If they have none, it does not ask again for 24 hours. Nothing changes for guests and for people named only with `identify()`.
- 63dd03a: A report that is saved on the phone because it could not be sent no longer looks like a failure. The form makes room for a receipt that says the report is waiting and goes out by itself, so nobody presses Send twice. A report that could not be saved, or that the server will never accept (refused as not valid, or too large even without its picture), says so and keeps the text. Such a report used to be saved as well and held back every later one. All of these messages now come in the language of the form.
- 63dd03a: Reports saved on the phone no longer take up so much of the app's storage that they, or the app's own data, can be lost. When the saved reports grow too large together, the oldest pictures are left out; the words always stay. If the phone's storage can not be read for a moment, a new report is not written over the saved ones: the form says it was not sent and keeps the text.

  "Sending too fast" now says, in every language, that the report is saved and is sent again by itself. It no longer promises that for about a minute later.

- 63dd03a: People who are signed in now get the notice for a developer's answer when they open the app or the page. Before, the SDK asked once at the start, when the app had not yet said who is there, and not again until they left and came back. It now asks when their reports open. An open notice goes away on a sign-out or when another person signs in, and an answer that was asked for the last person is never shown to the next one.

  `onReporterUpdate` follows the same rules, so an app can draw a lasting mark from it: it also fires when somebody signs in and after an answer was read, and with 0 at once on a sign-out or a change of person. The notice and the listeners share one request, and nothing is asked for a person who has not signed in again.

  In React Native, the "waiting on this phone" receipt turns into the normal one when the report goes out while it is still open.

- 63dd03a: The Send button and the title of the report form have their words again, and so has the button that sends a reply under "Your reports". Since @mushi-mushi/web 1.42 those buttons were bars without text.
- Updated dependencies [63dd03a]
- Updated dependencies [63dd03a]
- Updated dependencies [63dd03a]
- Updated dependencies [63dd03a]
- Updated dependencies [63dd03a]
- Updated dependencies [63dd03a]
- Updated dependencies [63dd03a]
- Updated dependencies [63dd03a]
- Updated dependencies [63dd03a]
- Updated dependencies [63dd03a]
- Updated dependencies [63dd03a]
- Updated dependencies [63dd03a]
- Updated dependencies [63dd03a]
- Updated dependencies [63dd03a]
  - @mushi-mushi/core@1.50.2
  - @mushi-mushi/web@1.50.2

## 0.29.0

### Minor Changes

- 88e8778: `MushiRN.getInstance()` gives code outside React components, such as an auth listener or a navigation handler, the same SDK that `useMushi()` returns. It is `null` while no `MushiProvider` is mounted.
- 41a9abf: The rewards question remembers a no. "No thanks" used to be forgotten, so people were asked again on every visit. Nothing is recorded and no points are read before a yes. The question now speaks every language of the widget, sits by the launcher without covering your page's buttons, has 44 px buttons and closes with Escape. New: `setRewardsConsent('granted' | 'denied' | 'ask')` for a switch on your own settings page.

  A yes now names the text it answers. The question sends its own version, and now says what is recorded: pages, time, buttons and other steps, and that reports earn points unless the person says no. If your app asks by itself, pass yours: `setRewardsConsent('granted', { textVersion: 'terms-2026-12' })`; without it the yes does not count. When your app proves who the person is, the answer reaches the server and counts on every device.

  **What changes for your app**

  - `consentMode: 'auto'` no longer counts as a yes. Activity and points stay off until you pass one.
  - People who answered before, also with "No thanks", are asked once more, and see no points or tier until they say yes: an old yes does not say which text they saw, and an old no was not kept.
  - React Native has `setRewardsConsent` too, and `recordActivity()` records nothing before a yes. Before, it recorded for everybody.
  - Points for a report a person sends need no yes. After a no there are none. If your app proves who the person is (`verifyUserToken` or `identifyWithToken()`), a no counts everywhere. Without proof, a known person's no stays on their device: activity stops there, and each report they send from it carries the no and earns nothing.

- 88e8778: The setup wizard asks a new app once whether to count visits, says in one line what a yes sends, and writes the answer into your snippet as `trackSessions`. After a no, nothing is sent until you start a recording on the Journeys page. Apps that already use the SDK are not asked and not changed, and a second run keeps the `trackSessions` and `analytics` settings of the init block it refreshes. With `--yes` nothing is asked: visits are counted as before, and the wizard ends by saying so and how to turn it off.

  React Native has `trackSessions: 'on-demand'` like the web SDK: visits are sent only while the console has a recording window open, for its share of devices.

### Patch Changes

- 88e8778: The Ask tab says when a question is longer than 2,000 characters, before it is sent, and keeps the text in the box so you can shorten it.
- 59d6c70: The report form fits rotated phones, foldables and tablets: it opens in landscape on iPhone, takes its height from the room it has instead of the height at app start, stays above the keyboard, and is no longer stretched across a tablet. The floating button keeps its edge after a rotation and is announced to screen readers as a button. A draggable button opens the form again when tapped, and snaps to the edge when let go.
- 427a786: Reports arrive more reliably: one that does not get through is sent once more in another form, then kept and tried again for 24 hours.
- 41a9abf: The SDK follows the console's "Count visits" switch. When it is off, no visits, page views, product events or found pages leave the page; bug reports still do. The web SDK remembers the answer, so the next visit sends nothing from its first moment.
- Updated dependencies [88e8778]
- Updated dependencies [88e8778]
- Updated dependencies [88e8778]
- Updated dependencies [88e8778]
- Updated dependencies [59d6c70]
- Updated dependencies [9b16f0a]
- Updated dependencies [427a786]
- Updated dependencies [41a9abf]
- Updated dependencies [9b16f0a]
- Updated dependencies [6940369]
- Updated dependencies [427a786]
- Updated dependencies [41a9abf]
- Updated dependencies [41a9abf]
- Updated dependencies [59d6c70]
- Updated dependencies [59d6c70]
- Updated dependencies [8c411d2]
  - @mushi-mushi/core@1.50.0
  - @mushi-mushi/web@1.50.0

## 0.28.1

### Patch Changes

- c60cb19: A single update on a report reads "1 update on your report", not "1 updates on your reports". Spanish matches.
- Updated dependencies [90e7b6b]
- Updated dependencies [c60cb19]
- Updated dependencies [731e67c]
- Updated dependencies [c60cb19]
  - @mushi-mushi/web@1.49.1
  - @mushi-mushi/core@1.49.1

## 0.28.0

### Minor Changes

- a22e9a6: The reporter token on a device now opens only its own person's reports.

  - When a person signed in on this device before, a new page load keeps their reports closed until a sign-in names them again. Until then every call uses a token for this page only, "Your reports" says "Sign in to see your reports.", and a report's receipt says "Sent. Sign in to follow its progress."
  - Anyone else who signs in becomes a new reporter: the last person's stored token and marks are removed before their first report (a report waits for the check).
  - The mark of who signed in is one set per device: `s2:` plus SHA-256 of a per-device salt and the id, whichever way the app named the person (`identify()`/`setUser()` or `identifyWithToken()`). Old marks still match and are rewritten. A second id named the other way is linked to the person only within 30 seconds (monotonic clock) of the sign-in that confirmed the page, once per page load.
  - Storage that can't be read keeps the reports closed and removes nothing.
  - `identifyWithToken(null)` now closes the reports and clears the signed-in identity, but forgets nothing else: a failed token refresh keeps this page's log, and the same person's next token opens the reports again. On a device where nobody was ever marked, a visitor's reports stay open.
  - **`reset()` on sign-out is now required.** Call it whichever way you sign people in; the docs say so, and `npx mushi-mushi` warns when it finds no reset near your sign-out code.
  - When a token is replaced, the web SDK ends that token's push subscription.
  - Core: `claimReporterToken(projectId, kind, id, settled?)` takes a callback for the result of the check; new `reporterConfirmed`, `reporterSettled`, `unconfirmReporter` and `onReporterTokenDropped`.

- 6c37984: React Native keeps offline reports in plain storage on the device until `react-native-quick-crypto` is installed. Hermes has no WebCrypto, so `expo-secure-store` alone never encrypted the queue, although the docs said it did. With both `expo-secure-store` and `react-native-quick-crypto` installed, the queue is encrypted with AES-GCM and a key kept in the keychain/keystore. When they are installed and encryption still fails, the report is not kept, and the sheet says it was not sent instead of "Queued for retry". Set `storage.secureStorage: false` to keep plain storage on purpose.

### Patch Changes

- 6c37984: Every report gets one last scrub before it is sent or stored to send later, whichever SDK built it, and after your `beforeSend` / `beforeSendFeedback`. It covers the description, console and network lines, the timeline, breadcrumbs, the selected element's text and your `metadata`. Who the report is about (`user`, `userId`, `userEmail`, `userName`) is kept as you set it. Sign-in codes and tokens in an address quoted in text (`?code=…`, `?token=…`) are now scrubbed too, and an email, a JWT or a key in an address's path (`/users/jake@example.com`) is replaced. IDs in paths stay as they are, so routes still group. Capacitor's `report()` and React Native's offline queue use the same scrub. The page inventory's title, summary and request paths are scrubbed the same way.

  New in `@mushi-mushi/core`: `scrubReport()` and `scrubDiscovery()`.

- Updated dependencies [d1111e4]
- Updated dependencies [6c37984]
- Updated dependencies [6c37984]
- Updated dependencies [6c37984]
- Updated dependencies [a22e9a6]
  - @mushi-mushi/core@1.49.0
  - @mushi-mushi/web@1.49.0

## 0.27.0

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

### Patch Changes

- Updated dependencies [689485f]
- Updated dependencies [b3ee456]
- Updated dependencies [b3ee456]
- Updated dependencies [0611a07]
  - @mushi-mushi/web@1.48.0
  - @mushi-mushi/core@1.48.0

## 0.26.3

### Patch Changes

- 13856c5: The report widget no longer says "Fixed" before the reporter confirms the fix. A fix in the app reads "Fix in the app" and asks "A fix is now in the app — does it work for you?" (Japanese: 「修正がアプリに入りました。直っているか確かめてもらえますか？」). A fix marked done reads "Fix coming in the next update", a release reads "Fix in v1.4", and the fix event in a report's history says what happened: "A fix is now in the app — does it work for you?", "A fix for your report was merged 7 days ago. Tap to tell us if it works for you." or "The developer made a fix for your report. Does it work for you now?". Only a report the reporter confirmed reads "Confirmed fixed". All five languages are updated, as is the "A fix for your bug is ready" notice, in the web widget and the React Native update toast. A report closed after 30 days with no progress now tells its reporter why: "We couldn't get to it for now and closed it. Reply if it still happens."
- Updated dependencies [13856c5]
- Updated dependencies [e9a545a]
  - @mushi-mushi/core@1.47.0
  - @mushi-mushi/web@1.47.0

## 0.26.2

### Patch Changes

- fa57067: The hosted console now has its own address, `https://mushi.kensaur.us`. Links, sign-in pages and default console URLs point there. The CLI reads a saved `https://kensaur.us/mushi-mushi/admin` console URL as the new address, and the old address forwards to the same page.
- 366fe80: npm descriptions and READMEs now open with one sentence: "The bug button for apps built with AI." Each package then says what it is (ADR 0075). The MCP registry card matches the @mushi-mushi/mcp npm card, and the MCP docs index carries the new landing description.
- fa57067: The Ask tab now always says it is an AI assistant ("You're chatting with an AI, not a person. Answers can be wrong.", translated in every SDK language), shown once above the thread, above the thread on web and React Native. Operators can still set the tab label and greeting; they cannot replace or hide this notice. Each AI reply in the web widget carries `data-ai-generated="true"`, and `MushiAssistantReply` gains optional `ai_generated` and `model` fields that the server now returns.
- fa57067: The widget says when an AI is talking or wrote the text (EU AI Act Art. 50). The Ask assistant always shows "You're chatting with an AI, not a person." above the conversation, even when the host sets its own greeting, and its answers carry `data-ai-generated`. In "Your reports", a title the classifier wrote is marked, and one line under the list says the titles are written by AI. The lines come in English, Spanish, Japanese, Thai and Chinese; a custom locale without them falls back to English. `MushiReporterReport` gains the optional `title_ai_generated` field.
- Updated dependencies [fa57067]
- Updated dependencies [fa57067]
- Updated dependencies [366fe80]
- Updated dependencies [366fe80]
- Updated dependencies [e63c3b1]
- Updated dependencies [fa57067]
- Updated dependencies [fa57067]
- Updated dependencies [fa57067]
  - @mushi-mushi/web@1.41.0
  - @mushi-mushi/core@1.41.0

## 0.26.1

### Patch Changes

- 0c06725: Dependency updates. `@mushi-mushi/mcp` now accepts `@sentry/node` 10 or 11 as its optional peer. On 11 it sends the same data as before: no user info, cookies, headers, request bodies or tool inputs and outputs. `@mushi-mushi/ux` moves to `@anthropic-ai/sdk` 1.x, and `@mushi-mushi/cli` to `@napi-rs/keyring` 2. `@mushi-mushi/react-native` builds and type-checks against React Native 0.88; its floating button no longer casts its animated style. The Svelte and Vue starter templates now use Vite 8 and TypeScript 6.

## 0.26.0

### Minor Changes

- 333a425: - **The console's colour and corner reach React Native apps.** The SDK now reads your project's widget settings once at start and applies the colour (with readable text on it) and the bottom corner you chose in the console, without a new app build. What you set in code still wins (ADR 0068), and `runtimeConfig: false` turns this off. The console's trigger and minimum-length defaults are not applied, so an app that never asked for shake-to-report won't get it.

### Patch Changes

- Updated dependencies [48f44f6]
  - @mushi-mushi/web@1.39.1

## 0.25.0

### Minor Changes

- fd05f9a: **`setDiagnosticsProvider()`** attaches your app's own diagnostics (load timings, recent errors, connection) at the moment the reporter presses Send. The function gets 300 ms, its strings are scrubbed for personal data, and the result is size-capped. A slow or throwing provider never blocks or drops the report. Its keys merge into the report's metadata, and triage now reads `screenLoading` / `timings` lines as evidence.

  React Native also gets:
  - **App version.** `reports.app_version` now comes from the new `appVersion` option, then `expo-application` (version and build) or `react-native-device-info`. It never falls back to the OS version, which made Expo apps report Android's `36`.
  - **`loadMyReports()`.** It resolves `null` when the list could not be loaded, so the report sheet shows an error with Retry instead of "no reports". `listMyReports()` keeps returning `[]` on failure.

### Patch Changes

- Updated dependencies [fd05f9a]
  - @mushi-mushi/core@1.37.0
  - @mushi-mushi/web@1.37.0

## 0.24.7

### Patch Changes

- 1c49a9a: Reporter history and the offline queue work again on React Native. The SDK passed `@mushi:reporter_token` and `@mushi:queue_aes_key` to `expo-secure-store`, which accepts only letters, digits, `.`, `-` and `_`, so every call threw. As a result:

  - each launch made a new, unsaved reporter token, so **Your reports** emptied after a restart;
  - a report whose send failed could not be queued and was lost.

  The SecureStore keys are now `mushi.reporter_token` and `mushi.queue_aes_key`. A token SecureStore refuses is kept in AsyncStorage. A queue key SecureStore refuses stores the report unencrypted instead of dropping it.

## 0.24.6

### Patch Changes

- d597fb0: New npm description and README hero (ADR 0058): Mushi Mushi is one place to improve AI-built apps. It fixes bugs, smooths the journeys people take through the app and cleans up the code, from your editor. Bug fixing is now one of three pillars instead of the whole product. No API changes.
- Updated dependencies [d597fb0]
- Updated dependencies [d597fb0]
  - @mushi-mushi/core@1.34.0
  - @mushi-mushi/web@1.34.0

## 0.24.5

### Patch Changes

- 184d4ea: The README and the npm description now use the full product name, Mushi Mushi, everywhere instead of a shortened "Mushi". In `@mushi-mushi/mcp`, `search_mushi_docs` and `get_mushi_doc` also return the updated docs pages and the corrected auto-fix-loop blog post.
- Updated dependencies [184d4ea]
  - @mushi-mushi/core@1.33.6
  - @mushi-mushi/web@1.33.6

## 0.24.4

### Patch Changes

- 271abb8: The npm pages now open with what the package does, how to install it, a short example that matches the current API, and a link to its docs page. The examples that named options or functions the SDKs no longer have are corrected.
- Updated dependencies [271abb8]
- Updated dependencies [15ba9ce]
  - @mushi-mushi/core@1.33.3
  - @mushi-mushi/web@1.33.3

## 0.24.3

### Patch Changes

- f220653: Internal cleanup with no change to what these packages export or do. Helpers that only the package's own tests called were removed together with those tests (`withAbort`, `formatError` and `formatUpgradeHint` in the CLI, `shouldWrap` in the MCP server), and helpers exported only for tests now carry an `@internal` doc tag. In React Native, one module-internal constant is now exported on its declaration instead of from a trailing export list. None of these is reachable from a package entry point.
- Updated dependencies [f220653]
  - @mushi-mushi/core@1.33.1
  - @mushi-mushi/web@1.33.1

## 0.24.2

### Patch Changes

- 5ad0452: Internal cleanup with no change to what these packages export or do. Helpers and types that nothing imported, including the package's own tests, are now private to their module or removed. None of them was reachable from a package entry point.
- Updated dependencies [c37eff3]
- Updated dependencies [5ad0452]
- Updated dependencies [5ad0452]
  - @mushi-mushi/core@1.33.0
  - @mushi-mushi/web@1.33.0

## 0.24.1

### Patch Changes

- 8378a94: Docs only: the README no longer lists a `'none'` trigger or `show()` / `hide()` / `setTrigger()` on `useMushi()`, which the SDK does not have, and the provider header lists every `widget.trigger` value.
- Updated dependencies [8378a94]
- Updated dependencies [8378a94]
- Updated dependencies [a3224b7]
- Updated dependencies [11e2176]
  - @mushi-mushi/core@1.32.3
  - @mushi-mushi/web@1.32.3

## 0.24.0

### Minor Changes

- 5ad0800: `useMushi()` gains `getReporterUpdates()`, `onReporterUpdate(cb)` (refreshed when the app returns to the foreground, so a host feedback band or tab dot can show unread updates) and `getNotificationPrefs()` / `setNotificationPrefs({ email })` for email updates with double opt-in. `markReportRead(id)` is now one request to the v2 mark-read route, falling back to the per-notification routes on an older server.

  The report sheet reaches web parity:
  - **Free text first.** Type chips are optional. "Idea" files a feature request.
  - **Easier to send.** Send enables after a few words (`widget.minDescriptionLength`, default 8), or right away when a screenshot is attached.
  - **Timeline thread.** The thread shows the report's timeline: what happened and when, in the reporter's language, with the developer's replies.
  - **Reduce Motion.** The sheet opens and closes instantly when Reduce Motion is on.
  - **Receipt.** After sending, the form becomes a receipt with "Track it" and "Done".
  - **Email opt-in.** When the app offers email updates, the receipt asks for an address. It is never pre-ticked, and a confirmation email goes out first.
  - **Return toast.** A short "The developer replied" / "Your bug is fixed" toast appears when the app returns to the foreground: once per session, once a day, and only on devices that sent a report. Turn it off with `notifications: { toast: false }`.

  Bundle budget: the RN size limit moves from 22 kB to 23.5 kB brotli (measured 22.95 kB) for this parity work. It is one-time weight inside a Metro app bundle; the shared rules live in `@mushi-mushi/core/reporter-ui`.

### Patch Changes

- 5ad0800: Fix: optional native modules no longer crash Metro apps. Versions 0.21–0.23 loaded `@react-native-community/netinfo`, `react-native-view-shot` and `expo-sensors` through an esbuild `__require()` shim that Metro can not resolve. The app crashed even though the SDK caught errors, so dogfood apps needed a postinstall patch. The built files now hold literal `require("<module>")` calls inside `try/catch`, and the build fails if any shim call is left. You can also pass the modules in: `<MushiProvider netInfo={NetInfo} viewShot={ViewShot} expoSensors={ExpoSensors}>`, which skips loading entirely. Drop any `__require` → `require` patch when you upgrade.
- Updated dependencies [5ad0800]
- Updated dependencies [5ad0800]
- Updated dependencies [5ad0800]
- Updated dependencies [5ad0800]
- Updated dependencies [5ad0800]
  - @mushi-mushi/core@1.31.0
  - @mushi-mushi/web@1.31.0

## 0.23.0

### Minor Changes

- f48d15b: The report sheet now looks like part of the host app: a new `widget.theme` prop (bg, fg, muted, surface, border, accent, accentFg, success, error, fontFamily, radius) replaces the hard-coded neon header and the "MUSHI · BETA" strip, with neutral ink-accent defaults. Category chips wrap at their natural width instead of squeezing five into one row ("Confus-ing"). "Your reports" uses the shared status vocabulary from `@mushi-mushi/core/reporter-ui`, so RN and web show the same labels. Threads show a skeleton while loading and Retry when a load fails or does not answer in 12 s, replies keep their text and offer Retry on failure, and opening a thread marks its updates read. Chips, Submit, tabs and the drag handle carry accessibility roles and states, and the sheet is modal to VoiceOver. New instance methods: `loadMyThread(reportId)` (null on failure) and `markReportRead(reportId)`.

### Patch Changes

- Updated dependencies [f48d15b]
- Updated dependencies [f48d15b]
- Updated dependencies [f48d15b]
- Updated dependencies [f48d15b]
  - @mushi-mushi/core@1.30.0
  - @mushi-mushi/web@1.30.0

## 0.22.0

### Minor Changes

- f5e94ce: Add product analytics: `Mushi.track(event, properties)`, `setConsent()`, `getAnonymousId()` and the `analytics` config block (consent mode, per-person sampling, DNT/GPC, PII key filter). Events batch to the new `POST /v1/sdk/events` route and back the console's Users & Funnels page. `@mushi-mushi/react` gains `useMushiTrack()`; `@mushi-mushi/react-native` gains `useMushi().track()` / `setConsent()` (batched, AsyncStorage spill, flush on app background) and `@mushi-mushi/node` gains `client.track(event, { distinctId, properties })` (one `POST /v1/sdk/events` per call, `surface: 'server'`). The shared vocabulary lives in `@mushi-mushi/core` (`MUSHI_EVENTS`, `sanitizeEventProperties`).

  The web widget's `brandFooter` becomes the "Bug reports by Mushi" mark: a new-tab link to the Mushi site carrying `utm_source=widget&utm_medium=powered-by&ref=<hashed project id>` that emits `loop_impression` (once per page) and `loop_click` through the tracker. It is on by default only for Free Cloud projects via the runtime config; an explicit `widget.brandFooter: false` in `Mushi.init` always wins over the remote value.

### Patch Changes

- f5e94ce: npm metadata. Each entry package's description is now a short role followed by one shared pitch — "The bug mediator for AI-built apps: plain-English diagnosis + a ready fix, in your editor." — so the `mushi-mushi` card no longer stops mid-word at npm's 255-character cut. The author link points at the maintainer's GitHub account (the Bluesky handle it used to name was never registered), the Node floor is `>=20.19.0` everywhere to match `@mushi-mushi/core`, and the `sentry-alternative` keyword is gone (Mushi runs alongside Sentry). The `funding` field is gone too, because it pointed at a GitHub Sponsors page that is not enabled. `@mushi-mushi/react-native` no longer packs its 60 KB CHANGELOG.
- f5e94ce: Smaller install. The package no longer ships the repository's `CONTRIBUTING.md`, `CODE_OF_CONDUCT.md` and `SECURITY.md` — 32 KB in every tarball, more than the code in some packages. They are still in the GitHub repository the npm page links to.
- Updated dependencies [f5e94ce]
- Updated dependencies [f5e94ce]
- Updated dependencies [f5e94ce]
- Updated dependencies [f5e94ce]
- Updated dependencies [b1f5b88]
- Updated dependencies [f5e94ce]
- Updated dependencies [f5e94ce]
- Updated dependencies [f5e94ce]
- Updated dependencies [f5e94ce]
  - @mushi-mushi/core@1.29.0
  - @mushi-mushi/web@1.29.0

## 0.21.0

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
  - @mushi-mushi/web@1.26.0
  - @mushi-mushi/core@1.26.0

## 0.20.1

### Patch Changes

- 5feac27: # v0.20.1 — Post-release SDK reliability fixes

  - **React Native types resolve after publish**: removed the `web-i18n.d.ts` ambient shim that re-exported `MushiLocale` from a monorepo-relative source path (`../../web/src/i18n/types`) that does not exist in a published install. `@mushi-mushi/web` already ships proper `./i18n` types via its `exports` map, which `moduleResolution: "bundler"`/`nodenext` resolves directly.

- Updated dependencies [5feac27]
  - @mushi-mushi/web@1.21.1

## 0.20.0

### Minor Changes

- 90bc9d5: Add the `MushiBanner` lime neon banner launcher to the React Native SDK, mirroring the web widget's banner entry point:

  - New `MushiBanner` component with `MushiBannerProps` and the `MUSHI_BANNER_DEFAULT_HEIGHT` constant.
  - New `'banner'` value for `widget.trigger` so hosts can render the banner as the passive entry point.
  - Reporter-status surface (`reporter-status.ts`) for the My Reports affordance.

  All additions are Hermes-safe (no Node built-ins / browser globals).

### Patch Changes

- Updated dependencies [90bc9d5]
- Updated dependencies [90bc9d5]
  - @mushi-mushi/core@1.21.0
  - @mushi-mushi/web@1.21.0

## 0.19.2

### Patch Changes

- 7b44c97: SDK fixes from automated code review.

  - **Favicon trust boundary** (`@mushi-mushi/core`): `readPageFaviconHref` now returns only http(s) URLs, so a host page can't get a `data:` / `blob:` / `javascript:` favicon rendered into the widget's `<img src>`; anything else falls back to the default mark.
  - **Self-hosted credential message** (`@mushi-mushi/core`, `@mushi-mushi/react-native`): the one-time 401/403 "credentials rejected" warning only links to the hosted console when the client is actually using the Cloud endpoint; self-hosted deployments get a console-agnostic message instead of a wrong domain.
  - **Offline-queue data loss** (`@mushi-mushi/react-native`): `decryptQueueBlob` now decrypts any blob carrying the encrypted prefix regardless of the current `secureStorage` flag. Previously, toggling `secureStorage` from `true` to `false` returned the still-encrypted string, which failed `JSON.parse` and silently cleared the offline report queue.

- Updated dependencies [7b44c97]
  - @mushi-mushi/core@1.19.2

## 0.19.1

### Patch Changes

- 08108e6: Setup UX overhaul: zero-paste `mushi login` browser device-auth, credential error visibility, and docs fixes.

  - **CLI**: `mushi login` now implements RFC 8628 browser device-auth (zero copy-paste). Opens the console in the browser, user clicks Approve, CLI receives a session token automatically, then lists/creates a project and saves the API key. `--api-key` flag remains as the CI/non-interactive fallback.
  - **Core SDK**: 401/403 responses now emit a one-time `console.error` with a clear credential-failure message and the console URL, instead of silently entering the offline retry queue.
  - **React Native**: Same 401/403 credential-failure detection in `MushiProvider.submitReport` — skips enqueue and surfaces the error immediately.

- Updated dependencies [08108e6]
  - @mushi-mushi/core@1.19.1

## 0.19.0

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

- Updated dependencies [a8f183e]
- Updated dependencies [a8f183e]
  - @mushi-mushi/core@1.19.0

## 0.18.1

### Patch Changes

- 8516682: Dependency housekeeping — runtime major-version bumps.

  - **inventory-schema**: migrate to **Zod 4** (`zod@^4.4.3`), aligning with `@mushi-mushi/mcp` and `@mushi-mushi/agents`, which were already on v4. The public API is unchanged; the validation-issue path formatter now handles Zod 4's widened `PropertyKey[]` issue paths.
  - **cli**: bump `commander` to **v15** (ESM-only; the CLI is already pure ESM, so the change is transparent to consumers).
  - **mcp-ci**: bump `@actions/core` to **v3** (ESM-only, Node 24-ready; bundled via tsup).
  - **react-native**: build and test against **react-native 0.86**. `StyleSheet.absoluteFillObject` was dropped from RN 0.86's TypeScript types, so the backdrop style now inlines the equivalent absolute-fill literal — runtime behavior is identical and it compiles against all supported `react-native >= 0.72`.

## 0.18.0

### Minor Changes

- 679b158: Report payload + identity parity with the web SDK, and a web-parity bottom sheet.

  - **Reporter identity (fixes anonymous-token reporter):** `submitReport` now emits nested `metadata.user = { id, email, name, provider }` — the shape the server's `resolveEndUser()` reads — while keeping the flat `userId/userEmail/userName` keys for back-compat. Adds a `setUser()` alias next to `identify()`.
  - **Sentry-level payload:** every report now carries a per-launch `sessionId`, `sdkPackage`/`sdkVersion`/`appVersion`, a device `fingerprintHash`, and a 50-entry breadcrumb ring buffer that is also sent as a derived repro `timeline` (so the admin "Repro timeline" renders instead of nudging "Upgrade the SDK"). New `addBreadcrumb()` method; `setScreen()` auto-adds a navigation breadcrumb.
  - **Screenshots:** new `capture.screenshot` config flag (default on) gating the optional `react-native-view-shot` capture; documented masking guidance for sensitive screens.
  - **Design parity:** `MushiBottomSheet` restyled to mirror the web widget — neon-lime (`#0FFF50`) branded header and accent, dark-ink text on accent surfaces, and clearer "Your reports" / "Community" tabs.

### Patch Changes

- Dependency housekeeping — runtime major-version bumps.

  - **inventory-schema**: migrate to **Zod 4** (`zod@^4.4.3`), aligning with `@mushi-mushi/mcp` and `@mushi-mushi/agents`, which were already on v4. The public API is unchanged; the validation-issue path formatter now handles Zod 4's widened `PropertyKey[]` issue paths.
  - **cli**: bump `commander` to **v15** (now ESM-only; the CLI is already pure ESM, so the change is transparent to consumers).
  - **mcp-ci**: bump `@actions/core` to **v3** (ESM-only, Node 24-ready; bundled via tsup).
  - **react-native**: build and test against **react-native 0.86**. `StyleSheet.absoluteFillObject` was dropped from RN 0.86's TypeScript types, so the backdrop style now inlines the equivalent absolute-fill literal — runtime behavior is identical and it compiles against all supported `react-native >= 0.72`.

- Updated dependencies [679b158]
  - @mushi-mushi/core@1.17.0

## 0.16.0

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

## 0.15.2

### Patch Changes

- e422d40: Polish the MCP and Cursor integration path with a shared MCP tool catalog, subpath exports for catalog/server consumers, publish-readiness checks, Cursor plugin bundle validation, and marketplace documentation.

  Fix the web SDK export map so TypeScript consumers consistently resolve generated declarations through package exports, and refine the React Native bottom-sheet reporter experience.

## 0.15.1

### Patch Changes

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

- Updated dependencies [03fabb9]
  - @mushi-mushi/core@1.12.0

## 0.15.0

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

## 0.14.0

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

## 0.13.1

### Patch Changes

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

- Updated dependencies [a7d6ae8]
  - @mushi-mushi/core@1.6.0

## 0.13.0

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

## 0.12.0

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

## 0.11.0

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

## 0.8.2

### Patch Changes

- Updated dependencies [84118af]
  - @mushi-mushi/core@1.0.0

## 0.8.1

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

## 0.3.2

### Patch Changes

- Updated dependencies [48858bb]
  - @mushi-mushi/core@0.5.0

## 0.3.1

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

## 0.3.0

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

## 0.2.3

### Patch Changes

- 6e01dc7: Ship `CONTRIBUTING.md`, `CODE_OF_CONDUCT.md`, and `SECURITY.md` inside every published tarball, and enable npm provenance (sigstore-signed build attestation) for every publishable package. Both changes target package-health signals surfaced by Snyk (`security.snyk.io/package/npm/<name>`) and Socket (`socket.dev/npm/package/<name>`):
  - **Community files in-tarball.** Snyk and Socket only credit community signals when the files are shipped inside the npm tarball, not when they live at the monorepo root. A pre-commit guard (`scripts/sync-community-files.mjs --check`) and the `pnpm release` script now auto-sync from the canonical root copies to prevent drift.
  - **`publishConfig.provenance: true` everywhere.** The Release workflow already set `NPM_CONFIG_PROVENANCE=true` at the job level, but per-package `publishConfig` is the explicit signal Socket reads for its Supply Chain score. `@mushi-mushi/cli`, `create-mushi-mushi`, and `mushi-mushi` already had it; the remaining 20 publishable packages now match.
  - **`.github/FUNDING.yml`** points at GitHub Sponsors so the repo exposes a funding signal to scanners and the GitHub UI.

  No runtime behaviour changes. No breaking changes for consumers.

- Updated dependencies [6e01dc7]
  - @mushi-mushi/core@0.3.1

## 0.2.2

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
