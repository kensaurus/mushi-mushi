---
"@mushi-mushi/web": patch
"@mushi-mushi/react-native": patch
---

When a report is kept on the device and its screenshot was too large, the receipt now says that the screenshot is not part of it. Before, only a report that was sent at once said so. In React Native, `submitReport()` returns `screenshotDropped: true` for such a kept report as well.
