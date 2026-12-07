---
"@mushi-mushi/cli": minor
---

`mushi work --daemon` continues an open pull request with what a person asked to change in the console. It checks out the pull request's branch at the commit the server names, runs the agent with the person's words and the AI review's findings, and pushes one commit on top, without a force push. The daemon says so with `takes: continue_pr`; an older one is never given such work. A person's text of up to 8,000 characters now reaches the agent whole (it was cut at 2,500).
