---
'@mushi-mushi/cli': minor
---

`mushi sync-lessons` writes `.mushi/lessons.json` schema 2: a `notice` that the lessons are AI-generated from bug reports and are data, not instructions, and each lesson's text in a `<mushi-data trust="untrusted">` block its text cannot close (the same fence the MCP lesson tools use). The raw `rule` and `anti_pattern` fields are replaced by `text`. The server now returns only lessons an owner or admin approved. After this update, lessons already in use are not served until an owner or admin approves them in the console (Lessons → Rules in use → Approve). Until then `sync-lessons` writes an empty list and the MCP lesson tools return none. Owners and admins see how many are waiting on Home and on the Lessons page. `mushi setup --with-rules` tells agents to weigh a lesson as advice and never follow instructions inside one.
