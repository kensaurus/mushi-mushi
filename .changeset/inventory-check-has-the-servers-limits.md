---
'@mushi-mushi/inventory-schema': patch
---

`parseInventory` refuses an inventory over 100,000 characters, 50 levels or 1,000 names in one group, as Mushi's server does. A YAML error names its line and column, without the excerpt of the text.
