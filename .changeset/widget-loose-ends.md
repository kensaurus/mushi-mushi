---
"@mushi-mushi/web": patch
"@mushi-mushi/core": patch
---

When part of the widget cannot load (offline, or a page that blocks it), it now says so and offers Retry, instead of trying again without end. `Mushi.destroy()` takes away every page listener it added, never mounts the button late, and no longer makes the next start think the page crashed. The brand banner is easier to read: black words on the red bar instead of white.
