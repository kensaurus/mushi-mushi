---
"@mushi-mushi/core": patch
"@mushi-mushi/web": patch
"@mushi-mushi/react-native": patch
---

The notice for a developer's reply or question now stays until the person opens or closes it. Before, it counted as seen the moment it was shown: in a phone app it could come up behind the start screen, close itself after 8 seconds and never return, and on the web leaving the page was enough. If the app is closed or the page is left before that, the next start shows the notice again, unless the answer was read in the meantime. Other news still closes itself in the app and keeps its limit of one notice per visit and per day. The React Native Ask tab now says in the reader's language when the assistant can not be reached.
