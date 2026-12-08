---
'@mushi-mushi/core': patch
---

My reports no longer says "Fixed" for a fix nobody has seen live. A report whose fix was merged 7 or more days ago, with no production deploy seen since, now reads "Fix merged · not seen live yet" and asks "Does it work for you now? Tell us either way." The reporter can still confirm it. Before, it fell back to "Fixed", which said more than Mushi Mushi knew. The new status key is `fixed_unconfirmed`, available in all five locales.
