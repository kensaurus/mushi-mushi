---
"@mushi-mushi/ux": patch
---

The coding agent the studio starts gets fewer secrets from your environment. Left out are variables whose name looks like a key, a token, a password or a database address, and web addresses with a password in them. Proxy settings and the agent's own sign-in stay, and your app still gets its own variables. The agent can still read the files in the folder it works in, `.env` files too.
