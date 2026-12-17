---
'@mushi-mushi/cli': patch
---

Taking a fix branch's screens on a local worker now uses the same guarded git as the rest of the worker, with the repo's hooks off, and sends only the plain picture and facts files the capture made. Anything else in their place stops the run with a message.
