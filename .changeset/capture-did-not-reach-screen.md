---
'@mushi-mushi/ux': patch
'@mushi-mushi/cli': patch
---

A phone capture that lands on the home screen is no longer scored as the page it was asked to open. Its picture is kept and marked "Didn't reach this screen", with the app link the capture recorded (`mushi` link walks now record it). A capture that recorded no link names none.

It counts as a miss when its picture is within 2 bits of the home screen's and it read the same words. When one side read no words and the screen has no score yet, it is marked "Looks like the launch screen" instead: no model call is made, no link is named, and Screens offers "Score it anyway". A score already given stays unless the words confirm the miss. A picture close to home whose words differ keeps its score, and so does one that only matches some other screen.

Closing a check sent in parts sends the screens that did not reach their link in their own list (`notReached`) beside an empty `pages`.
