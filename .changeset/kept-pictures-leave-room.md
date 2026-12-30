---
"@mushi-mushi/web": patch
"@mushi-mushi/react-native": patch
---

Reports saved on the phone no longer take up so much of the app's storage that they, or the app's own data, can be lost. When the saved reports grow too large together, the oldest pictures are left out; the words always stay. If the phone's storage can not be read for a moment, a new report is not written over the saved ones: the form says it was not sent and keeps the text.

"Sending too fast" now says, in every language, that the report is saved and is sent again by itself. It no longer promises that for about a minute later.
