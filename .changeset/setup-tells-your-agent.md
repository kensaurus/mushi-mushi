---
'@mushi-mushi/cli': minor
---

`mushi setup` and `mushi connect` now tell your coding agent when to use Mushi Mushi. They add a short note to `AGENTS.md` or `CLAUDE.md`: which tool to call first, how to record the fix, and what needs your yes. Before, the tools were connected but nothing said to use them.

Your own text in those files stays as it is. The note sits between two `mushi:start` / `mushi:end` lines: delete them and what is between to remove it, or run `mushi setup --no-agent-note` to leave it out.

`mushi setup --with-rules` no longer replaces your `.cursorrules` or `.claude/rules/mushi.md`. Our rules get their own block between the same two lines, and a second run changes only that block.
