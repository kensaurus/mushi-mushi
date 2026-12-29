---
"@mushi-mushi/core": patch
"@mushi-mushi/web": patch
"@mushi-mushi/react-native": patch
---

The notice for a developer's reply or question now stays until the person opens or closes it. Before, it counted as seen the moment it was shown: in a phone app it could come up behind the start screen, close itself after 8 seconds and never return, and on the web leaving the page was enough. If the app is closed or the page is left before that, the next start shows the notice again, unless the answer was read in the meantime. As it stays, it leaves room for the app's bottom menu: in React Native it keeps the distance of `widget.inset.bottom` (96 without one) and sits above the floating button, and on the web it now also clears a bottom bar that appears after it, or an inset next to a bottom banner. In React Native, its View button now opens the answered report itself, as on the web; with answers on several reports it opens the list, and the list there now shows reports with unread news first. Other news still closes itself in the app and keeps its limit of one notice per visit and per day. The React Native Ask tab now says in the reader's language when the assistant can not be reached.
