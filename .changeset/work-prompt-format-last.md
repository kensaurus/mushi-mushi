---
'@mushi-mushi/cli': patch
---

In the prompt `mushi work` gives a local fix agent, the output format (the evidence footer, the verdict line and the final-message line) is the last instruction again, with the shared writing rules right before it. A long fix packet is cut before the instructions, so it can no longer cut them off.
