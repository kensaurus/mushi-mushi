---
'@mushi-mushi/ux': minor
---

New `mushi-ux capture --request-stdin --out <dir>`: the Screens capture a local worker runs for a web app, signed in with the app's test account when it has one. It signs in through the app's password form (no model), then takes each page in a second, read-only browser, into a folder `mushi-ux upload --platform web --source playwright` sends. The account comes on stdin only and never reaches a log, an error or the page facts. Exit code 2 means the sign-in did not work, with the reason.
