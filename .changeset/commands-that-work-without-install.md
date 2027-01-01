---
'@mushi-mushi/cli': patch
'@mushi-mushi/mcp': patch
---

Every command the CLI tells you to type now starts with `npx mushi-mushi`, so it works without an install. Before, many messages said `mushi login` or `mushi doctor`, which only work after a global install.

Without a connection, the setup now says "Could not reach Mushi Mushi. Check your connection and run the same command again." Before, it showed "fetch failed", asked for a key and called it a possible bug. The help now links to the docs and to the console.
