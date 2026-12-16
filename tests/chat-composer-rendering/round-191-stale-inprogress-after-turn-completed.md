# Round 191: A finished turn stays idle even if a stale thread/read still reports inProgress

### Feature: Stale `thread/read` after `turn/completed` must not relight Thinking (round-191)

#### Prerequisites

- A build of the current source (`vite build` **and** `tsup`) served by `dist-cli/index.js` with the `/codex-api`
  bridge — `vite preview` has no bridge and will produce misleading failures.
- A thread on which a turn has just completed and the composer is idle (no running turn), whose server-side
  `thread/read` is **eventually** `inProgress: true` for a short moment right after `turn/completed`
  (live example: thread `01a249d5-cb25-7b92-931c-b58695b640da`, turn `01a27daa-…`, 15:04 on 2026-12-16).
- Alternative when the race cannot be reproduced live: stub `**/codex-api/rpc` with `page.route` and replay,
  in order, a `turn/completed` notification, then a `thread/read` response whose `inProgress` is `true` and whose
  `activeTurnId` is empty (or equals the just-finished turn id) while its last turn is the completed one.

#### Steps

1. Open the thread and send a message; wait until the turn finishes (the live overlay disappears / turn row shows
   its duration).
2. Within the next few seconds let the client re-run message loading (the completion-triggered refresh, or a
   manual refresh of the message pane) while the server's `thread/read` still answers `inProgress: true` with no
   newer active turn.
3. Observe the live overlay above the conversation and the sidebar row for this thread.
4. Then start a **new** turn in the same thread (send another message) and confirm it still shows Thinking /
   the activity label while running.
5. Reload the page once after the turn ends and confirm the thread opens idle.

#### Expected Results

- After step 2 the conversation area shows **no** live overlay (`Thinking` / activity label) and the sidebar row
  is not spinning — the stale snapshot is ignored because the last turn is already completed
  (`turnSummaryByThreadId[threadId].turnId` matches the snapshot tail).
- Step 4 is **not** suppressed: a genuinely running new turn still shows Thinking until it completes
  (`turn/started` clears the turn summary, disabling the guard).
- A `thread/read` that carries a genuinely different, newer `activeTurnId` (with its turn in the snapshot)
  keeps `inProgress: true` — the guard only fires when no newer turn exists in the snapshot.
- Step 5 opens idle and stays idle after refresh.

#### Rollback/Cleanup

- None — read-only client-side state guard in `loadMessages`; no persisted data is written.
