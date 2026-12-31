# Google Analytics

The live site counts visits and duels with Google Analytics 4, loaded through Google Tag Manager. This is separate from the match analytics and the optional browser telemetry in [ANALYTICS.md](ANALYTICS.md), which stay in this application.

| | |
|---|---|
| Container | `GTM-PK3C7KPB`, shared by jevplay.games and its games. The only place it is set here is `CONTAINER_ID` in `public/site-tags.js` |
| GA4 stream | `G-19T2RGVVGZ`, set in the container |
| Runs on | `sudoku.jevplay.games` only. Localhost, other hostnames and the Discord Activity (`frame_id` in the address) load nothing. Change the hostname in `site-tags.js` when the site moves; the container has its own hostname list |
| Host policy | `server/worker.js` adds the Google hosts to the Content-Security-Policy of the page, except when it is opened with `frame_id`. API answers do not get them |

## Privacy

- Consent defaults are set before the container loads. Advertising signals are denied everywhere. `analytics_storage` is denied in the 27 EU states, Iceland, Liechtenstein, Norway, the UK and Switzerland, and granted elsewhere. There is no consent banner.
- The page address is reported as origin, path and `utm_*` parameters. Launch links carry a one-time ticket in the fragment, so nothing else is kept. The referrer is reduced to its origin, or to origin and path when it is this site.
- Never send names, Discord or community IDs, match or session IDs, digits, puzzles, prompts or tokens. Push events only through `public/track.js`.
- The opt-in under **My stats & privacy** covers this application's own browser telemetry only. It does not switch Google Analytics on or off.
- There is no `<noscript>` frame: the game needs JavaScript, and the frame would skip the hostname, Discord and address rules.

## Events

Every push sets every parameter key, `undefined` where unused, because data layer values persist between pushes. `game_name` is always `sudoku`, the first label of the hostname, not the newer title Typedoku.

| Event | When | Parameters |
|---|---|---|
| `page_view` | Page load, sent once by the Google tag | |
| `game_start` | The server confirms that the race runs: after the player's first digit or pencil mark on the board of a page load, or after Start new duel. In a local race, the player's first digit | `game_name`, `opponent`, `difficulty`, `ranked` |
| `game_finish` | A started race ends | the same and `result` |
| `login` | Discord sign-in completed after the player pressed Sign in with Discord in this tab | `game_name`, `method` = `Discord` |
| `select_content` | The player opens Reports or another section of it. Not on a page load at `#reports` or with the browser's back and forward buttons | `game_name`, `content_type` = `report`, `content_id` = `overview`, `players`, `matches`, `log`, `analytics`, `leaderboards` or `profile` |
| `export_data` | A file is handed to the browser | `game_name`, `export_format` = `json` or `csv` |

`opponent` is `jev` or `local`, and `ranked` is a boolean. Both are those the match was opened with, so a Jev match that used a fallback, or a ranked one whose answers were revealed, finishes as it started. `difficulty` is `easy`, `normal`, `hard` or `jev`. `result` is `win`, `loss`, `draw` (a tie, or 60 minutes without a finish), `resigned` or `no_contest` (voided), from the player's side.

A match is only a baseline when a page first sees it, so a reload repeats neither event, and replays report nothing. A match resumed after a reload reports its finish only. So does an offline copy that already holds the player's digits; it reports `local`. The last report is noted in this browser (`jev-counted` in local storage, never sent), so the same match open in a second tab is not counted twice. Not counted: a board that was never played, a local race left for a server duel, and a race that ended while no page was watching.

`tests/site-tags.test.js` covers the loader, the policy and the events without contacting Google.

## Live deployment and rollback

The live Worker is `jev-sudoku`, on the custom domain `sudoku.jevplay.games`. The committed `wrangler.jsonc` describes the planned rename: its Worker `jev-typedoku` and domain `typedoku.jevplay.games` do not exist yet, so do not deploy it unchanged. Use an uncommitted config with the live name, domain, variables and bindings, and put the live hostname in the `og:url`, `og:image` and `twitter:image` tags of the deployed `index.html`.

The version before Google Analytics is `8d2a4ae8-589a-478c-9bf1-3999f5daee65` (built from `0310d05`). To go back:

```sh
npx wrangler rollback 8d2a4ae8-589a-478c-9bf1-3999f5daee65 --name jev-sudoku
```

To stop only the analytics, remove the `site-tags.js` line from `public/index.html` and deploy.
