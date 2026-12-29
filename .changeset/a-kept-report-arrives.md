---
"@mushi-mushi/react-native": patch
---

A report saved on the phone now arrives once, and its answer is announced.

- Saved reports also go out when the app comes back to the front, not only when it starts or the connection returns.
- A report saved while others are being sent is no longer lost, and nothing is sent twice.
- A saved report that the server will never accept no longer holds back the ones behind it. A wrong key or a used-up quota still keeps them, as both can be put right.
- A send that gets no answer ends after a minute instead of waiting for good.
- When the first report of a phone was saved and sent later, the notice for the developer's reply was never shown. It is now.
- When a picture makes a report too large, the report goes without it, as on the web, and the receipt says so. `submitReport` then returns `screenshotDropped: true`.
- "Sending too fast" no longer promises another try in about a minute.
