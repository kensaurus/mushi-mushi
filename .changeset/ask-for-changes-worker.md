---
"@mushi-mushi/cli": minor
---

`mushi work` passes a person's "Ask for changes" text to its agent. When someone presses **Ask for changes** on a fix's open pull request in the console, Mushi closes that PR and queues the same fix again on the worker that made it, with what they want changed. The daemon now says it takes such fixes (`takes: person_answer`) and puts the text in the agent's prompt as its own section, after the bug report and outside its fence, with fence tags neutralised and hidden characters shown. An older CLI is never given one: the console asks to update the worker or to use Mushi cloud instead. Nothing changes for other fixes.
