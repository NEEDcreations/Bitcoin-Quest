# Bitcoin Quest seasonal themes library

Archive copies of homepage event themes so they can be reloaded each season.
This folder is documentation and snapshots only. Adding or merging it does
not change the live site.

- `christmas/` — Bitcoin Christmas theme, saved from live PR #445
  (SW v2804, Dec 6, 2026). See `christmas/README.md` for the date window,
  the 2026 countdown target that must be bumped for 2027, and the reload
  checklist.

The theme hook in `/seasonal-themes.js` (live on gh-pages) already
date-gates Christmas to Dec 1–31 ET every year, and reserves January 3
(`genesis-whitepaper`) without implementing it.

A matching box copy is at `/workspace/private/themes-library/`
(KEEP-README.txt).
