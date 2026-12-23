# Bitcoin Christmas homepage theme (saved copy)

Saved Dec 7, 2026, 2:02 AM ET from live `origin/gh-pages` at
`84ba3fa7de2ebb26603f0a48b53928d09ee378b1` (merge of PR #445).
This is an archive only. It does not change live.

Shipped as:
- PR #443 — first live Christmas theme (SW v2802)
- PR #444 — 110 BPM, compact tree above Satoshi's Favor, mute bell beside the chip (SW v2803)
- PR #445 — "Christmas in" countdown label and singleton audio (SW v2804)

## What is included

- Compact inline SVG tree (about 140–180px on mobile) above the Satoshi's Favor banner, after the "New here?" links
- Bitcoin orange #F7931A, a ₿ star, ₿ coin / block / Lightning ornaments, tiny Nacho deer
- Page-wide CSS snow (24 flakes, pointer-events none; off under prefers-reduced-motion)
- Quiet public-domain Jingle Bells via Web Audio at 110 BPM (quarter note ≈ 0.545s), first-tap start, mute remembered in localStorage
- 32px orange mute bell beside the countdown; labels "Mute Christmas music" / "Unmute Christmas music"
- Singleton playback: mute, leave-home, tab hide, and other media stop and disconnect every scheduled oscillator and timeout; unmute starts one clean loop
- Countdown chip: "🎄 Christmas in 18d 4h 12m 05s"; "Merry Christmas 🎄₿" on Dec 25; hidden Dec 26–31 (tree stays)

Also reserved in the same hook, not built: `genesis-whitepaper` on January 3 (Genesis Block / whitepaper faint in the background).

## Date gate vs hardcoded 2026 dates

The display window is year-agnostic. In `seasonal-themes.js`:

    start: { month: 12, day: 1 },
    end:   { month: 12, day: 31 },
    timeZone: 'America/New_York'

So the theme comes back by itself every Dec 1–31 ET. No edit is required just to show the tree, snow, melody, or mute button next December.

The countdown target is hardcoded to Christmas 2026:

    CHRISTMAS_AT = Date.parse('2026-12-25T00:00:00-05:00')
    MERRY_END    = Date.parse('2026-12-26T00:00:00-05:00')

Comments in the file also say "Dec 25, 2026". For December 2027, change both instants (and the comments) to:

    CHRISTMAS_AT = Date.parse('2027-12-25T00:00:00-05:00')
    MERRY_END    = Date.parse('2027-12-26T00:00:00-05:00')

December 25 and 26, 2027 are still Eastern Standard Time (UTC-5), same offset as 2026.

`tests/test-seasonal-themes.js` also pins the 2026 target and uses 2026-12-* / 2027-01-* fixture dates (including a mid-December "18d 4h" case). Update those asserts for the new year, or rewrite them to be year-agnostic.

The `20261209_v2804` strings in `index.html`, `404.html`, and pin tests are the current service-worker / cache-buster pin. They are not a seasonal date. A reload still needs a new SW version (next free number after whatever is live at the time) and matching busters. Do not reuse v2804.

## How to reload next season

1. Confirm live still date-gates Dec 1–31 ET (month/day only). If the hook was removed, restore `seasonal-themes.js` from this folder or from `themes/christmas/` on branch `docs/themes-library-1207`.
2. Bump the countdown to the coming Christmas: set `CHRISTMAS_AT` and `MERRY_END` to Dec 25 and Dec 26 of that year at 00:00 America/New_York, with the correct UTC offset (EST is UTC-5; check DST if the rule ever changes).
3. Update `tests/test-seasonal-themes.js` for the new year (countdown target, fixture dates, and any "Nd Nh" mid-window asserts).
4. Bump the service worker past the current live version, and update buster pins in `index.html`, `404.html`, `sw.js`, `tests/busters.js`, patch-notes hero, and other pin tests. Watch negative "old pin gone" asserts so they still name the previous version.
5. Work in a worktree off `origin/gh-pages` (the theme lives on gh-pages, not main). Open a PR. Do not change Firebase rules, IAM, DNS, or secrets.
6. Run at least `tests/test-seasonal-themes.js`, `tests/busters.js`, `tests/test-patch-notes-versions.js`, and `tests/test-seo-fix-1202.js`.
7. Staging preview first (a non-main bq-staging branch, not shared staging). Check 412×915 and 1280, including the label, mute bell, and that mute/unmute does not stack a second melody.
8. Ship only with Phil's OK, as a merge commit (never rebase or force-push), hosting-only live deploy, jsDelivr purge, then the usual staging GitHub Action.

Nothing in this archive is approval to change live.
