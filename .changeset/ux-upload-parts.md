---
'@mushi-mushi/ux': minor
---

`mushi-ux upload` sends a folder of up to 200 screens as one check, in parts of 60, the same way the console does: the first part names every screen (`totalPages`, its scoring budget held for all of them), later parts add to the same run, and the check closes from the pages the server holds. A folder of 60 or fewer goes in one request, as before.
