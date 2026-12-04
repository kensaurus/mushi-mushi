---
'@mushi-mushi/cli': patch
---

The local worker's sandbox now keeps each run's home out of the folder every run can see, so no run can read another run's home or sign-in copy. It also cleans up after itself: an agent run's home is removed when the run ends, a worktree's home after two idle hours, the oldest idle homes first when the run folders pass 10 GB, and the folders of stopped workers when a worker starts. The heartbeat reports the run folders' size, and the console shows it on the worker's card.
