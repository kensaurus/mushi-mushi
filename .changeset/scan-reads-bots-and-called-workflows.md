---
'@mushi-mushi/cli': patch
---

`mushi security scan` finds two more things in GitHub workflows that strangers can start: an AI agent that every bot may start (`allowed_bots: "*"` on claude-code-action), and a job that hands all its secrets to a workflow in another repository, listed as CHECK because the scan does not read that file. A star inside a list of names (`"octocat,*"`) is no longer reported: both actions read it as a name.
