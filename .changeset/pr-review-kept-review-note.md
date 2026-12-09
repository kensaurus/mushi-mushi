---
'@mushi-mushi/cli': patch
---

`mushi fixes review <fixId>` now says when Mushi Mushi kept an earlier review instead of queuing a new one. Asking for a review of a commit that was already reviewed, with the same CI result, returns that review for free; before, the command always printed "Review queued".
