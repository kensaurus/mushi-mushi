---
'@mushi-mushi/react-native': patch
---

`AsyncStorageQueue.enqueue()` takes a frozen report again: it was stored, and then the call rejected.
