---
"@mushi-mushi/web": patch
---

Typing in the report widget no longer sets off the host app's keyboard shortcuts. A keystroke inside the widget's shadow DOM used to reach the page as if it came from a plain `<div>`, so an app with single-key shortcuts (1-9 to switch sections, `?` for help) acted on it and the character was lost: typing "500" could move the page and leave "00" in the report. Key events (`keydown`, `keypress`, `keyup`) from inside the open panel now stop at the panel, after the widget has handled Escape, Ctrl/Cmd+Enter, Tab and the arrow keys. Keys typed in the page itself are unchanged.
