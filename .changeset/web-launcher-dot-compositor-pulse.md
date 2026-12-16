---
"@mushi-mushi/web": patch
---

The launcher's attention dot no longer keeps the host page busy. Its pulse animated `box-shadow`, which the browser restyles and repaints on every frame for as long as the launcher is on screen (measured on a host page: about 235 style recalculations and 320 ms of main-thread time per second, against 3 and 7 with the launcher hidden). The ring is now its own pseudo-element that animates only `transform` and `opacity`, so it runs on the compositor, and it beats five times after the launcher mounts instead of forever. The dot stays visible afterwards; `pulseTrigger()` still calls attention on demand. If you overrode `.mushi-trigger::after` to quiet the old pulse, you can remove that override.
