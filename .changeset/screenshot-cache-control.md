---
'@mushi-mushi/ux': patch
---

Screenshots uploaded by `mushi ux` (upload, scorecard, `--sync` and Fresh Eyes) now carry `Cache-Control: max-age=31536000`. Storage keeps the header it is sent, and without it every picture was stored as `no-cache`, so the console's Screens page downloaded each screenshot again on every visit.
