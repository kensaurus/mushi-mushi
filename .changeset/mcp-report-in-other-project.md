---
'@mushi-mushi/mcp': patch
---

`get_report_detail` and `get_fix_context` read a report that is in another of your projects. When the project a call resolved to (a guess, or the folder's git remote) is not the report's, the api now says which of your projects holds it, and the server asks once more there. An entry bound by `MUSHI_PROJECT_ID` keeps its binding and shows that message instead of "Report not found".
