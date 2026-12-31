<!-- showcase:banner:start -->
<p align="center">
  <img src="docs/images/banner.png" alt="jev-sudoku-analytics by jevplay.games" width="100%">
</p>
<!-- showcase:banner:end -->

<!-- showcase:nav:start -->
**jevplay.games** · [All repositories](https://github.com/jevplay-games) · [Docs](docs/) · [Contributing](https://github.com/jevplay-games/.github/blob/main/CONTRIBUTING.md) · [Security](https://github.com/jevplay-games/.github/blob/main/SECURITY.md)
<!-- showcase:nav:end -->

# Typedoku

## About

Typedoku is a browser Sudoku race: you and Jev receive the same puzzle on separate boards, and the first correct completion wins. Jev answers each move as a typed `Choice` request, so its digits come with validated decision evidence. The game is a single-page app with no front-end build step. It runs on a Cloudflare Worker with D1, and the same Worker handler can run locally through a small Node adapter.

The live game is part of [jevplay.games](https://jevplay.games). Its address, set in `wrangler.jsonc`, is sudoku.jevplay.games; a move to typedoku.jevplay.games is planned but has not happened. The game was called Sudoku Duel before it was renamed. A TypeSafe key enables Jev decisions; without one, the opponent is labeled **Local heuristic** and all games are practice. A configured key alone does not prove that provider access is working.

## Play

[Play Typedoku on jevplay.games](https://jevplay.games). To play without deploying, run `npm start` and open http://localhost:3000 (see Run Locally).

## How to Play

You and Jev solve the same unique-solution puzzle on independent 9×9 boards. Fill every row, column, and 3×3 box with digits 1–9. Starting clues cannot be changed. The game blocks immediate row, column, and box conflicts, but a locally legal incorrect guess remains editable; there is no answer-key feedback.

The first correct completion wins. Completions in the same elapsed one-second bucket tie. If Jev finishes first, you can continue to record a verified completion time. Forfeiting loses. If neither side finishes within 60 minutes, the result is a timeout draw. A reserved attempt that expires, or a game abandoned for ten minutes, is void and does not count as a competitive win, loss, or draw.

Opponent difficulty changes techniques and decision budgets, not random mistakes. Ranked action pacing has an eight-second minimum. Difficulty is not a certified puzzle difficulty rating. The browser polls the server once a second during a visible running game (every four seconds in a hidden tab); each poll lets the server apply any opponent step that is due. Opponent moves use their scheduled timestamps. See [docs/WORKERS.md](docs/WORKERS.md) for the request-driven timing design.

| Area | Implemented functionality |
|---|---|
| Game | Two independent 9×9 boards, unique-solution puzzles, simultaneous solving, notes, erase, undo, keyboard and touch controls, responsive layout, rules dialog, and timed outcomes. |
| Opponent | Easy, Normal, Hard, and Jev technique profiles; bounded structured TypeSafe Choice requests; proof-validated actions; explicit branching; visible decision evidence; and an honest fallback. |
| Trust | Server-issued puzzle and clock; ownership checks; compare-and-swap event log with a hash chain; validation on every append; verified results; and one official attempt per daily challenge. |
| Community | Discord OAuth with the `identify` scope, signed user-bound channel launches, Discord Activity mode, Channel, Server, and World rankings, with equal ranks for equal second buckets. |
| Analytics | Solving cadence, edit heatmaps, progress leads, candidate and technique metrics, confidence and entropy, inference, preprocessing and pacing distributions, usage and cost completeness, optional browser telemetry, personal history, operator funnels, activity and retention, and exports. |
| Operations | Cloudflare Workers and D1, bounded lazy maintenance with no cron, D1-reserved provider quotas, privacy controls, and JSON operational events. |

**Play** and **Reports** are the two main views. Reports covers the board and leaves a running race alone. It has your record, named players, matches, the world and your verified Discord server or channel, with filters and denominators, and a step-by-step **Jev log** of your finished matches. A Jev decision you disagree with can be downloaded as a sanitized *Jagged* JSON file; the file is not sent for you.

Open **Reports, Match report** during or after a game to see a progress step chart, an 81-cell edit heatmap, solving, decision and reliability panels, a technique table, a decision audit, and a versioned JSON report.

![The analytics workbench during a practice race: a progress step chart, an 81-cell edit heatmap and the solving and decision panels.](reports/desktop-analytics.png)

Reports distinguish **authoritative server observations** from **optional, forgeable browser observations**. Browser collection is off by default. Confidence is not calibrated Sudoku accuracy, and filled cells are not proof of correctness. Unknown cost and empty denominators are `null`, not invented zeroes.

Use **My stats & privacy** to opt in, remove optional observations, export account data, inspect a replay, or delete stored games and results. Operator analytics require an allowlisted Discord identity or a server-only API bearer token. The complete field dictionary, formulas, trust labels, retention semantics, and export examples are in [docs/ANALYTICS.md](docs/ANALYTICS.md).

![Typedoku in a desktop browser during a practice race: your board on the left and the local heuristic opponent's board on the right.](reports/desktop-game.png)

## Run Locally

Node **22.16 or newer** is required. It supplies the built-in `node:sqlite` and `node:test` modules; Node prints an experimental SQLite warning.

```bash
cp .env.example .env      # optional
npm start
```

Open **http://localhost:3000**. No `npm install`, Python, API key, database server, or build step is needed to play locally. `npm start` runs the same Worker handler Cloudflare runs, through `local/server.js`; Node's `node:sqlite` database adapter stands in for D1. Without a TypeSafe key, the game labels the opponent **Local heuristic** and treats every game as practice. Guest progress and history belong to the current session.

The repository also provides these commands:

```bash
npm start                                    # local Worker adapter, .data/sudoku.sqlite
npm test                                     # rules, API, auth, scheduling, budgets, analytics, runtime
npm run bench:requests                       # CPU + D1-query benchmark of hot request paths
npm run benchmark -- --puzzles 2             # offline selector comparison; no paid calls
npm run puzzles -- --days 7                  # ranked daily puzzles into the local database
npm run puzzles -- --days 7 --sql .data/challenges.sql   # or emit SQL for wrangler d1 execute
npm run analytics -- --days 30 --out reports/operator.json
npm run maintenance -- --integrity           # local database file only
npm run deploy                               # wrangler deploy (Worker jev-sudoku)
npm run db:remote                            # D1 migrations (database keeps its pre-rename name)
npm run discord:register                     # (re)register /jev typedoku
```

The optional browser smoke test needs Python, Playwright, and Chromium. These are not application dependencies:

```bash
python -m pip install -r requirements-dev.txt
python -m playwright install chromium
npm run test:browser
```

A paid live-model benchmark requires a configured key and explicit opt-in:

```bash
npm run benchmark -- --live --selectors jev --puzzles 2 --split holdout
```

Review the number of puzzles, profiles, and maximum actions before running it. This benchmark is not capped by the web match request budget.

## Credits and Disclaimer

If a service falls back, quota runs out, or an answer is revealed, a ranked attempt becomes practice before the fallback action or answer is released. The daily attempt stays used. The included benchmark measures local selectors, not Jev’s actual strength. No live Discord account or paid Jev key was available during assembly; external flows were tested with mocks and cryptographic fixtures. The Worker had not been deployed to Cloudflare from this repository at that point. See [docs/TESTING.md](docs/TESTING.md) for the tested behaviors and untested boundaries.

CPU figures were measured on Node/V8, not the Workers runtime. Cold Jev-profile opponent steps sit within a few milliseconds of the 10 ms free-plan limit ([docs/WORKERS.md](docs/WORKERS.md)). Deployed browser networking, CSP enforcement, and HTTPS on the real origin still need an ordinary staging check.

Server verification cannot detect all external solvers, multi-account abuse, solution sharing, or modified clients. It verifies recorded rules and outcomes, not unaided human play. Larger-scale load testing, accessibility audits with assistive technology, independent security review, and live-model calibration remain deployment tasks. The tests cover specific contracts; they do not certify production behavior.

This game is not an official TypeSafe AI publication. Its pink, ink, and pixel-window styling is a nod to [typesafe.ai](https://typesafe.ai). Jev, System One, and TypeSafe are their respective owners’ names. The game is stewarded by CompleteTech LLC.

## Notes

### Quick start

For local setup, see [Run Locally](#run-locally). To enable live Jev and ranked play:

1. Set `TYPESAFE_API_KEY` locally in `.env` or as a Wrangler secret. The Worker sends it to the TypeSafe API; it is never sent to the browser. The default model is `jev-1.13.0`.
2. Configure Discord application credentials and callbacks as described in [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md).
3. Publish daily puzzles out of band because they are secret until played. Run `npm run puzzles -- --days 7` locally, or add `--sql` to produce a file for `wrangler d1 execute`.
4. Sign in with Discord. A signed `/jev typedoku` launch supplies server and channel attribution; direct sign-in supports World results only.

Verify a real game with the configured credentials before opening ranked play publicly. A configured key is not proof of healthy external access.

### How it works

```mermaid
flowchart LR
  B["Browser<br/>public/, no build"]:::source -->|"/api/* polls and actions"| W["Worker handle()<br/>server/worker.js"]:::gate
  W --> R["Rules and match engine<br/>public/shared/"]:::gate
  W --> D[("D1 matches, events, results")]:::output
  W -->|"typed Choice request"| J["TypeSafe API and Jev"]:::gate
  W <-->|"OAuth and signed /jev typedoku launch"| X["Discord"]:::source
  L["local/server.js<br/>npm start, Train container"]:::source -->|"same handle()"| W
  D --> F["Replayable result"]:::final
  classDef source fill:#1E1E1E,stroke:#1E1E1E,color:#FEFEFE
  classDef gate fill:#F386A1,stroke:#1E1E1E,color:#1E1E1E
  classDef output fill:#DEDEDE,stroke:#1E1E1E,color:#1E1E1E
  classDef final fill:#DEDEDE,stroke:#1E1E1E,color:#1E1E1E
```

The server issues the puzzle and owns the clock. Human actions and Jev decisions are validated and appended to a hash-chained event log with compare-and-swap. The resulting event history can be replayed offline. `local/server.js` passes requests to the same Worker handler used by Cloudflare.

### What is included

The game, opponent, trust, community, analytics, and operations functionality is summarized in the table under [How to Play](#how-to-play).

### Analytics

The progress chart, edit heatmap, decision audit, evidence trust boundaries, opt-in browser observations, personal history, privacy controls, and operator analytics are described under [How to Play](#how-to-play). The full field dictionary and formulas are in [docs/ANALYTICS.md](docs/ANALYTICS.md).

### Enable real Jev and ranked play

The key, Discord, daily-puzzle, and sign-in steps are listed in [Quick start](#quick-start). If a provider falls back, quota runs out, or an answer is revealed, a ranked attempt becomes practice before the fallback action or answer is released. The daily attempt stays used. Verify a real game before opening ranked play publicly.

### Commands

The local, test, maintenance, benchmark, puzzle, analytics, deployment, migration, and Discord registration commands are listed under [Run Locally](#run-locally), along with the optional browser smoke test and paid live-model benchmark.

### Documentation

- [Deployment](docs/DEPLOYMENT.md): Cloudflare setup, secrets, D1, DNS, Discord, operations, free-plan limits, and local development.
- [Workers design](docs/WORKERS.md): match lifecycle without timers, voiding semantics, integrity, CPU and query measurements, and remaining risks.
- [Architecture and API](docs/ARCHITECTURE.md): boundaries, decisions, schemas, diagrams, and endpoint contracts.
- [Analytics dictionary](docs/ANALYTICS.md): metrics, distributions, costs, privacy, reports, and interpretation.
- [Google Analytics](docs/GOOGLE-ANALYTICS.md): events, consent defaults, live Worker and rollback.
- [Discord Activity](docs/ACTIVITY.md): running the game inside Discord.
- [Security and limitations](docs/SECURITY.md): threat coverage and remaining risks.
- [Testing and release evidence](docs/TESTING.md): checks and untested boundaries.
- [Source references](docs/SOURCES.md): official documentation used for integration contracts.
- `docs/source-prompt.md`: supplied architectural brief, preserved as source material.
- `reports/workers/`: regenerated evidence for the Cloudflare build, including request CPU benchmark, tests, browser and maintenance smoke. The screenshots `reports/desktop-game.png`, `reports/desktop-analytics.png` (shown above), and `reports/mobile-game.png` are copies of the current `reports/workers/` screenshots. Other `reports/*` files are original container-era evidence kept as history.

### Repository layout

```text
public/                 Static game: index.html, game.js, game.css, brand/ (shared jevplay.games kit), art/
public/shared/          Pure rules, match engine, replay and analytics, shared by browser and server
server/                 Worker: routing, auth and Discord, matches, Jev client, reports, maintenance
local/                  Node adapter (npm start, Train container) and the node:sqlite D1 shim
migrations/             D1 schema and the practice puzzle pool
scripts/                Benchmarks, puzzle publishing, analytics, Discord registration, browser smoke
fixtures/               Golden candidates, rule cases and a pre-rename replay
tests/                  node:test suites
docs/                  Deployment, Workers design, architecture, analytics, security, testing, sources
reports/                Current screenshots and release evidence (history; not rewritten by the rename)
wrangler.jsonc          Worker jev-sudoku, route, D1 binding, vars
```

### Release boundaries

This is a runnable implementation, not a claim of production certification. No live Discord account or paid Jev key was available during assembly, and the Worker had not been deployed to Cloudflare from this repository at that point. External flows were tested with mocks and cryptographic fixtures. The included benchmark measures local selectors, not actual Jev strength.

Server verification cannot detect all external solvers, multi-account abuse, solution sharing, or modified clients. It verifies recorded rules and outcomes, not unaided human play. Larger-scale load testing, accessibility audits with assistive technology, independent security review, and live-model calibration remain deployment tasks.

### Contributing

Issues and pull requests are welcome. Run `npm test` before opening one, keep `public/shared/` free of DOM and I/O, and do not change stored identifiers without a version bump. The replay format `jev-sudoku-replay`, `RULES_VERSION` `sudoku-v1`, and `sudoku-policy-v1` benchmark cohort describe the rules, not the product; replays exported before the Typedoku rename must keep loading.

## License

[MIT License](LICENSE).

<!-- showcase:credit:start -->
<!-- generated-by: github-showcase-skill v=1.0.0 std=ct-std-v1 -->
<p align="center"><sub>README styled with <a href="https://github.com/CompleteTech-Skills/github-showcase-skill">github-showcase-skill</a> by CompleteTech LLC · <a href="https://github.com/CompleteTech-Skills/github-showcase-skill#quick-start">Get the skill</a></sub></p>
<!-- showcase:credit:end -->

<!-- showcase:footer:start -->
<p align="center">
  <a href="https://www.complete.tech">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/CompleteTech-Skills/github-showcase-skill/main/assets/brand/logo-dark.png">
      <img src="https://raw.githubusercontent.com/CompleteTech-Skills/github-showcase-skill/main/assets/brand/logo.png" alt="CompleteTech LLC" width="200">
    </picture>
  </a>
  <br>
  Built by <a href="https://www.complete.tech">CompleteTech LLC</a> · Innovation at Every Integration
</p>
<!-- showcase:footer:end -->
