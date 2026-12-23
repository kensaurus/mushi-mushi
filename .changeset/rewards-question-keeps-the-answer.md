---
"@mushi-mushi/web": minor
"@mushi-mushi/core": minor
"@mushi-mushi/react-native": minor
"mushi-mushi": minor
---

The rewards question remembers a no. "No thanks" used to be forgotten, so people were asked again on every visit. Nothing is recorded and no points are read before a yes. The question now speaks every language of the widget, sits by the launcher without covering your page's buttons, has 44 px buttons and closes with Escape. New: `setRewardsConsent('granted' | 'denied' | 'ask')` for a switch on your own settings page.

A yes now names the text it answers. The question sends its own version, and now says what is recorded: pages, time, buttons and other steps, and that reports earn points unless the person says no. If your app asks by itself, pass yours: `setRewardsConsent('granted', { textVersion: 'terms-2026-12' })`; without it the yes does not count. When your app proves who the person is, the answer reaches the server and counts on every device.

**What changes for your app**

- `consentMode: 'auto'` no longer counts as a yes. Activity and points stay off until you pass one.
- People who answered before, also with "No thanks", are asked once more, and see no points or tier until they say yes: an old yes does not say which text they saw, and an old no was not kept.
- React Native has `setRewardsConsent` too, and `recordActivity()` records nothing before a yes. Before, it recorded for everybody.
- Points for a report a person sends need no yes. After a no there are none. If your app proves who the person is (`verifyUserToken` or `identifyWithToken()`), a no counts everywhere. Without proof, a known person's no stays on their device: activity stops there, and each report they send from it carries the no and earns nothing.
