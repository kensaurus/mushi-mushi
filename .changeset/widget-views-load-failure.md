---
"@mushi-mushi/web": patch
---

When the widget's views chunk cannot load (offline, a blocking CSP, a removed chunk), the widget now shows one error with a Retry button instead of retrying and re-rendering without end. It imports the chunk again only when the reporter presses Retry.
