---
'@mushi-mushi/cli': patch
---

`mushi index ./src` stores each file under its path in the git repo, such as `src/app.ts`. Until now it left out the folder you named, so the code index could hold a file twice. In an app without a connected repo, sending a file again also removes the entry an older version made for it when you named the same folder, unless your repo has a file at that path. Outside a git repo the paths still start at that folder, and the command says so.
