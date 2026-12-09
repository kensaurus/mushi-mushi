---
'@mushi-mushi/core': minor
'@mushi-mushi/web': minor
---

My reports now links a fixed report to the change that fixed it. Some fixes are not merged through their own pull request: the change ships inside a batch or release pull request and the fix's own one is closed. Until now the reporter saw "Fixed" with no way to find what changed. The report card in My reports now shows a "See the fix" link (Japanese: 「修正内容を見る」; also Spanish, Thai and Chinese) that opens the pull request in a new tab (`rel="noopener noreferrer"`). It points to the fix's own pull request when that merged, and otherwise to the pull request the change shipped through.

**The link is off by default.** A pull request page shows the fix, the report's summary and, for a combined fix, other reports' summaries, and Mushi Mushi does not know whether your repository is public. A project admin turns it on in the Mushi Mushi console under Notifications → Setup → "Link reporters to the fix PR" (the new `reporter_fix_link` project setting). Turn it on only if the repository is public and showing those summaries is fine.

- `GET /v1/reporter/reports` and `GET /v1/reporter/reports/:id` return a new optional `fix_url` on `MushiReporterReport`. It is only ever a plain `https://github.com/<owner>/<repo>/pull/<n>` address in one of the project's connected repositories, only for a fixed report, and null when the project has not turned the link on or Mushi Mushi knows of no shipped fix. No pull request number, branch, commit or internal id is sent. Older servers do not send it, and the widget then shows no link.
- `@mushi-mushi/core/reporter-ui` adds `reporterFixLink(report)`, which returns the link only for a fixed or resolved report with a GitHub pull request address, and the `ui.seeFix` string in all five locales.
- The link sits on the report card, not on the list row, because the row is a button and a link inside a button does not work with a keyboard or a screen reader.
- If the link is turned on for a private repository, the reporter sees GitHub's sign-in or not-found page when they follow it, and the address shows the repository's name.

The React Native SDK does not have the "What happened?" step or this link yet; that is a recorded follow-up (plan item B5).
