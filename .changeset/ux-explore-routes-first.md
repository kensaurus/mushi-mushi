---
'@mushi-mushi/ux': patch
---

Screens' explorer opens every route it knows before it opens any panel. It loads each route once, without clicking: the code's routes, the sitemap, the routes visitors open, and the links on the pages it reaches, one link per route. A code route with a value in it (`/reports/[id]`) is opened with an address taken from a link the app itself showed. It never makes a value up. This pass stops at 40% of the time box. The rest of the states and time goes to tabs, dialogs, menus and sections, a fair share for each reached page, most-linked pages first. The app shell's controls are clicked once per run, not on every page. Routes still waiting when time runs out are listed as not tried, with the reason.
