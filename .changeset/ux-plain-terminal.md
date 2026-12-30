---
'@mushi-mushi/ux': minor
---

The terminal commands say what is wrong and what to type next.

- `mushi-ux` alone, and `--help`, start with the three commands most people need and group the rest by what you want to do, each with an example. `--version` works.
- `audit` uses the sign-in that `mushi-ux login` saved for the same address; `--no-profile` looks at the app signed out. `scorecard`, `explore` and `audit --review` send what they see to a model, so they stay signed out until you add `--signed-in`. `--profile-dir` still wins, and one that does not exist is refused.
- `--url` takes `localhost:5173` or `example.com` without `http://`. An app that is not running is named at once, before a browser opens.
- A check that looked at nothing no longer ends as "0 findings": a wrong number or page size is refused, and an address with no page that opens ends with exit code 1.
- `audit` prints the worst findings in the terminal. `discover` starts at the path of the address. `open` without a run id opens the newest run.
- `explore` stops after three questions when the model does not answer, and says why.
- The first download of the browser shows its progress.
- A mistyped command or option ends with exit code 2 (it was 1); `capture` keeps 1.
- `upload` also takes `--score`, which it does anyway unless you add `--no-score`; the iOS workflow Mushi Mushi writes for you passes it.
