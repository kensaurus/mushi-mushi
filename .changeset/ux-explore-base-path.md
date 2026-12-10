---
'@mushi-mushi/ux': patch
---

Screens' explorer works under a base path: when your app is served under a folder (`/glot-it`), the routes it reads from your code are matched without the folder and visited under it, so it picks the right app and opens the right addresses.
