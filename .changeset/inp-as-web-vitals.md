---
"@mushi-mushi/web": patch
---

The slowest answer to a tap (INP) is now counted as Web Vitals counts it: one of the slowest is left out for every 50 taps, and a wait during which the page was hidden, for example a phone that slept, no longer counts. The figure of long visits gets lower; visits of under 50 taps keep theirs. Chrome before 144 does not count taps: there it stays the slowest one.
