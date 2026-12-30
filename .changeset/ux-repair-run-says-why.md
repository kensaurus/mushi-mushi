---
"@mushi-mushi/ux": minor
---

A repair run keeps fewer bad edits, loses fewer good ones, and says why it stops.

- An edit that empties a page, makes it answer an error, or adds one problem while repairing another is rolled back. One that removes a button or link is marked for your review.
- A second look saves an edit that was measured while the dev server was still rebuilding.
- The agent is told which elements are too small to tap and which ones make the page scroll sideways.
- A page that shows something else on every load (a dealt card, a clock) is no longer called changed.
- The run moves on when nothing measured is left on a screen, and stops mapping once it has as many screens as it may take.
- The agent is told which files make the page, now also for plain HTML, React Router, SvelteKit, Astro and Nuxt.
- A run that was killed can be resumed at once.
- Under a kept edit the run log shows what the agent wrote about it, such as a button that still does nothing.
- When your plan has no usage left, the run stops, says so and can be resumed. A crashed dev server is started again.
- `npm run dev` without `{port}` works: the run follows the address the server prints. An app without a lockfile gets its packages installed.
- Uncommitted changes are listed as not part of the run, and a repository without a commit gets a plain sentence.
- Files the dev server writes no longer end up in the run's commits. Stop also ends an install, and nothing is left running.
- Claude Code gets file tools only, and its own words no longer reach the console inside a reason.
