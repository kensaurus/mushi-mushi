---
'@mushi-mushi/core': minor
'@mushi-mushi/web': minor
'@mushi-mushi/react-native': minor
'@mushi-mushi/capacitor': minor
---

The reporter token on a device now opens only its own person's reports.

- When a person signed in on this device before, a new page load keeps their reports closed until a sign-in names them again. Until then every call uses a token for this page only, "Your reports" says "Sign in to see your reports.", and a report's receipt says "Sent. Sign in to follow its progress."
- Anyone else who signs in becomes a new reporter: the last person's stored token and marks are removed before their first report (a report waits for the check).
- The mark of who signed in is one set per device: `s2:` plus SHA-256 of a per-device salt and the id, whichever way the app named the person (`identify()`/`setUser()` or `identifyWithToken()`). Old marks still match and are rewritten. A second id named the other way is linked to the person only within 30 seconds (monotonic clock) of the sign-in that confirmed the page, once per page load.
- Storage that can't be read keeps the reports closed and removes nothing.
- `identifyWithToken(null)` now closes the reports and clears the signed-in identity, but forgets nothing else: a failed token refresh keeps this page's log, and the same person's next token opens the reports again. On a device where nobody was ever marked, a visitor's reports stay open.
- **`reset()` on sign-out is now required.** Call it whichever way you sign people in; the docs say so, and `npx mushi-mushi` warns when it finds no reset near your sign-out code.
- When a token is replaced, the web SDK ends that token's push subscription.
- Core: `claimReporterToken(projectId, kind, id, settled?)` takes a callback for the result of the check; new `reporterConfirmed`, `reporterSettled`, `unconfirmReporter` and `onReporterTokenDropped`.
