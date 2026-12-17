---
'@mushi-mushi/cli': minor
'@mushi-mushi/mcp': minor
---

The key `mushi login` saves is now used only for the server it was saved for. With `MUSHI_API_ENDPOINT`, `--endpoint` or `mushi config endpoint` naming another server, the CLI and the MCP server say so and ask you to sign in there (`mushi login --endpoint <url>`) or set `MUSHI_API_KEY` for it. A key given together with the address works as before, and so do plain `http:` servers of your own. An address set only in the environment is no longer written into the saved config by commands that save something else.

Keys in the OS keychain are now stored per profile and server, and the profile switched to with `mushi profile use` gets its own. With one profile nothing changes. A keychain entry from an older version with no key in the config file beside it is not used: the CLI asks you to run `mushi login` once.
