---
'@mushi-mushi/ux': patch
'@mushi-mushi/cli': patch
---

A fix's screen check scores a page once when it shows the same before and after the change. The "after" waits for its "before" and reuses that score. Pages that differ are scored side by side as before.
