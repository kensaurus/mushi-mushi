---
'@mushi-mushi/react-native': patch
---

A report sent while the app's API key is rejected is now kept on the phone, as on the web. It arrives once the key works again. Before, the form said it was not sent, and nothing kept it. Now the person reads that it is saved and will be sent when the key is fixed. `submitReport()` answers `queued: true` with `failureKind: 'credentials'`.
