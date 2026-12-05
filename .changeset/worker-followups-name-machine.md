---
'@mushi-mushi/cli': patch
---

The local worker now names its machine and lane when it lists and claims review follow-ups (`hostId` and `laneId`). The server then checks the sandbox of that machine only, so one machine without the sandbox no longer stops review follow-ups on the other machines that share its key. A server that does not read them works as before.
