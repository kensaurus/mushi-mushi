---
'@mushi-mushi/core': minor
'@mushi-mushi/web': minor
---

The web SDK now counts rage clicks in each session (three quick clicks on the same spot) and sends the total with the session's own requests, so the Judge page can show rage taps per 1,000 visits. Only the number is sent: never which button, what it said, the page address or where on the screen. A rage click never sends a request of its own. It counts whether or not the rage-click prompt is on, and it follows the same rules as sessions: nothing is sent when analytics is off, under Do Not Track or Global Privacy Control, for bots, before consent, or with `trackSessions: false`. To stop counting, set `analytics: { rageCounts: false }`. New in core: the `payloadExtra` option of `initSessionTracker` adds a host's fields to the session requests (the web SDK adds its rage total there).
