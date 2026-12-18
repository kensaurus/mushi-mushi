---
'@mushi-mushi/cli': patch
---

The wizard's sign-out check counts only real sign-out calls. Icon imports, type fields, text, other SDKs' sign-outs (RevenueCat, Google sign-in) and signing out other sessions no longer warn, and a call counts as covered when the function around it, or the app's own sign-out function it calls, reaches Mushi `reset()`. In a large app it now says it read the first 2,000 source files.
