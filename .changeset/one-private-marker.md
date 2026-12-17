---
'@mushi-mushi/web': minor
'@mushi-mushi/core': patch
---

Mark a private area with `data-mushi-private`. The older `data-private`, `data-mushi-mask` and `data-mushi-redact` mean the same and keep working. A private area is now private on every path: it is blacked out of screenshots and tab shares, blocked in replays (its images and canvases included), and its text is left out of clicks, the selected element and the page inventory summary. Lite replay records no test id from inside one.

`privacy.redactSelectors`, `maskSelectors` and `blockSelectors` add to this and can no longer remove anything from it. Before, setting your own `redactSelectors` dropped the `data-mushi-redact` default.

The page inventory (`discoverInventory`) now passes its page title, summary and request paths through the pattern scrubber.
