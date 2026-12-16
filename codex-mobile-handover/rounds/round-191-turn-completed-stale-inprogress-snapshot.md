# Round-191：`turn/completed` 已收口，却被随后的陈旧 `thread/read` 快照重新点亮成 Thinking（2026-12-16）

> **背景：** 用户报同一线上线程 `01a249d5-cb25-7b92-931c-b58695b640da`（round-186/round-190 同线程）：
> 「**还是同一个线程，明明轮次已经结束，但是还是显示 thinking，比如我发的『裁决完成了吗？』**」，
> 随后补充「**还有一个信息，刷新后就正常了，不是thinking了**」。
> —— 「刷新即恢复」把根因再次钉在**客户端内存态**，但这次的现场与 round-186（通知丢失）不同。

---

## 一、取证（SSH `root@1.15.149.204` + 线上 nginx 日志）

### 1.1 服务端状态正常（排除僵尸 turn / 索引写坏）

- `thread/read {includeTurns:false}`：`status: {"type":"idle"}`、`updatedAt:1797404651`、`recencyAt:1797404629`、
  `originator:"codex-web-local"`、`source:"vscode"`、`canAcceptDirectInput:true`、**无 `externalSession` 字段**
  （排除 round-184 那条 `externalSessionTracker` 路径）。
- `thread/read {includeTurns:true}`：10 turns **全部 `completed`**、`error=false`、`thread.status` idle；
  `01a27daa-…`（rootTurnId 自身，1797404629→1797404651）即「裁决完成了吗？」那一轮。
- 同线程 `01a27d74`/`01a27d71`（rootTurnId = `01a27d41-…`）是 round-190 判过注记的派生轮；无关本轮。
- `thread/turns/list {limit:30, asc}`：30 turns 全 completed。
- rollout `session_meta`：`originator:"codex-web-local"`、`source:"vscode"` ⇒ 非外部源会话。

### 1.2 nginx 精确时间线（用户 `39.144.137.27 - lgao`，Windows Edge，`codex.arderpanada.top`）

| 时刻（北京） | 请求 | 判读 |
| --- | --- | --- |
| 15:03:49 | `POST /codex-api/rpc 200 241` + queue-state | 发「裁决完成了吗？」（`turn/start`） |
| 15:03:59 | rpc 348082 | 进行中刷新 |
| 15:04:11 | **`PUT /codex-api/thread-turn-durations 200 11`（仅 1 次）** | **`turn/completed` 已被客户端收到并收口**：`rememberTurnDuration` 写入该轮耗时、轮摘要落 `{turnId, durationMs}` |
| 15:04:15 | rpc **349891**（大响应） | `thread/read` 全量重拉（`turn/completed` 把该线程放进待刷新集合 ⇒ `loadMessages` 走 `force`） |
| 15:04:22 | rpc 15575 + rpc **349891** | 又一次 `thread/read` 全量重拉 |
| 15:04:23 → 15:11:10 | **无任何请求** | 列表未刷新、无对账机会；Thinking 常驻 |
| 15:11:10 | `GET /`（页面刷新）+ `/codex-api/events` + assets | 用户刷新页面 |
| 15:11:19 起 | rpc 15575、352753、15、24180、165、15517 … | 刷新后 `thread/read` 返回 idle ⇒ 恢复正常 |

- `journalctl -u codexapp --since '15:03' --until '15:12'`：**No entries**（服务端无日志可补证）。
- `GET /codex-api/thread-turn-durations`：sidecar 仅 1 个线程 2 条条目 ⇒ 15:04:11 的那次 PUT 确为真实收口，
  不是误判。

### 1.3 根因：陈旧 `thread/read` 快照把已收口的线程「重新点亮」

`useDesktopMessageHistoryLoading.ts#loadMessages` 末尾无条件用快照覆盖本地态：

```ts
deps.setThreadInProgress(threadId, detail.inProgress)
```

- `inProgressById` 由 `turn/completed` 清成 `false`（`finishTurnForThread`），之后 `loadMessages`
  被 `turn/completed` 触发的 `pendingThreadMessageRefresh` 驱动再跑一遍；
- 这一瞬服务端 `thread/read` 仍答 `inProgress: true`（`thread/status` 与 turn 列表在服务端并不同步）
  ⇒ `setThreadInProgress(threadId, true)` **把已收口的线程重新点亮**；
- round-186 的列表对账（`reconcileInProgressFromThreadGroups`）只在「线程列表刷新 · 快照时刻晚于本地开始时刻」
  时才会跑，而 15:04:15 之后到刷新前**没有任何列表请求** ⇒ 无人收场；
- `selectedLiveOverlay` 只看 `inProgressById[threadId] === true` ⇒ 右侧一直显示 Thinking；
- 刷新后进程内存态重建，`thread/read` 返回 idle ⇒ 自愈（与用户「刷新后就正常了」逐字吻合）。

**为什么 round-186 的 `reconcileInProgressFromThreadGroups` 没兜住**：它的竞态守卫
`inProgressStartedAtById.get(thread.id) < snapshotStartedAt` 模型是「快照早于本地开始」；
这里方向相反 —— 是**本地已收口、服务端快照滞后**，且列表压根没再拉。

## 二、修法（`8f8d801f`）

`src/composables/useDesktopMessageHistoryLoading.ts` + `src/composables/useDesktopState.ts`（注入 `turnSummaryByThreadId`）：

1. `MessageHistoryLoadingDeps` 新增 `turnSummaryByThreadId: Ref<Record<string, TurnSummaryState>>`。
   轮摘要**只在 `turn/completed` 写入、新轮开始时清空**（`turn/started` / 发送前 / 编辑重发都置 `null`）
   ⇒ 它天然就是「刚收口的轮次」的判据。
2. 新增 `latestSnapshotTurnId(turnIndexByTurnId, messages)`：取快照内 `index` 最大的 turnId
   （有界快照以轮次索引为准），索引缺失时退回末条消息的 `turnId`，都取不到返回 `''`。
3. `loadMessages` 中把快照解构改名为 `reportedInProgress` / `reportedActiveTurnId`，加守卫：

   ```ts
   const completedTurnId = deps.turnSummaryByThreadId.value[threadId]?.turnId ?? ''
   const snapshotTailTurnId = latestSnapshotTurnId(turnIndexByTurnId, nextMessages)
   const staleInProgressAfterCompletedTurn =
     reportedInProgress === true &&
     completedTurnId.length > 0 &&
     (reportedActiveTurnId === '' || reportedActiveTurnId === completedTurnId) &&
     (snapshotTailTurnId === '' || snapshotTailTurnId === completedTurnId)
   const inProgress = reportedInProgress === true && !staleInProgressAfterCompletedTurn
   const activeTurnId = inProgress ? reportedActiveTurnId : ''
   ```

   —— 即：**已收口的轮次之后，快照仍说 `inProgress=true`，且快照里没有任何「进行中的新轮次」**
   （`activeTurnId` 为空或仍是刚结束那一轮，且尾轮也是刚结束那一轮）⇒ 视为陈旧响应，不点亮。
4. `!inProgress` 时沿用原有 `clearCompletedTurnLiveState(threadId)` 等清理分支；新轮开始后
   `setTurnSummaryForThread(threadId, null)` ⇒ `completedTurnId` 为空 ⇒ 判据失效，不误伤真正在跑的新轮。

## 三、验证

- 新增 `src/composables/useDesktopMessageHistoryLoading.staleInProgress.test.ts`（4 例）：
  1. 收口后 `thread/read` 仍报 `inProgress=true` 且 `activeTurnId` 为空 ⇒ `setThreadInProgress(threadId, false)`；
  2. `activeTurnId === 刚结束轮次` ⇒ 仍判陈旧；
  3. 快照里有真正进行中的新轮次（`activeTurnId='turn-next'`、索引 1）⇒ 保持 `true`（不误伤）；
  4. 无收口记录（`turnSummaryByThreadId={}`）⇒ 维持原语义 `true`。
- **反跑**：把守卫临时改为 `(true || !staleInProgressAfterCompletedTurn)` ⇒ 2 例失败（`+true / -false`），
  恢复后全过。
- `npx vitest run` 目标两文件 **6/6**；全量 **1123/1123 / 102 文件**（基线 1119/101，+4 例 +1 文件）。
- `npx vue-tsc --noEmit`：EXIT=0。

## 四、诚实边界

1. **守住的是「已收口轮次」这一路**：守卫依赖 `turnSummaryByThreadId` 在内存中有值（`turn/completed`
   收到后才有）。**刷新后该记录不在**——但刷新本身会重新以 `thread/read` 的 idle 为准，现象已恢复；
   若服务端在刷新那一瞬仍答 `inProgress=true`，刷新也救不了（本轮线上 15:11 刷新后即为 idle）。
2. **`activeTurnId` 被陈旧快照覆盖**：若 `activeTurnId` 非空但等于刚结束轮次，守卫把 `activeTurnId`
   置空（与 `inProgress=false` 配套），丢失的是「已结束轮次的 activeTurnId」，不影响后续新轮
   （`turn/started` 会再写入）。
3. **服务端 `thread/read` 偶发回报 `inProgress=true` 的成因未查**：它发生在 `turn/completed` 后十几秒内，
   推测是 `thread/status` 与 turn 落盘/内存状态的先后差；本仓只做客户端兜底，未动桥层。
4. **1377 次 `PUT /codex-api/thread-turn-durations` 风暴是独立异常，本轮未修**：`15:11` 刷新分内
   PUT 1377 次（当天 `08:47` 689 次、`09:33` 725 次、`13:17` 1019 次同类），系 `loadThreadTurnDurationsIfNeeded`
   每次 bootstrap 触发的全量重发（round-77 增量镜像疑似被「更小的 state 覆盖 `mirroredTurnDurations`」导致
   重新全发）。与本次 Thinking 无关，另立台账条目待查。
5. **未做浏览器级复跑**：现场不可稳定复现（需服务端那一瞬返回 `inProgress=true`），判定在纯 composable 层，
   由 4 例单测 + 反跑覆盖；线上未部署（仍 0.1.137），随下次发版生效。

## 五、提交清单

| 提交 | 内容 |
| --- | --- |
| `8f8d801f` | fix(stuck-thinking): `turn/completed` 收口后的陈旧 inProgress 快照不得重新点亮 —— `turnSummaryByThreadId` 判据 + `latestSnapshotTurnId` + 4 例单测 |
