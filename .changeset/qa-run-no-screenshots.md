---
"@mushi-mushi/mcp": patch
---

`get_qa_story_run` no longer says it returns screenshot URLs. It never did: it returns the run's result, and QA runs do not keep screenshots.
