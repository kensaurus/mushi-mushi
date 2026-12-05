---
'@mushi-mushi/ux': minor
---

A first-time user test counts the goal as reached only with proof: the goal check's address or API answer, or its words or selector showing in the page's main content when they were not already on the start page. A match that proves nothing about the visit (the words were only in a menu or footer, or already on the start page) ends the visit as "not verified" (stall reason `unverified`), never reached. The proof is written into the trace, on the step that reached the goal. Self-hosted servers must be updated before this version syncs runs (they accept `unverified` from this release on).
