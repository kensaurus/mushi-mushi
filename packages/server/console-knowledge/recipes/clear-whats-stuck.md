---
title: Clear what's stuck
routes:
  - /pipeline
  - /fixes
kind: recipe
---

# Clear what's stuck

See why fixes are stuck, grouped by cause, and clear each cause with one button.

## Steps

1. Open **Fix progress** (`/pipeline`). Every **Stuck** number on Home and on All apps opens the same place: **What's stuck**, at the top.
2. Read each row: the cause in plain words, how many, how long the oldest has waited, and which apps.
3. Press the row's one button. It asks first and says exactly what happens and to how many.
   - **Expire them**: sets reports aside that Mushi stopped trying on. No reporter is told. **Undo** puts them back.
   - **Send to my worker**: puts reports whose last run stopped for a reason outside the code (a check in your repo, an agent out of usage) at the top of your worker's queue. **Undo** takes them out.
   - **It is fixed: close**: closes reports the agent found already fixed, and tells each reporter.
   - **Decide each one**: opens the list, where every row has its own choices.
4. The row then reads **Done · N** with **Undo** where one exists.

## Tips

- Reports Mushi gave up on (3 closed PRs, or a closed PR and no new fix) expire on their own after 30 days with no fix run. They stay listed as set aside, with Undo, for 30 days.
- On **Fixes** (`/fixes`), a bug the coding agent answered has its decision on the row: **It is fixed: close**, **Not a code bug** or **Send to my worker**.
- Many bugs the agent says are already fixed: on **Bugs**, open **More filters**, pick **Agent says already fixed**, select all, then **Close as fixed** with one note.
- On a bug's page, **Check this commit** tells you whether the commit the agent named is on the default branch, and opens the close with it as the evidence.
