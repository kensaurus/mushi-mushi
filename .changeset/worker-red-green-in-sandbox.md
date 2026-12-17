---
'@mushi-mushi/cli': patch
---

The local worker's red-green check now swaps files only with git inside the sandbox, and puts the fix back exactly as it was staged, also for deleted files, binary files and file names outside ASCII. After an agent has run, the worker no longer writes to its worktree or starts git or `gh` there from outside the sandbox.
