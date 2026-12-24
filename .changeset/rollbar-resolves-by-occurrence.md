---
"@mushi-mushi/plugin-rollbar": patch
---

A fix resolves its Rollbar item. Rollbar answers a new item with the uuid of the occurrence and no item id, so the plugin now keeps the uuid and looks the item up when the fix is applied. The access token needs the scopes `read` and `write` for that; without them items are still created, stay open, and the log says so.
