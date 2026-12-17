---
'@mushi-mushi/core': minor
'@mushi-mushi/web': minor
---

The offline queue keeps a report only when it can encrypt it. Before, a browser that could not encrypt (no Web Crypto or no IndexedDB) stored the report in plain text. Now nothing is stored, and the widget says the report was not sent and keeps the person's text, so they can send it again. Apps that set `offline.encryptAtRest: false` keep plain storage, as before.

`enqueue()` now tells you whether the report was stored (`Promise<boolean>`). `captureEvent()` emits `report:failed` with the code `NOT_SAVED` when a report could not be kept.
