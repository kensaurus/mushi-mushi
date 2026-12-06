# 0126. A project's name can follow its store listing, but only when its owner turns that on

Status: Accepted (2026-12-06). The owner asked: "shouldnt mushi console have the feature or
option to update the name automaticaly? is it hard coded?" The app "help her take photo" had
been renamed "Cheezu" in both stores, and its Mushi project still showed the old name. The
owner delegated the design to the lead.
Date: 2026-12-06

## Context

A project's name was set once, when the project was created, and changed only by Rename
(`PATCH /v1/admin/projects/:id`). The slug never changes, on purpose (deep links, key audit
trail, delete confirmation).

Mushi already reads each app's store listings once a day for its icon (`_shared/app-icon.ts`,
from the App Store Connect / Play Console connector snapshots). The listings carry the title,
and the parsers already returned it.

Live titles on 2026-12-06, against the Mushi names:

| Project name | Store title (us App Store / Play en) |
|---|---|
| glot.it | glot.it – Learn Thai |
| help her take photo | App Store: help her take photo (1.29.0 with the new name in review); Play: Cheezu – Disposable Camera |
| lets-talk | lets-talk – Reply & Rehearse |
| the-wanting-mind | the wanting mind – Living Book |
| yen-yen | yen-yen: Kakeibo Budget App |

A store title is a name plus a subtitle. Cutting at the first " – ", " — ", " - ", " | " or ": "
gives Cheezu, glot.it, lets-talk, the wanting mind and yen-yen. So renaming every project to
its store name would also have renamed "the-wanting-mind", which its owner chose. Mushi is
multi-tenant, and a name is the owner's choice.

## Decision

1. **The daily icon lookup also keeps each store's title** in `projects.store_names`
   (`{"app_store": {id, storefront, title}, "google_play": {id, title}}`, last seen). It makes no
   new kind of call, but Play is now read even when the App Store gave the icon, because Play's
   title is the canonical name (owner rule, 2026-10-02). That costs one Play read per app per
   day, on the same schedule.
2. **A change is a new title on the same listing.** A first sighting is only recorded. So is
   another app id, or another App Store storefront (a jp answer on a day us was down). A store
   that did not answer keeps its last title.
3. **`projects.name_follows_store`, off by default.** When it is on and a title changes, the
   project is renamed to the short name of the new title (Play first when both changed), as
   the system actor, through the one write path `_shared/project-naming.ts`. The PATCH route
   uses the same path. The audit row is `settings.updated` with `{ previousName, name,
   source: 'store', store, storeTitle }`. A rename that fails keeps the old titles, so the
   change is seen again the next day.
4. **The console suggests and lets the owner decide.** The projects list returns
   `store_names` (full titles), `store_name_suggestions` (short names that differ from the
   name, Play first) and `name_follows_store`. Your apps shows "The store calls it [Use Cheezu]"
   and a "Follow the store name" switch under the name, for owners and admins only. `PATCH`
   accepts `{ nameFollowsStore: boolean }` as well as `{ name }`.

## Rejected

- **Rename every project to its store name.** It would rename projects whose owners chose
  another name ("the-wanting-mind") without asking.
- **Follow from the first sighting.** Turning the feature on, or deploying it, would rename
  apps at once. The suggestion covers "rename now".
- **Store only the short name.** A change in the subtitle alone would go unnoticed, and the
  console could not show where a suggestion comes from.
- **A separate store lookup or cron for names.** The icon lookup already reads the same
  listings on the right schedule.
- **Change the slug with the name.** The slug stays fixed (see the PATCH route).
