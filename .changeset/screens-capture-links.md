---
'@mushi-mushi/cli': minor
'@mushi-mushi/ux': minor
---

A phone capture of an app with no web view (React Native, Flutter, Kotlin) now opens each screen by the app's own link instead of taking only the launch screen. The worker reads the link scheme the installed app answers, opens Mushi's planned routes and an Expo Router app's own routes (`am start -a VIEW -d <scheme>://<path>`), and marks a screen that opened as another one (a sign-in or onboarding gate) as not checked. `mushi-ux upload` keeps a screen with a `not-checked.txt` next to its picture, never scores it, and closes it with the reason. A repo's own Maestro flow still runs first when it has one.
