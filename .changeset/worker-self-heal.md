---
'@mushi-mushi/cli': patch
---

The local worker heals a corrupt clone: a fetch that fails on the clone's own objects ("unresolved deltas", "invalid index-pack output", an empty object file) runs once more with `git fetch --refetch` instead of failing every pass. Cursor's "Authentication required … set CURSOR_API_KEY" now counts as the machine's failure, so a sign-in fault no longer holds a report in the 7-day cooldown.
