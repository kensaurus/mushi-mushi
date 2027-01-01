---
'@mushi-mushi/cli': patch
---

The rules that `setup --with-rules` writes no longer tell your coding agent to call `list_lessons`, a tool that is off when it first connects. They point to the lessons file in your repo, and to `find_tools` when there is none.
