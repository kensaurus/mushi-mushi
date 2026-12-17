---
'@mushi-mushi/web': minor
'@mushi-mushi/core': minor
'@mushi-mushi/react-native': minor
'@mushi-mushi/capacitor': patch
---

Reports follow the person who sent them.

- `reset()` is new on the web and React Native SDKs. Call it on sign-out when you identify people with `identify()` or `setUser()`. `identifyWithToken(null)` does the same, and so does identifying a different person. The next person starts as a new reporter. A visitor who signs in for the first time keeps their earlier reports.
- A report saved offline is sent with its author's identity, or with none when that person is no longer signed in. Two apps on one origin keep their saved reports apart.
- React Native: a saved report that cannot be sent no longer drops the ones after it.
- Page addresses are sent without the values of sensitive parameters, also in a `#name=value` ending.
- The text of a clicked element follows your privacy selectors, as the element picker already did.
- The rewards badge shows the tier's name.

Upgrade notes:

- With `identify()` alone, reports sent before a sign-out no longer show in the widget after signing back in. Use `identifyWithToken()` if people should find them again.
- The rewards badge and the rewards question load on demand.
