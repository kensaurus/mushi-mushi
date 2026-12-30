---
"@mushi-mushi/web": patch
"@mushi-mushi/react-native": patch
---

Someone you sign in with a signed token hears about their answers again after a sign-out, and on a new phone or browser. Before, no notice came until they opened "Your reports". The SDK now asks once whether they have reports. If they have none, it does not ask again for 24 hours. Nothing changes for guests and for people named only with `identify()`.
