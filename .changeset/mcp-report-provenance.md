---
"@mushi-mushi/mcp": patch
---

`get_report_detail` and `get_fix_context` now return how a report is known (`known_by`), how sure a machine finding is (`evidence_level`), whether it is a risk nobody may have felt yet (`risk_kind`) and what found it (`detector`).
