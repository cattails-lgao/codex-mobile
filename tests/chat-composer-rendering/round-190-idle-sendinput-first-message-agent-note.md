# Round 190: Agent-injected message arriving at idle is a left-aligned agent note

### Feature: Agent-injected user message that starts a new turn (round-190)

#### Prerequisites

- A build of the current source (`vite build` **and** `tsup`) served by `dist-cli/index.js` with the `/codex-api`
  bridge — `vite preview` has no bridge and will produce misleading failures.
- A thread where codex multi-agent `sendInput` was delivered to the thread while it was **idle** (no running turn),
  so app-server materialised the injected text as the **first** `userMessage` of a **new turn** whose
  `rootTurnId` differs from its own `turn.id` and whose `clientId` is `null`
  (live example: thread `01a249d5-cb25-7b92-931c-b58695b640da`, turn `01a27d74-…`).
- Alternative when no such real thread exists: stub `**/codex-api/rpc` with `page.route` and replay `thread/read` /
  `thread/resume` with a synthetic thread holding one derived turn (`rootTurnId` ≠ `id`, first `userMessage`
  `clientId: null`) plus one ordinary turn (`rootTurnId` = own `id`, first `userMessage` with a UUID `clientId`).

#### Steps

1. Open a thread that contains an idle-delivered injected turn (or the stub above).
2. Compare the injected row against a genuine user question in a different turn (`rootTurnId` = own id).
3. Inspect the DOM: the injected row must carry `data-role="system"` and `data-message-type="agentNote"`.
4. Check the genuine question of the same thread still renders as a right-side user bubble.
5. Send a normal message from this UI and confirm it stays a right-side bubble.
6. Verify no edit affordance appears on the injected row.

#### Expected Results

- The idle-injected message renders **left-aligned** as an agent note with the source header — **not** a right-side
  user bubble, even though it is the first `userMessage` of its turn.
- Genuine questions (any turn whose `rootTurnId` equals its own `id`, or whose message carries a non-empty
  `clientId`) remain right-side user bubbles and are never flagged.
- A turn without a `rootTurnId` (older history) keeps the round-140 behaviour: first `userMessage` is never treated
  as an injected note.
- The note opens no new turn group (turn groups = number of genuine questions) and has no edit entry.
- With `zh-CN` selected the header reads 「代理注记」.

#### Rollback/Cleanup

- None — read-only rendering/normalisation change; no local state is written.
