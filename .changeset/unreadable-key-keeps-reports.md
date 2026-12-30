---
"@mushi-mushi/core": patch
"@mushi-mushi/web": patch
---

When the browser cannot open the key of the kept reports for a moment, those reports are no longer deleted; they go out later. The key is asked for again, so later reports of the same page can be kept too.
