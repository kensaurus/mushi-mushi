---
"@mushi-mushi/web": patch
"@mushi-mushi/core": patch
---

`beforeSend` now also sees the reports your code sends with `captureEvent()` and `captureException()`: it can change them or return `null` to drop them, as it already could for reports from the widget. A hook that changes the report in place and returns nothing no longer loses it. The rewards option `showNotifications` is marked deprecated, because the widget shows no such notification.
