# Round-193：单次刷新 1377 次 `PUT /codex-api/thread-turn-durations` 风暴根治（批量提交 + 桥层写串行化）（2026-12-16）

> **背景：** 用户口径「处理 #22」（接续 [round-191 §四-4](round-191-turn-completed-stale-inprogress-snapshot.md) 留档的独立异常）。round-191 取证时在线上 nginx 日志发现：`15:11` 页面刷新那一分钟内 **1377 次** `PUT /codex-api/thread-turn-durations`（当天另外三次刷新 `08:47` 689 / `09:33` 725 / `13:17` 1019，递增）。本轮把它当独立缺陷定位并修掉。

---

## 一、现象

- 线上 nginx 按分钟统计：每次刷新页面都会触发数百到上千次单条 `PUT /codex-api/thread-turn-durations`（`200 11` 字节响应）。
- 请求数逐次递增（689 → 725 → 1019 → 1377）；round-77 的「增量镜像」（`mirroredTurnDurations` 种子化后只发变化条目）本应让启动补写趋近 0 次，实际反而越来越多。

## 二、根因（实测确认）

1. **服务端存档几乎被清空**：SSH 读线上 `CODEX_HOME` 下的 `.codex-global-state.json`（2026-12-16 19:2x 实测）只有 **247 B**、`thread-turn-durations` 仅 **3 条**（线程 `01a249d5…` 2 条 + 线程 `01a271e5…` 1 条），文件 `mtime` 正是 `15:11`（刷新分钟）。
2. **客户端启动时把全部差额逐条并发 PUT**：`loadThreadTurnDurationsIfNeeded` 拉到 3 条存档后与本地 localStorage（数百~上千条，累积自历次会话）合并，`savePersistedTurnDurationMap` 对「本地有、存档没有」的每一条执行 `void persistThreadTurnDuration(...)` ⇒ 一次启动并发发出约 1377 条单条 PUT（浏览器同源并发连接排队，请求持续一分钟）。round-77 的增量镜像只保证「从服务端载入的条目不回写」；服务端丢失的条目它无能为力。
3. **桥层读改写无串行化 ⇒ 并发丢更新**：`mergeThreadTurnDuration` 每个 PUT 都「读整份 `.codex-global-state.json` → 改一条 → 写回整份」，没有锁也没有原子写。1377 条并发请求彼此读到旧快照后互相覆盖，最终落盘只剩最后写入者那 1~3 条 ⇒ **服务端存档永远追不上本地** ⇒ 下次刷新再次全量并发补写、再次被覆盖。形成自维持风暴。

## 三、修法（`3bfc4319`）

### 3.1 桥层（`src/server/bridge/threadPreferencesRoutes.ts`）

1. **进程内写串行化**：新增 `withTurnDurationsLock(task)`——模块级 promise 链，所有轮耗时的「读 → 改 → 写」入链顺序执行；`GET` 也经同一把锁排队，避免读到写一半前的旧值。
2. **批量合并入口**：`PUT /codex-api/thread-turn-durations` 新增 `{ entries: { threadId: { turnId: durationMs } } }` 形态（由 `normalizeThreadTurnDurations` 归一化后）在**同一把锁内、一次读盘、一次写盘**合并全部增量；旧单条 `{ threadId, turnId, durationMs }` 形态保留兼容，同样走锁（并抽出共享的 `applyTurnDurationToStore`，保持每线程 200 条上限与 ≤0 删除语义）。

### 3.2 前端（`src/api/gateway/misc.ts`、`src/composables/useDesktopStatePersistence.ts`）

1. `persistThreadTurnDuration(threadId, turnId, durationMs)` 改为 **`persistThreadTurnDurations(entries)`**：一次 `PUT { entries }` 提交整批增量（不再 N 条 `fetch` 并发）。
2. `savePersistedTurnDurationMap` 先把相对 `mirroredTurnDurations` 的新增/变化条目收进 `pending`（`线程 → 轮 → 耗时`），非空时只发**一次**批量请求，再 `seedMirroredTurnDurations(state)`。

### 3.3 设计取舍

- 没有给桥层引入外部互斥（文件锁）：桥是单进程 Node 服务，进程内 promise 链已足够串行化本路由的并发；跨路由（标题/置顶/思考存档共写同一 state 文件）的极低概率互相覆盖不在本轮范围（见 §五-3）。
- 没有新增「全量覆盖」接口：批量合并语义 + 锁使「第一次刷新提交差额、之后零 PUT」自然收敛，旧客户端仍可按单条协议工作。

## 四、验证

- 新增 `src/server/bridge/threadPreferencesTurnDurations.test.ts`（2 例，真实临时 `CODEX_HOME` 落盘）：
  1. 一次批量 PUT 写入 10 线程 × 20 轮，GET 逐条回读一致；
  2. **40 条并发单条 PUT + 1 条批量 PUT 并发**，全部落盘、逐条数值正确（无锁时必然丢更新的场景）。
- 更新 `src/composables/useDesktopStatePersistence.turn-durations.test.ts`（3 例）：种子化不回写；本轮差额合并为**单次**批量调用 `{ t1: { turn3 }, t2: { turn1 } }`；重复保存不再发。
- `useDesktopState.test.ts` 的 gateway mock 同步改为 `persistThreadTurnDurations`。
- `vue-tsc --noEmit` 0；全量单测 **1125/1125 / 103 文件**（基线 1123/102，+2 例 +1 文件）；`vite build` + `tsup` 0；UI 契约 61/61；`check-session-log-memory` 0 处整读；`check-md-links` 0；`regen-app-server-doc --check` drift 0；`check-handover-desensitization` 0 违规。

## 五、诚实边界

1. **线上未部署（仍 0.1.139）**，随下次发版生效。部署后复测口径：刷新一次页面后服务端 `.codex-global-state.json` 的 `thread-turn-durations` 应补齐到本地规模（约 1377 条），**下一次刷新 PUT 次数应为 0**（仅新完成轮次各触发 1 次批量 PUT）。
2. **首次补齐仍是一次较大的批量 PUT**（约 1377 条 ≈ 数十 KB 请求体，桥层 `readJsonBody` 无显式体积上限）；若该请求失败，下次刷新重试的仍是一批而非上千条并发，不再形成风暴。
3. **跨路由并发写同一 state 文件未纳入本锁**：`thread-titles` / `thread-pins` / `thread-reasoning` 等仍各自读改写整份 `.codex-global-state.json`；与本路由并发时理论上有低概率互相覆盖，但不属于本风暴成因、本轮未扩面。
4. **每线程 200 条上限的本地/服务端口径差异**：localStorage 载入上限无裁剪，合并时与桥层同样截到最近 200 条；若历史本地超出 200 条，首次同步只补差集，不保证两侧保留的 200 条完全一致（只影响极老轮次的耗时徽标，不影响正确性）。
5. **未做浏览器级复跑 / 未在线上压测**：修复判定在桥层临时文件集成测试与持久化层单测；线上闭环需随下次发版部署后按 §五-1 复测。

## 六、提交清单

| 提交 | 内容 |
| --- | --- |
| `3bfc4319` | fix(turn-durations): 前端批量镜像 PUT + 桥层轮耗时读改写串行化，新增桥层并发回归测试 2 例、更新持久化单测 3 例（round-193） |
| `6918e728` | docs(handover): round-193 根因/修复记录、总入口 5 处联动、台账 #22 改判 + 手测文档（已推送） |
| 本笔（闭环回填） | 快照「Git 分支 / 最近提交」回填推送闭环（推送成功后落笔，随本笔推送） |
