---
'@mushi-mushi/mcp': patch
---

`list_lessons` asks for approved lessons only: a lesson reaches an agent after an owner or admin approves it, whatever credential the MCP server holds. After this update, lessons already in use are not served until an owner or admin approves them in the console (Lessons → Rules in use → Approve). Until then `sync-lessons` writes an empty list and the MCP lesson tools return none. Owners and admins see how many are waiting on Home and on the Lessons page.
