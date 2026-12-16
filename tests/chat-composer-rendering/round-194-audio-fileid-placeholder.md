# Round 194: audio-fileId user messages render a visible attachment placeholder

### Feature: audio content with `fileId` renders a visible placeholder instead of disappearing (round-194)

#### Prerequisites

- A build of the current source (`vite build` **and** `tsup`) served by `dist-cli/index.js` with the `/codex-api`
  bridge.
- A thread whose `userMessage` content contains `{ "type": "audio", "fileId": "<id>" }` (produced by a codex-cli
  0.177.4+ client or seeded in a test fixture); a thread with `{ "type": "audio", "url": "data:audio/... " }` for the
  regression side.
- Browser DevTools open on the conversation view.

#### Steps

1. Open the thread containing the `audio` `fileId` user message.
2. Inspect the rendered user bubble.
3. Open a thread containing an `audio` `url` message (or upload/record one in a 0.162.x-era thread) and compare.
4. Switch UI language between English and 简体中文 and re-check the placeholder label.

#### Expected Results

- Step 2: the user bubble shows an attachment chip with a music-note icon and the label
  "Audio attachment (preview unavailable)" (zh-CN: 「音频附件（无法预览）」), with the `fileId` in the chip `title`.
  The message is not omitted as an empty generic message and does not fall into `rawBlocks`.
- Step 3: `url` audio still renders the `<audio controls>` player (`message-audio-player`) with no placeholder chip.
- Step 4: label translates in both languages; no raw i18n key is shown.

#### Rollback/Cleanup

- No server state is modified by this check; close the thread or delete the seeded fixture thread when done.
