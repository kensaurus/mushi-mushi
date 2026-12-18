---
'@mushi-mushi/core': minor
'@mushi-mushi/web': minor
'@mushi-mushi/react-native': minor
'@mushi-mushi/capacitor': minor
---

The reporter token on a device now opens only its own person's reports. When a person signed in on this device before, a new run keeps their reports closed until a sign-in names them again: until then every call uses a token for this run only, "Your reports" says "Sign in to see your reports.", and a report's receipt says "Sent. Sign in to follow its progress." Another person signing in gets a new token, also when the check finishes after their first call.

- The mark of who signed in is `s2:` plus SHA-256 of a per-device salt and the id, one per way of naming a person (`identify()`/`setUser()` and `identifyWithToken()`). Old marks still match. A way of naming a person that has no mark yet never opens a device whose other mark is unmatched.
- Storage that can't be read counts as another person's mark.
- `identifyWithToken(null)` now closes the reports and clears the signed-in identity, but forgets nothing else: a failed token refresh keeps this run's log, and the same person's next token opens the reports again. A different person signing in after it still starts afresh; `reset()` still forgets everything.
- When a token is replaced, the web SDK ends that token's push subscription.
- Core: `claimReporterToken(projectId, kind, id, settled?)` takes a callback for the result of the check; new `reporterConfirmed`, `unconfirmReporter`, `noteReportSent` and `onReporterTokenDropped`.
