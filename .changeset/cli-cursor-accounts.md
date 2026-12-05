---
'@mushi-mushi/cli': patch
---

A local worker can run on several Cursor accounts (`cursorAccounts` in the worker config, each naming the environment variable that holds its user API key). Each new Cursor run goes to an account with included usage left: by default the one whose usage resets first (unused usage is lost at the reset), or the order set in the console. An account Cursor refuses for its usage limit is set aside, and the other lanes keep working. The usage meter (Cursor's own, undocumented usage call) is read only for accounts that set `"meter": true`; usage the worker cannot read never counts as room. With on-demand billing on, the worker stops sending runs just before the cap. A run gets only its own account's key.
