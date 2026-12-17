---
"@mushi-mushi/web": minor
"@mushi-mushi/core": minor
---

Sessions carry the page's load time, layout jumps and slowest answer to a tap (`lcp_ms`, `cls`, `inp_ms`), so the console can describe every visit and not only people who sent a report. Three numbers, no element, text or address; they follow the same consent and privacy gate as sessions, and `capture: { performance: false }` turns them off. Layout jumps are now counted as Web Vitals does (the worst burst), so a tab left open no longer adds up a large number.
