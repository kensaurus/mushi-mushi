---
"@mushi-mushi/core": patch
"@mushi-mushi/web": patch
---

An app that sends its own form with `captureEvent` can now pass what the person picked (`userCategory`) and a picture (`screenshotDataUrl`). A picture that is too large stays behind and the words still go, as in our own form. A report with a `userCategory` counts as written by a person, so the browser looks for a reply and shows the notice. Automatic reports work as before.

A report that had to wait in the browser and went out later now does the same, from our own form too. Before, a browser whose first report was sent that way never looked for the reply.
