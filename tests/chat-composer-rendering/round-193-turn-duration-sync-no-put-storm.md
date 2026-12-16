# Round 193: Turn-duration mirror syncs in one batch PUT instead of a refresh-time PUT storm

### Feature: Refresh-time turn-duration sync must converge with one batch PUT (round-193)

#### Prerequisites

- A build of the current source (`vite build` **and** `tsup`) served by `dist-cli/index.js` with the `/codex-api`
  bridge (this route lives in the bridge, `vite preview` will not exercise it).
- A browser profile whose localStorage already holds turn durations for many turns/threads
  (`codex-web-local.thread-turn-durations.v1`), while the bridge's `CODEX_HOME/.codex-global-state.json`
  has few or none (or delete the `thread-turn-durations` key from that file to simulate the lost-update state).
- Access to the bridge's `PUT` / `GET /codex-api/thread-turn-durations` requests in browser DevTools or bridge logs.

#### Steps

1. Open the app and load the thread list (one normal page refresh).
2. In DevTools (Network, filter `thread-turn-durations`) or the bridge access log, count requests for that refresh.
3. Let the page settle, then refresh once more and count requests again.
4. Inspect `GET /codex-api/thread-turn-durations` (or `CODEX_HOME/.codex-global-state.json`) after each refresh.
5. Complete one new turn in any thread and watch the next request(s).

#### Expected Results

- Step 2: at most **1 `GET` + 1 batch `PUT`** (request body `{ "entries": { <threadId>: { <turnId>: <ms> } } }`)
  carries every missing turn; no burst of one-PUT-per-turn requests.
- Step 4: after the first sync the archive contains all previously mirrored entries (up to 200 per thread);
  a second refresh with no new completed turns issues **zero `PUT`s**.
- Concurrent `PUT`s (e.g. from two tabs refreshing together) are serialized in the bridge and none of their entries
  are lost: `GET` returns the union of both.
- Step 5: completing a new turn adds exactly one batched `PUT` containing that turn's duration.
- Legacy single-entry `PUT { "threadId", "turnId", "durationMs" }` still returns 200 and stores the entry.

#### Rollback/Cleanup

- Delete the `thread-turn-durations` key from `CODEX_HOME/.codex-global-state.json` (or restore a backup) and clear
  `codex-web-local.thread-turn-durations.v1` from localStorage to reset test state.
- No server restart is required; the state file is read on each request.
