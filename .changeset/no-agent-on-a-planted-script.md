---
'@mushi-mushi/cli': minor
---

`mushi security scan` finds a script that a repo's settings make Claude Code, Gemini CLI, Cursor or VS Code start by themselves, the way the AI Hulud malware spreads. A planted one is a high finding; other scripts that start by themselves are listed for you to read. The scan now also reads `.gemini/settings.json`, `.cursor/hooks.json`, `.github/hooks/*.json` and `.vscode/tasks.json`.

`mushi work` and local workers check their checkout for a planted script before they install or start anything, and start no agent when they find one. Claude Code runs load no settings, hooks or `apiKeyHelper` from the repo; they still read `CLAUDE.md` and `AGENTS.md`. If a Claude Code hook in your repo did something a fix needs, move it to a git hook or a script your `CLAUDE.md` names.
