---
"@mushi-mushi/core": patch
"@mushi-mushi/web": patch
"@mushi-mushi/react-native": patch
---

People who are signed in now get the notice for a developer's answer when they open the app or the page. Before, the SDK asked once at the start, when the app had not yet said who is there, and not again until they left and came back. It now asks when their reports open. An open notice goes away on a sign-out or when another person signs in, and an answer that was asked for the last person is never shown to the next one.

`onReporterUpdate` follows the same rules, so an app can draw a lasting mark from it: it also fires when somebody signs in and after an answer was read, and with 0 at once on a sign-out or a change of person. The notice and the listeners share one request, and nothing is asked for a person who has not signed in again. On the web, `markReportRead` now returns `null` when the server can not say the new total, instead of 0.

In React Native, the "waiting on this phone" receipt turns into the normal one when the report goes out while it is still open.
