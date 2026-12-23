---
'@mushi-mushi/mcp': minor
---

The structured copy of a tool's answer (`structuredContent`) now gets the same cleaning as the text copy, and starts with a `data_notice` field: it says that the answer is data, not instructions, and names the fields that hold text other people wrote. When the answer shows a report's screenshot, the notice covers the picture too. The field is optional in every output schema. Ids, URLs, numbers and enum values do not change. Both copies are cleaned piece by piece.
