---
'@mushi-mushi/core': patch
'@mushi-mushi/web': patch
'@mushi-mushi/react-native': patch
---

The notice "The developer replied to your report", the report form and "Your reports" now speak German, French and Korean. In the web widget each language is about 3 kB gzipped; `__MUSHI_LOCALE_DE__: false` (or `_FR__`, `_KO__`) in your bundler's `define` leaves one out.

On the web, the notice and the button now also stay clear of a dock that floats above the bottom edge. Without a button on the page, the notice no longer leaves 64 px free for one, and it keeps clear of the phone's own strip. If your app sets the place itself (`anchor`, `inset`, `--mushi-bottom` or `--mushi-top`), the 64 px stay as they were.
