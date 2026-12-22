---
'@mushi-mushi/mcp': minor
---

`use_mushi` understands what people type: "set up Mushi", "help me install Mushi", "check my installation" and "verify the fix" reach the right tools, in English, Japanese, Chinese, Thai and Spanish. They used to answer with project status. There is a new "verify" intent.

`get_fix_context` and `triage_issue` send the fix prompt once, as `fixPrompt`. `report.fix_packet` repeated it; `get_report_detail` still has that field.
