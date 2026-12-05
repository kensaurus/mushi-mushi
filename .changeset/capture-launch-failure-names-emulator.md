---
'@mushi-mushi/cli': patch
---

A phone capture whose emulator stopped answering while the app was being opened now says so, as a problem with the computer ("the emulator stopped answering while opening <app>"). Before, any adb error at that step read "<app> has no launcher screen" and was counted as a problem with the app. Only monkey's "No activities found" still means the app has no launcher screen.
