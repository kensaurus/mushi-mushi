---
"@mushi-mushi/core": patch
---

Events only Mushi's own console sends now live in a separate entry, `@mushi-mushi/core/console-events`, which the SDK entry never imports, so apps that install the SDK don't carry them. `starting_point_chosen` is the first to move. Nothing to do on upgrade: the SDK's `MUSHI_EVENTS` and `Mushi.track()` are unchanged for every event an app sends.
