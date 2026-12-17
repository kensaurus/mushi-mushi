---
'@mushi-mushi/cli': minor
---

Every run of the local worker and of `mushi work` now has git storage of its own, thrown away with the run. The worker makes its own clone of each repo once, says so in one line, and no longer uses the git folder of the clone you configured for its runs. Several runs on one repo at the same time no longer affect each other, and one that was stopped half-way leaves nothing the next one reads. Every git command the worker starts has a time limit.
