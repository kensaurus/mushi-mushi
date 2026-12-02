---
'@mushi-mushi/cli': patch
---

Before it pushes a fix, `mushi work` runs the tests the agent added or changed twice: with the fix, and with the source files put back as they were on the base branch. The commit and the pull request say what it saw: the test fails without the fix and passes with it, passes both ways (so it does not show the bug), fails with the fix, or there was no test to run. A test that does not prove the fix flags the pull request for a careful review. It runs vitest, jest, pytest and go test with the same scrubbed environment as the agent (no Mushi, GitHub or cloud keys), never stops the push, and always puts the files back.
