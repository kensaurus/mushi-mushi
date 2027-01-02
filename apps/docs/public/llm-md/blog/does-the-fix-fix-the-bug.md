# How to check that an AI's fix really fixes the bug

Source: https://kensaur.us/mushi-mushi/docs/blog/does-the-fix-fix-the-bug

---
title: How to check that an AI's fix really fixes the bug
description: A green test can be green for the wrong reason. Take the fix out, run the new test again, and see if it fails. The commands, and a real bug.
date: 2027-01-02
---

# How to check that an AI's fix really fixes the bug

*Jan 2, 2027 · Kenji Sakuramoto*

A green test run says that nothing you test is broken. It doesn't say that the bug is gone. An AI agent usually writes the fix and the test together, so the test can be green for the wrong reason: it may never have looked at the bug.

There is one question that settles it. Does the new test fail when the fix is taken out?

## Do it by hand

You need git and your own test command. Work on the branch of the fix, before it's merged, and commit first.

```bash
base=$(git merge-base main HEAD)         # "master" if that's your main branch
git diff --name-only "$base" HEAD        # the files the fix touched

npx vitest run src/header.test.ts        # has to pass

git checkout "$base" -- src/header.ts    # every code file it changed, not the test
git diff --cached --stat                 # has to list them. Empty? Stop here
npx vitest run src/header.test.ts        # has to FAIL

git checkout HEAD -- src/header.ts       # the fix is back
```

Three results are possible:

- **Pass, then fail with the bug in the message.** The test watches this bug. Keep it.
- **Pass, then pass.** The test doesn't notice whether the fix is there. Ask for another one.
- **Pass, then an error that has nothing to do with the bug.** An import is missing, for example. Put back less code and try again.

Only the code goes back, because the test has to stay. An empty list after the checkout means that the name is wrong or that the fix is already in main. If the fix added a new code file, don't name it in the first checkout, because the old commit doesn't have it. Delete it for the second run, and name it in the last command.

## A real one

In October a coding agent repaired our own console. The header said "All apps" while the page showed one. The build and the tests passed, and our AI reviewer still said "hold". Among other things, the report named two pages, and the new test opened only one of them.

On 2 January we ran that test again on the same commit.

With the fix: 9 of 9. Without it: one failure, `expected 'All apps' to contain 'yen-yen'`. Then we added the missing test for the second page. It passed with the fix and failed without. The code had been right all along, and now there was a reason to believe it.

The fix is public: [53 lines](https://github.com/kensaurus/mushi-mushi/commit/2022d1915176bb3709bef444d368d7fc29ca7045).

## Let Mushi Mushi do it

Mushi Mushi can run both steps on the pull requests that your agents open. [Verified merge](/admin/verified-merge) explains how to set it up, and what it refuses.

Few of our own fixes have this proof so far, and the switch that merges a fix on the strength of it is off in all our own apps.

## After the merge

A proven fix can still sit in a branch that nobody released. That's why a bug in Mushi Mushi is **Live** when people have the fix, and **Confirmed** when something shows that it works for them. [From live to confirmed](/quickstart/live-to-confirmed) has the details.

The whole story of this bug, with the three holds, how they were overruled and what other tools do better, is on [kensaur.us](https://kensaur.us/notes/one-bug/en/?utm_source=docs-blog&utm_medium=post&utm_campaign=one-bug-2027-01).
