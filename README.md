# Team Shift Planner

Single-page web app that builds a balanced monthly shift schedule for a small support team (two shifts, Monday to Saturday, Sunday off) and checks it against the Polish Labour Code.

- `index.html`: the whole app (served by GitHub Pages). No build step.
- `worker.js`: the small shared-storage API (Cloudflare Worker + D1). Data is kept per team code; only a hash of the code is stored.

Everyone opens the same link on their own phone, enters the team code (or opens the invitation link) and sees the same requests and schedule.


## Newer features
- Three schedule options (fairest, best coverage, most wishes) to compare and pick.
- Shift swaps and cover requests with labour-law checks and organizer approval; open shifts board.
- Change notices after re-sharing, calendar subscription (/api/ics) and .ics download, schedule as image, hours counter, team leave planner, month recap.

### Full day and swap switch
- Civil members get a **Full day** shift (09:00–19:00, 9.5 h paid). It counts as morning and evening cover, and appears as ALL in the grid, hero and calendar feed.
- Settings has an **After publishing** switch: teammates can ask each other to swap shifts once the schedule is published.
