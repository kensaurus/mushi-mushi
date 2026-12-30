---
"@mushi-mushi/plugin-cursor-cloud": patch
---

When a robot test fails, the agent now gets the name of the test and what failed; before, it read "unknown" and "(untitled)". Each test gets one agent, where every failed run used to start another one. No agent starts when a run ended without a result.
