---
'@mushi-mushi/core': patch
'@mushi-mushi/web': patch
'@mushi-mushi/react-native': patch
---

The report widget no longer says "Fixed" before the reporter confirms the fix. A fix in the app reads "Fix in the app" and asks "A fix is now in the app — does it work for you?" (Japanese: 「修正がアプリに入りました。直っているか確かめてもらえますか？」). A fix marked done reads "Fix coming in the next update", a release reads "Fix in v1.4", and the fix event in a report's history says what happened: "A fix is now in the app — does it work for you?", "A fix for your report was merged 7 days ago. Tap to tell us if it works for you." or "The developer made a fix for your report. Does it work for you now?". Only a report the reporter confirmed reads "Confirmed fixed". All five languages are updated, as is the "A fix for your bug is ready" notice, in the web widget and the React Native update toast. A report closed after 30 days with no progress now tells its reporter why: "We couldn't get to it for now and closed it. Reply if it still happens."
