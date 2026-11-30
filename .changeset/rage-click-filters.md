---
'@mushi-mushi/web': patch
---

Rage-click detection no longer fires on clicks a person repeats on purpose: selecting text (a drag, or a double or triple click), tapping while a list scrolls, stepping a number (`input[type=number]`, `role=spinbutton`, the +/− buttons beside them, increment and decrement controls), and playing or pausing audio and video. Three quick clicks on a button that does nothing still open the reporter.
