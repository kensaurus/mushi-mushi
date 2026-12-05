---
'@mushi-mushi/core': minor
'@mushi-mushi/web': minor
---

Idle tabs stop counting after 30 minutes. A visible tab nobody has used for 30 minutes stops sending its once-a-minute session heartbeat, so an open, forgotten tab no longer stretches session length or sends a request every minute for as long as it stays open. The next click, key, scroll, touch or pointer move resumes it: the same session when its last request was under 30 minutes ago, otherwise a new session (a new session id and `session_start`). Closing a tab that already went idle sends no `session_end`, so the idle stretch is not counted as time on the page. Hidden tabs still send nothing, as before.
