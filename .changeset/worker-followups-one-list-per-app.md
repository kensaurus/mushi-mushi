---
'@mushi-mushi/cli': patch
---

`mushi work --daemon` reads an app's review follow-ups once per idle wait for all of its lanes on the machine, not once per lane. When one lane finds nothing to follow up, the app's other lanes wait the same 15 minutes before they look again. A list with work in it is not shared: the lane that got it starts the round as before.
