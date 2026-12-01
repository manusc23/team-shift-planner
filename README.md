# Team Shift Planner

Single-page web app that builds a balanced monthly shift schedule for a small support team (two shifts, Monday to Saturday, Sunday off) and checks it against the Polish Labour Code.

- `index.html`: the whole app (served by GitHub Pages). No build step.
- `worker.js`: the small shared-storage API (Cloudflare Worker + D1). Data is kept per team code; only a hash of the code is stored.

Everyone opens the same link on their own phone, enters the team code (or opens the invitation link) and sees the same requests and schedule.
