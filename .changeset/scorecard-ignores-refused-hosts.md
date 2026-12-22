---
'@mushi-mushi/ux': patch
'@mushi-mushi/cli': patch
---

A screen check no longer counts a request its own sandbox refused (a font or picture on another site) as an error of the page. Those counts changed from load to load and held pull requests that changed nothing there.
