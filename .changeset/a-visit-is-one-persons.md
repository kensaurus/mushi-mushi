---
"@mushi-mushi/core": patch
"@mushi-mushi/web": patch
---

A visit now belongs to one signed-in person. When somebody else signs in in the same tab, in the page or after a full page load, a new visit starts with the page that is open. Signing in after an anonymous start, and signing in again as the same person, stays one visit.
