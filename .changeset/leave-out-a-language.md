---
'@mushi-mushi/web': minor
---

Leave out widget languages your app does not use. Set `__MUSHI_LOCALE_TH__: false` (or `_JA__`, `_ES__`, `_ZH__`) in your bundler's `define`, and that language stays out of your files. Without it, nothing changes: all five are included.
