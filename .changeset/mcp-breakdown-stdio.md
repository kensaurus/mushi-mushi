---
"@mushi-mushi/mcp": patch
---

`get_recent_reports`, `get_report_detail` and `get_fix_context` now return each report's `breakdown` object, as the hosted Mushi Mushi MCP does: what a person reads for the stored code (checked, a first read that may name only its family, or a check's prediction), with `eb_primary` and `eb_secondary` unchanged.
