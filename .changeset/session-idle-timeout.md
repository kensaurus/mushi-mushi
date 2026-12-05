---
'@mushi-mushi/core': minor
'@mushi-mushi/web': minor
---

New option `analytics.idleTimeoutMs`, off by default: idle tabs can stop counting. Set it (for example `1_800_000`, 30 minutes, the usual analytics session timeout) and a visible tab nobody has used for that long stops sending its once-a-minute session heartbeat, so an open, forgotten tab no longer stretches session length or sends a request every minute for as long as it stays open. The next click, key, scroll, touch or pointer move resumes it: the same session when its last request was within the timeout, otherwise a new session (a new session id and `session_start`). The same rule decides a tab that comes back from hidden or from the back/forward cache. Closing a tab that already went idle sends no `session_end`, so the idle stretch is not counted as time on the page. Values below 60,000 ms are raised to 60,000. Unset or `0` keeps the earlier behaviour exactly: a visible tab sends heartbeats for as long as it is open, and a tab back from hidden carries on its session.
