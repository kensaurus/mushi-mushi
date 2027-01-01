---
'@mushi-mushi/cli': patch
---

`mushi billing cap 0` now sets a cap of $0, as the pricing page says: you pay only the plan price, and diagnoses pause at the included amount. Before, it removed your cap and the plan's own cap came back. To do that, use the new `mushi billing cap default`.
