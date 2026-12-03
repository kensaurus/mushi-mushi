---
'@mushi-mushi/cli': minor
---

`mushi work` and local workers run the coding agent, and every piece of repo code after it (install, git, commit and pre-push hooks, red-green tests, audit checks, conflict merges), in a bubblewrap sandbox on Linux and WSL2: no home folder, no credentials, writes only to the worktree, network only to an allowlist of hosts. A test run proves the sandbox before any lane takes work. The fix is pushed from a copy Mushi owns, after the repo's pre-push hook ran in the sandbox.

What to do: install bubblewrap (`sudo apt install bubblewrap`), and git 2.41 or later, then sign the agent in for the sandbox once with `mushi worker sandbox-login --agent cursor` (or `--agent claude` with a `claude setup-token` token). In WSL, set `[interop] enabled=false` in `/etc/wsl.conf`. Without a working sandbox, lanes take no work unless the worker config says `"sandbox": "off"`, and the console shows each machine's sandbox state. `CURSOR_API_KEY` now reaches Cursor runs only with `"cursorApiKey": true` or `--cursor-api-key`. More hosts: `sandboxAllowHosts`; variables for repo code: `sandboxPassEnv`. See "How local agents are isolated" in the docs.
