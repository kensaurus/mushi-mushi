---
"@mushi-mushi/core": patch
"@mushi-mushi/web": patch
"@mushi-mushi/node": patch
---

A `Date` or a `URL` in a report's metadata arrives as its text instead of an empty object. Tags, the category and the picked element's id, classes, path, test id and route now go through the same privacy scrub as the rest of the report, and so do the text and metadata sent by `@mushi-mushi/web/headless` and `@mushi-mushi/node`. A full ISO time with its zone is never mistaken for a phone number.
