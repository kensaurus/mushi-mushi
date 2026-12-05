---
'@mushi-mushi/cli': patch
---

A worker lane whose Takes is "Captures only (no code)" no longer takes review follow-ups. Before, a captures-only lane in fix mode still finished other pull requests' review findings, which runs code. The worker now reads `capturesOnly` on each lane from the heartbeat and skips follow-ups there; a server that does not send it leaves the worker as before.
