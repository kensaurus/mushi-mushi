---
"@mushi-mushi/cli": patch
---

The worker's Cursor API-key check says what to do when Cursor refuses the key: a 401 key is wrong, expired or deleted; a 403 key (a fine-grained key with only "Cursor CLI and SDK") needs the "Agents" permission too, so the worker can read which account it spends.
