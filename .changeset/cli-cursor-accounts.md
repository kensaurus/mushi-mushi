---
'@mushi-mushi/cli': patch
---

A local worker can run on several Cursor accounts (`cursorAccounts` in the worker config, each naming the environment variable that holds its user API key). Each new Cursor run goes to the first account in the console's order that still has included usage left, and when two have the same place, to the one that resets first. An account Cursor refuses for its usage limit is set aside, and the other lanes keep working. Usage the worker cannot read never counts as room. With on-demand billing on, the worker stops sending runs just before the cap. A run gets only its own account's key.
