---
'@mushi-mushi/cli': patch
---

`mushi work` gives the fix agent what the reporter wrote in full. Fix packets from an older server held only the clipped summary; the worker now adds the report's description to them, once.
