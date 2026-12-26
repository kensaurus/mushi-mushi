<!-- SPDX-License-Identifier: CC-BY-4.0 -->
# 0157. Each step of the CI pass has a worker of its own

Status: Accepted 2026-12-24 by the lead agent; Kenji has not reviewed it.
Date: 2026-12-24
Serves promise: N4 (ADR [0131](0131-the-experience-promise-and-seven-promises.md))
Amends: ADR [0116](0116-mushi-check-on-every-pull-request.md) (how `ci-sync` finishes a Mushi check)

## Context

Every 10 minutes `ci-sync` did seven jobs in one worker: open fix pull requests, reports stuck in Fixing, closed fixes
that shipped in a release, revert pull requests, Mushi checks, side-by-side looks and missing review contracts. A
worker has 2 seconds of computing time. When it is used up, the platform ends the worker in the middle: no exception, no
answer, no line in our log. So the jobs at the end of a pass were left out, and the check of a very large pull request
stayed "in progress" or ended as Not checked.

What the platform sets (read 2026-12-24):

| Limit | Source |
| --- | --- |
| 2 s of computing time per worker; an answer within 150 s; 400 s in all | <https://supabase.com/docs/guides/functions/limits> |
| 30 calls a minute in one chain of functions, then `RateLimitError` | <https://supabase.com/docs/guides/functions/recursive-functions> |
| 546: a worker over a limit was ended; 504: no answer in time | <https://supabase.com/docs/guides/functions/status-codes> |

**Our own reading, not documented:** a worker takes no new request after about 1,000 ms of computing time. Of the
workers that ended between 2026-12-23 03:00 and 2026-12-24 02:30 UTC, 45 of 63 at 1,000 to 1,099 ms closed within a second of
their last answer; at 900 to 999 ms it was 1 of 34, at 800 to 899 ms 4 of 35. Below that a worker may serve the next
request with what is left. So one step should stay below 900 ms.

## Decision

1. **`ci-sync` hands out steps, `ci-step` does one.** One call after the other, at most 24 a pass and 140 s in all. The
   checks come first in every pass; then comes what the last pass did not reach. A step the pass ended in gives its turn
   to the next one, so a long release search holds up nothing (2026-12-25, BL-421). `ci-step` takes a step's name and the id of the call, only from
   our own functions. It finds its work in the database.
2. **A step notes itself before it starts** (`ci_step_marks`, `claim_ci_step`), and takes the note away at its
   end, after an error too. A note that is held stops a second worker, whoever starts it: the next pass, the webhook, a
   person who presses Check again. The database's clock decides, in one statement.
3. **Only a worker that never came back is a cut.** An error, "still waiting" and a late answer are none. After one
   cut the step takes a single item. After a second one in a row it leaves that item to a later visit and says so in the
   log. The count starts again at each orderly end.
4. **A large pull request is checked in parts**: above 120 files or 200,000 characters of change, or after a cut. First
   the folded fixes, then the text rules by files, then the rest and the result. Kept in between are only
   findings and names, never code. Every part compares with the same commit; a change that is another one starts over.
   The webhook does not read a large change itself, it hands it over and asks for the checks at once.
5. **Not checked is the last way out.** A check whose part is cut twice in a row says so, on GitHub too, and keeps the
   holds it had found. A check that fails in good order for 3 hours ends the same way, with that reason.
6. **What a person decides while a check runs counts.** A check asked for again while it runs is done once more after it,
   and reads "running" until then. If the note itself could not be written, the check reads "running" too and a pass
   starts it 15 minutes later.
7. **A result that was stored and never reached GitHub is posted again** from what is stored.
8. **A release search visit that ran out of reads is no visit.** That fix comes first in the next step, alone and with
   twice the reads if it had a whole step's reads already.

## Consequences

- **Deploy order:** migration `20261224210000`, `ci-step`, `ci-sync`, then the functions that start checks (`api`, its
  overflow functions, `webhooks-github-indexer`). A `ci-sync` without `ci-step` answers 502.
- **Rollback:** the functions in the other order; the table can stay. A check still running then starts again after 15
  minutes, as before.
- One step's error never stops the others, and the log names the step and its time.
- More, shorter calls: a quiet pass is 7 calls instead of 1.

## Rejected

- **`ci-sync` calling itself.** A chain has no one who sees that a link is missing.
- **A longer limit.** There is none to buy for hosted functions.
- **Every pull request in parts.** Most take a fraction of a second; parts would only make them wait.
- **Keeping the change between the parts.** It is a customer's code, and reading it again is cheap.
