# Warrior Wayfinder™ feed

`feed.json` is the content feed read by the Warrior Wayfinder™ Android app and the
[Semper Ready Studios website](https://brianpage1303.github.io/semper-ready-studios/).

## How it refreshes

`scripts/build-feed.mjs` rebuilds `feed.json` (Node 20+, no packages, no secrets, free):

- **events** – Upstate SC events from public calendars: Vets Helping Vets Greenville,
  NAMI Greenville veteran groups, Clemson University (veteran/military events), plus any
  hand-added events in `feed.json` that haven't happened yet.
- **organizations** – kept exactly as they are in `feed.json` (edit by hand).
- **vaEvents** – VA events nationwide from discover.va.gov and www.va.gov calendars.

Passed events are always dropped. If a source can't be read, its previous upcoming rows are kept.

GitHub Actions runs it every night at about midnight Eastern and commits `feed.json`
only when something changed. The workflow lives at `.github/workflows/refresh.yml`
(a copy is kept in `workflow-setup/refresh.yml`).

Run by hand: `node scripts/build-feed.mjs`
