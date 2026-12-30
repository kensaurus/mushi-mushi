---
'@mushi-mushi/core': patch
'@mushi-mushi/web': patch
---

A key that may not send reports no longer makes the browser upload every kept report, with its picture, every ten minutes. One is tried, and then all of them wait longer each time, as with a revoked key.
