---
'@mushi-mushi/cli': patch
---

A phone capture whose emulator did not finish starting in 5 minutes now stops that emulator. Before, it kept running `offline`, so the next capture started a second copy of the same emulator and failed the same way. The emulator now has 10 minutes to start instead of 5: on a busy computer a cold start took just over 5.
