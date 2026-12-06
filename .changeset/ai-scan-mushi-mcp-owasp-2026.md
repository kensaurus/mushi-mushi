---
"@mushi-mushi/cli": patch
---

`mushi security` (the AI and agents scan) now flags Mushi's own MCP server as a toxic flow on its own: it reads text strangers wrote, reaches private data and has write tools. The finding says what Mushi does about it, and `?read_only=1` on the hosted URL removes the write tools from the count. AI rules now cite the OWASP Top 10 for LLM Applications 2026 with the edition (`LLM03:2026` is Excessive Agency, which was `LLM06` in 2025).
