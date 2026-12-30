---
"@mushi-mushi/plugin-cursor-cloud": patch
---

When a robot test fails, the agent now gets the name of the test and what failed; before, it read "unknown" and "(untitled)". Each test gets one agent, where every failed run used to start another one. No agent starts when a run ended without a result.

Words that people wrote, such as the title of a report or the name of a test, now reach the agent in a marked block that it is told to read as data, not as its task.
