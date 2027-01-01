---
'@mushi-mushi/core': patch
'@mushi-mushi/web': patch
---

The web widget can speak German, French and Korean: the notice "The developer replied to your report", the report form and "Your reports". Each language is a file of its own, so an app that does not import one carries none of it. Add `import '@mushi-mushi/web/locales/de'` (or `fr`, `ko`) before or after `Mushi.init()`.

The notice and the button now also stay clear of a dock that floats above the bottom edge. Without a button on the page, the notice no longer leaves 64 px free for one, and it keeps clear of the phone's own strip. If your app sets the place itself (`anchor`, `inset`, `--mushi-bottom` or `--mushi-top`), the 64 px stay as they were.
