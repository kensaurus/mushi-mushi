---
"@mushi-mushi/core": patch
"@mushi-mushi/web": patch
"@mushi-mushi/node": patch
---

Reports keep dates and times as written: a timestamp in a report is no longer mistaken for a card or phone number. Tags, the category and the picked element's id, classes and path now go through the same privacy scrub as the rest of the report, and so do the text and metadata sent by `@mushi-mushi/web/headless` and `@mushi-mushi/node`.
