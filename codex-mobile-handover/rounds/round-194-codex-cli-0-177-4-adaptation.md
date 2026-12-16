# Round-194：适配 codex-cli 0.177.4（schema 快照重生成 + 编译面修复 + audio `{ fileId }` 可见占位）（2026-12-16）

> **背景：** 用户口径「还有一个问题，我们适配 codex-cli 最新版吗？本地是最新版的」。本机 PATH 上的 codex 当时已升到 **0.177.4**，而仓库的协议快照还钉在 **0.162.1**（round-157 重生成）。本轮做适配评估并落地最小必要改动。

---

## 一、评估结论（先答问题）

**原状态：没有适配。** 仓库编译期用的是 0.162.1 的快照类型（`src/api/appServerDtos.ts` 直接 re-export 快照 TS），与 0.177.4 已漂移一个中版本；运行期则因为 0.177.4 对协议面**纯增量**（无方法/字段/联合成员移除），旧代码大体仍能跑，但有两处会被真实影响（见 §二）。

**适配后：已对齐 0.177.4**，快照、文档派生区、编译面、可见面占位、闸门与单测全部更新，`--check` drift 0。

## 二、取证

1. **本机 codex 版本**：`node scripts/probe-codex-installations.cjs` → PATH 上的 pnpm 全局 shim = **`codex-cli 0.177.4`**（`CODEXUI_CODEX_COMMAND` / `CODEX_HOME` 均未设置 ⇒ 默认走 PATH）。
2. **快照漂移**：`node scripts/regen-app-server-schemas.cjs --check` → `结论：快照已漂移（drift = 351）`：
   - json：生成 **495** / 仓库 447 ｜ 新增 **50** ｜ 删除 **2**（`CurrentTimeReadParams/Response`，本仓零引用）｜ 改写 **96**
   - typescript：生成 **998** / 仓库 888 ｜ 新增 **112** ｜ 删除 **2** ｜ 改写 **89**
3. **方法面真机普查**：`node scripts/probe-app-server-methods.cjs`（隔离全新空 home、cwd 在仓外、0.177.4）→ 170 个快照方法：
   `OK 62 / IMPLEMENTED 86 / UNDETERMINED 13 / SKIPPED 5 / NOT_IMPLEMENTED 4` —— 与 round-159 在 0.162.1 上的基线**逐档相同**；未实现四项仍是 `thread/items/list`、`thread/prediction/request`、`thread/searchOccurrences`、`thread/timeline/list`。`serverOnly = 24`、`snapshotOnly = 0`。
   - `ClientRequest` 联合 **170 → 194**（新增 24，无移除）；`ServerNotification` 联合 **84 → 88**（新增 4，无移除）。
4. **影响面分类**（对 `src/` 实际调用的 60 个方法逐个比对 Params/Response 字段）：
   - **编译期真破坏（2 类）**：
     1. `ThreadReadResponse` 新增**必填** `readState: ThreadReadState | null`，而 `thread/resume` 的响应结构上不含它却被同一批归一化函数复用（`ThreadResumeResponse` 不再可赋给 `ThreadReadResponse`，`threads.ts` 6 处 + `normalizers/v2.ts` 3 处报错）。
     2. `UserInput` 的 `audio` 变体从 `{ type:'audio', url }` 变成 `{ type:'audio' } & ({ url } | { fileId })`（与 image 对称）⇒ 旧代码只认 `url`，**带 `fileId` 的语音会落进 `rawBlocks`**（UI 无渲染分支）而在历史里静默消失；TS 也直接报 3 处 `Property 'url' does not exist`。
   - **仅新增必填字段（旧服务端缺失无影响，生产代码零读取，grep 证实）**：`Turn.clientTurnId`、`Thread.attachedToThreadId`、`Thread.daybreakProgramPropagationEnrolled`、`agentMessage.moderation`、`mcpToolCall.environmentId` —— 只打到测试夹具。
   - **纯类型改名/放宽（线兼容）**：`thread/turns/list` 的 `data` 元素 `Turn` → `ThreadTurnsListTurn`（超集，仅多 `clientTurnId`/`metadata`）；`ThreadReadResponse` 多 `readState`、`ThreadListResponse` 多 `readStates`。
   - **仅语义/描述变化（无需改代码）**：`thread/turns/list` 的 `itemsView: summary` 在 experimental 下可带元数据；`review/start` 的 detached `delivery` 标废弃（本仓恒传 `inline`）；`thread/realtime/start` 去掉 `voice` 入参（本仓 UI 从未传它）。
   - **零影响**：`thread/rollback` 早已移除、本仓已改走 `thread/revert`（round-106）；`currentTime/read` 本仓零引用。

## 三、修法

1. **快照重生成并镜像**（`scripts/regen-app-server-schemas.cjs --apply`）：写入 1493、删除 4（json 495 / ts 998）；`--check` → drift 0。`documentation/APP_SERVER_DOCUMENTATION.md` 跑 `regen-app-server-doc.cjs --apply` 同步派生区（1813 → 1998 行），并把顶部生成版本号 `0.162.1` → `0.177.4`；`--check` → drift 0。
2. **编译面修复**：
   - `src/api/normalizers/v2.ts`：新增 `export type ThreadPayload = { thread: Thread }`，把 `normalizeThreadMessagesV2` / `normalizeThreadTurnsRaw` / `normalizeThreadMessagesV2Progressive` / `readThreadInProgressFromResponse` / `readExternalSessionFromResponse` / `readActiveTurnIdFromResponse` 的入参从 `ThreadReadResponse` 收窄为 `ThreadPayload`（只读 `thread`，read / resume 两种响应都可传）。
   - `src/api/gateway/threads.ts`：`buildTurnIndexByTurnId` / `readThreadTurnStartIndex` 入参改 `Pick<ThreadReadResponse, 'thread'>`。
3. **audio `{ fileId }` 可见占位**（照抄 round-137 fileId 图片口径）：
   - `src/types/codex.ts`：`UiMessage` 新增 `audioAttachmentIds?: string[]`。
   - `src/api/normalizers/v2.ts`：`parseUserMessageContent` 区分 `audio` 的 `url`（→ `audioSources` 播放器）与 `fileId`（→ `audioAttachmentIds` 占位），并计入「有可渲染内容」。
   - `src/utils/messageContent.ts`：`audioAttachmentIds` 计入 `hasMessageBodyContent`。
   - `src/components/content/ThreadConversation.vue`：新增 🎵 占位 chip（`t('Audio attachment (preview unavailable)')`）；`src/composables/useUiLanguage.ts` 补 zhCN 表值「音频附件（无法预览）」。
4. **测试夹具补齐新必填字段**：`v2.test.ts`（15 处 `agentMessage.moderation`、3 处 `Turn.clientTurnId`、`mcpToolCall.environmentId`、Thread 新字段、`readState: null`）、`v2.chunkedPages.test.ts`、`v2.progressive.test.ts`（`buildTurn` / `buildResponse`）。
5. **契约定点**：`scripts/check-ui-contract.cjs` 的 round-138「audio 有可见面」断言随分支改形更新（原正则要求 `block.type === 'audio' && typeof block.url === 'string'`），并新增 round-194 断言「audio 的 fileId 形态走可见占位」（UI 契约 61 → **62** 条）。

## 四、验证

- `vue-tsc --noEmit`：0 错误（改前新快照下 34 条，其中生产代码 9 条）。
- 全量单测 **1128/1128 / 103 文件**（基线 1125/103，+3 例）：`v2.test.ts` 新增 audio-fileId 占位例 + 全变体列表补 `audio fileId`；`messageContent.test.ts` 新增 audioAttachmentIds 可见例；`useUiLanguage.test.ts` 新增译文例。
- `vite build` + `tsup`：0。
- 闸门：UI 契约 **62/62**；`check-session-log-memory` 0 整读；`check-md-links` 0 失效；`check-handover-desensitization` 0 违规；`regen-app-server-schemas --check` drift 0；`regen-app-server-doc --check` drift 0。
- 真机：0.177.4 上 170 方法枚举普查（§二-3），与 0.162.1 基线逐档一致。

## 五、诚实边界

1. **编译期类型现在描述 0.177.4，而线上仍可能跑 0.162.x**：新增的「必填」字段（`clientTurnId` / `moderation` / `environmentId` / `attachedToThreadId` / `daybreakProgramPropagationEnrolled` / `readState`）在旧服务端响应里缺失，但全仓生产代码**零处直接读取**它们（只经防御式归一化），因此不会崩；只是类型声明比旧服务端更严格。
2. **未接线的新协议面**：0.177.4 新增的 24 个方法（`thread/items/read`、`thread/memory/read`、`thread/guardianReview`、`accountSession/*`、`modelProvider/*` 等）与新增通知（`thread/readState/changed`、`thread/section/changed`、`thread/search/partial`、`thread/sample/textDelta`）**本仓未接入 UI**——属增量能力，不接不影响既有功能；通知分派是透传。
3. **`thread/items/list` 在 0.177.4 仍 NOT_IMPLEMENTED**（真机实测 `not supported yet`），本仓该 helper 仍未进入消息流水线（round-106 注记仍成立）。
4. **`startRealtimeSession` 的 `voice?: string` 参数**仍留在 TS 类型里但 0.177.4 的 `ThreadRealtimeStartParams` 已移除该字段；UI 调用点从未传 `voice`（只传 `threadId/outputModality/includeStartupContext`），故为死参数、未改；若未来要选音色需按新协议重查（新字段中有 `voiceSessionId` 等，不等于音色选择）。
5. **未做浏览器级端到端复跑**：本轮判定依据 = schema 对比 + 0.177.4 真机 170 方法普查 + `vue-tsc`/单测/双构建/各闸门；未起 0.177.4 的完整桥 + 浏览器刷新一条真线程。
6. **线上未部署**：本仓构建与线上 0.1.139 仍未发版对齐；本轮改动随下次发版生效（与 round-193 同批待发）。

## 六、提交清单

| 提交 | 内容 |
| --- | --- |
| `ea6e62e7` | 协议快照重生成（0.177.4）+ 文档版本/派生区 + `ThreadPayload` 入参放宽 + audio `{ fileId }` 可见占位 + 闸门 62 条 + 夹具/单测（round-194） |
| 本笔（文档提交） | round-194 轮次文档 + 总入口联动 + 台账 + 手测文档 |
| 本笔（闭环回填） | 总入口「Git 分支 / 最近提交」回填推送闭环（推送成功后落笔，随本笔推送） |
