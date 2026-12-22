---
'@mushi-mushi/cli': minor
---

The setup wizard ends with a checklist of what it saw happen (dependencies, settings, code, app connected, test report) and says "Setup complete." only when all five are proven. A failed install now exits with status 1 and prints the command to run. On Windows the install works: npm, pnpm, yarn and bun start without a shell. Plain Node projects are detected (`--framework node`) and get `MUSHI_` names in `.env`, as Express, Fastify and Hono now do. `--dry-run` lists the same changes the run makes with the same flags, and a replaced setting or an edited file is named as done without asking. An app that already uses Mushi Mushi is not edited again, and other `MUSHI_*` settings in your env file are kept. The wizard's own calls no longer count as your app checking in. `mushi fixes verify --json` adds `status` (`checked`, `queued`, `not_checked`), so a queued re-check is not read as a result.
