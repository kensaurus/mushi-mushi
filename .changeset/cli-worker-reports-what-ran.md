---
'@mushi-mushi/cli': patch
---

`mushi work --daemon` sends the coding agent and model that actually ran with each fix, conflict and audit outcome (`ranAs`). When a lane's agent cannot run and the worker falls back to the machine's own agent, the console says "ran on <agent · model> (lane asked for <agent · model>)" and the model record counts the model that did the work.
