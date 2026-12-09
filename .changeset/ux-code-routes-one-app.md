---
'@mushi-mushi/ux': patch
---

Screens' explorer reads only real page routes from your code. In a Vite or React Router app, files like `src/pages/ActivityPage.tsx` are components, not the route `/ActivityPage`: a `pages/` folder counts as routes only in a Next.js app (one with `next.config.*`, or a `pages/_app.*`). Strings that are not pages are skipped: unfilled templates (`/${path}`), `{param}` paths, API paths (`/v1/…`, `/api/…`, `/functions/v1/…`, `/rest/v1/…`, `/auth/v1/…`, GitHub's `/repos/…`), files such as `/og.png`, and component names. In a monorepo the routes come from one app: the one whose routes match the pages asked for and the routes visitors reached, so a docs app's catch-all no longer lands on the console's map.
