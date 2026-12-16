---
'@mushi-mushi/web': minor
'@mushi-mushi/core': minor
---

The report screen now asks in the reporter's order: ① what were you trying to do (one line, optional), ② what happened (the existing choices), ③ anything else, in their own words (optional). The built-in type tiles no longer come first. Mushi Mushi works out the kind of report from the answers, and the classifier still writes the final category. A host's own `categories` show as tiles after the words, and "It's an idea, not a problem" is a link.

There is no minimum length any more. Send needs any one thing: a line in either box, a "What happened?" answer, a quick pick, a pointed-at element or a screenshot the reporter took. With no free text, the report's description is built from ① and ②, so it is never empty. The free-text box no longer asks "What happened?" a second time.

Upgrade notes:

- `widget.minDescriptionLength` is deprecated and ignored. Existing configs still type-check.
- The core pre-filter's default `minDescriptionLength` is now 1 (it was 10). A host that sets `preFilter.minDescriptionLength` keeps its own value.
- Tests or scripts that clicked `[data-category="bug"]` to start a report should fill `[data-role="trying"]` or pick `[data-action="feeling"]` instead. Host categories keep their `data-category` tiles.
