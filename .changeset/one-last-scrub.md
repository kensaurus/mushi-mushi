---
'@mushi-mushi/core': minor
'@mushi-mushi/web': patch
'@mushi-mushi/capacitor': patch
'@mushi-mushi/react-native': patch
---

Every report gets one last scrub before it is sent or stored to send later, whichever SDK built it, and after your `beforeSend` / `beforeSendFeedback`. It covers the description, console and network lines, the timeline, breadcrumbs, the selected element's text and your `metadata`. Who the report is about (`user`, `userId`, `userEmail`, `userName`) is kept as you set it. Sign-in codes and tokens in an address quoted in text (`?code=…`, `?token=…`) are now scrubbed too, and an email, a JWT or a key in an address's path (`/users/jake@example.com`) is replaced. IDs in paths stay as they are, so routes still group. Capacitor's `report()` and React Native's offline queue use the same scrub. The page inventory's title, summary and request paths are scrubbed the same way.

New in `@mushi-mushi/core`: `scrubReport()` and `scrubDiscovery()`.
