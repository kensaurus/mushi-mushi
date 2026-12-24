---
"@mushi-mushi/cli": minor
"mushi-mushi": minor
"@mushi-mushi/react-native": minor
---

The setup wizard asks a new app once whether to count visits, says in one line what a yes sends, and writes the answer into your snippet as `trackSessions`. After a no, nothing is sent until you start a recording on the Journeys page. Apps that already use the SDK are not asked and not changed, and a second run keeps the `trackSessions` and `analytics` settings of the init block it refreshes. With `--yes` nothing is asked: visits are counted as before, and the wizard ends by saying so and how to turn it off.

React Native has `trackSessions: 'on-demand'` like the web SDK: visits are sent only while the console has a recording window open, for its share of devices.
