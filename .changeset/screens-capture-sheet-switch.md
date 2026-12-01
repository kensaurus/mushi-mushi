---
'@mushi-mushi/web': patch
---

The widget now has a capture switch. When Mushi takes its own screenshot of a page for Screens, the report sheet stays hidden and never opens, and automatic prompts do not run. The switch is on when `window.__MUSHI_CAPTURE__` is `true`, when `sessionStorage['mushi:capture']` is `'1'`, or when the address carries `mushi_monitor`. Before, a website check could photograph the "Send feedback" sheet over the page, and the review blamed the app for it.
