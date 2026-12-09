---
'@mushi-mushi/core': patch
'@mushi-mushi/web': patch
---

The report widget no longer says "Fixed" before the reporter confirms the fix. A fix in the app reads "Fix in the app" and asks "A fix is now in the app — does it work for you?" (Japanese: 「修正がアプリに入りました。直っているか確かめてもらえますか？」). A fix marked done reads "Fix coming in the next update", a release reads "Fix in v1.4", and the fix event in a report's history reads "A fix is ready — does it work for you now?". Only a report the reporter confirmed reads "Confirmed fixed". All five languages are updated, as is the "A fix for your bug is ready" notice. A report closed after 30 days with no progress now tells its reporter why: "We couldn't get to it for now and closed it. Reply if it still happens."
