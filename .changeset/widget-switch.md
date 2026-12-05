---
'@mushi-mushi/core': minor
'@mushi-mushi/web': minor
---

Widget switch (ADR 0122). The app's owner or admin can turn the widget off on the app's sites from the console (Health > Safety stops > Widget on your sites), for every SDK version or only listed versions. The Mushi operator can do the same for every app during an incident. The runtime config (`GET /v1/sdk/config`) then carries `paused`, and this SDK unmounts the widget, stops capture and polling, and stays off on that device until a later config lifts the pause (at most 24 hours without a fresh config confirming it). It fails open: a config that cannot be read never turns the widget off. Nothing changes unless someone turns the switch on. `runtimeConfig: false` opts a site out, as it does for every console setting.
