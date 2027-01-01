---
'@mushi-mushi/core': patch
'@mushi-mushi/web': patch
---

A bug report is no longer lost when Mushi Mushi has a bad hour. If the server is down, too busy or can't be reached, the report stays in the browser for up to 24 hours and is tried again until it arrives. Before, it was deleted after 8 failed tries, about 6 minutes on an open page. The tries now get further apart, up to half an hour, so an open page does not fill its console. A report the server will never accept is still dropped at once. If a report is dropped after 24 hours, the console says so.

Your site gets this only after you update. Pages with an older version still give up after about 6 minutes of failed tries.
