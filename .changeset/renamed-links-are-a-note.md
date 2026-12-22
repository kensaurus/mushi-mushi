---
'@mushi-mushi/ux': patch
'@mushi-mushi/cli': patch
---

A fix's screen capture keeps a keyed fingerprint of the address behind each link, so Mushi check can tell a renamed link from one that is gone. The address itself is not kept, and the key is made for one capture and then forgotten.
