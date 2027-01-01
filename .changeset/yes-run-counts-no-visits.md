---
'@mushi-mushi/cli': minor
'mushi-mushi': minor
---

`npx mushi-mushi --yes` no longer counts visits in a new app. Nobody is asked in such a run, so it now writes `trackSessions: 'on-demand'` into the code: no visits are sent until you start a recording in the console. The last line of the run says so. An app that already has Mushi Mushi keeps the setting it has.
