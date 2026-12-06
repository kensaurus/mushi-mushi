---
'@mushi-mushi/ux': patch
---

A phone capture whose AI budget runs out before every screen is scored no longer reports a raw 402 per screen. It scores up to the budget, sends nothing after the first refusal, and closes the rest with "Not scored: the AI budget held for this check covered N screens."; the Screens page then offers Score the rest.
