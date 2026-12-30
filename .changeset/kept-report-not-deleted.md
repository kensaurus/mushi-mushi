---
"@mushi-mushi/core": patch
---

A report kept on the device is no longer deleted when the server answers 403, for example because the key may not send reports. It is tried again every 10 minutes for up to a day, so it still arrives once the key is put right. A kept report that is too large with its screenshot is now sent without it, instead of being deleted with its words.
