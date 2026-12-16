# Round-190：空闲线程被 `send_input` 另起新 turn —— 派生轮首条注入 userMessage 判为代理注记（2026-12-16）

> **背景：** 用户报线上线程 `01a249d5-cb25-7b92-931c-b58695b640da` 的一条消息
> 「CP6 Tier1 正式 QC 报告已写并回读，SHA-256 `b9e1e569…` ……请 MAIN 按授权登记当前阶段 FAIL 及报告。」
> 被渲染成**右侧用户气泡**，但用户明确「**这不是我发的**」。
> 该文本是子代理回报父线程（MAIN）的 QC 报告通知，非真人输入。

---

## 一、取证（SSH `root@1.15.149.204` + 线上 RPC）

### 1.1 溯源：子代理 `send_input` 投递

- 线上 rollout（`/root/.codex/sessions/2026/12/09/rollout-…_01a259f2….jsonl` 第 64683 行）：
  `response_item` → `payload.role:"user"`，`internal_chat_message_metadata_passthrough.provenance:{type:"user"}`、
  `content_item_kinds:["user.text"]`，turn `01a27d74-39f2-7c40-98f5-679449ef32a7`。
- 其 `turn_attribution`：`parent_turn_id: 01a27d5b-…`、`root_turn_id: 01a27d41-…`、`turn_trigger: null`。
- 源线程 `01a27d5b-7bf6-77a1-8ccc-49646eb8342a`（子代理，`parent_thread_id` = 父线程）rollout 第 547–550 行：
  `function_call` `multi_agent_v1.send_input`（`target: 01a249d5-…`，`message` 即该文本）→
  `CollabAgentToolCall{tool:'sendInput', sender_thread_id: 子代理, receiver_thread_ids:[父线程]}` →
  output `submission_id: 01a27d74-39f2-7c40-98f5-679449ef32a7`。

### 1.2 为什么它成了「轮内首条」：父线程当时空闲

`send_input` 到达时父线程 **idle**，app-server 不并入运行中的 turn，而是**另起一个新 turn** `01a27d74`，
把注入文本写成该轮**首条** `userMessage`。round-140 的判据 1 要求「轮内**非首条** && `clientId == null`」，
首条豁免（`indexAmongUserMessages <= 0 → false`）正好把它放行 ⇒ 渲染成右侧用户气泡。

### 1.3 可用的硬判据：`turn.rootTurnId`

`Turn.rootTurnId`（协议 schema：`ID of the first turn in the chain of work that led to this turn`；
旧历史 / `review/start` 响应可为 `null`）在线上 15 轮里泾渭分明：

| turn | rootTurnId | 首条 userMessage.clientId | 判定 |
| --- | --- | --- | --- |
| `01a27daa-…`「裁决完成了吗？」 | 自身 id | `15bb9937-…` | 真人 |
| `01a27d74-…`（问题轮） | `01a27d41-…` ≠ 自身 | `null` | **注入** |
| `01a27d71-…` | `01a27d41-…` ≠ 自身 | `null` | **注入** |
| `01a27d41-…`「继续下一步」 | 自身 id | `9b956fef-…` | 真人 |
| 其余 11 轮 | 自身 id | 非空 UUID | 真人 |

⇒ 「`rootTurnId` 非空且 ≠ 本 turn id（派生轮）+ `clientId == null`」可以接住首条注入，
且真人消息都带 `clientId`（round-140 已给 `turn/start`、`turn/steer` 补 `clientUserMessageId`），不会误伤。

## 二、修法（`6a0ef8f4`）

`src/api/normalizers/v2.ts`：

1. `normalizeThreadTurnsRaw` 读取 `turn.rootTurnId`，派生轮判定
   `isDerivedTurn = turnId !== undefined && rootTurnId.length > 0 && rootTurnId !== turnId`。
2. 新增第 4 条判据并入 `isInjectedUserMessage(message, index, isDerivedTurn = false)`：
   前缀命中 → 代理注记；`clientId` 非空 → 放行；否则 `轮内非首条 || 派生轮` 即注记。
   （对原三条判据逻辑等价，仅补派生轮首条这一路。）
3. 走 `normalizeThreadTurnsRaw` 的全量 / 渐进 / 分页归一化路径（`thread/read`、`resume`、
   revert 补水、上翻）一并生效；`isAgentNote` 下游渲染与分组逻辑无需改动。

## 三、验证

- `vue-tsc --noEmit`：EXIT=0。
- 单测：`v2.agentNote.test.ts` **8/8**（+3 例：派生轮首条 null → 注记；`rootTurnId == 自身 id`
  首条 null → 放行；派生轮首条带 clientId → 放行）；全量 **1119/1119 / 101 文件**。
- **线上真实响应回归**（临时用例，跑完即删）：拉取该线程 `thread/turns/list {limit:15, desc, full}`
  15 轮送入 `normalizeThreadMessagesV2` ⇒ userMessage 共 15 条，`isAgentNote === true` **恰好 2 条**
  （turn `01a27d74`、`01a27d71`），其余 13 条真人消息 `clientId` 全为非空 UUID。

## 四、诚实边界

1. **只修客户端渲染**：服务端把 `send_input` 物化成 `userMessage` 的行为未动；Codex Desktop / CLI
   读同一份数据仍按用户消息展示。
2. **旧数据无 `rootTurnId`**（`null` 或字段缺失）时仍按原豁免放行首条注入——需要服务端提供该字段才能区分。
3. **修复前保存的快照**：`thread-message-snapshot.v1` 里该条未带 `isAgentNote`，重开瞬间可能先画一次
   右侧气泡，RPC 返回 merge 后收敛（与 round-189 同类边界）。
4. **线上未部署**：修复在本地 `main`，线上（0.1.137）随下次发版生效；本轮未做浏览器级闸门复跑
   （判定在归一化层，单测 + 线上真实数据回归已覆盖）。

## 五、提交清单

| 提交 | 内容 |
| --- | --- |
| `6a0ef8f4` | fix(agent-note): 派生轮首条注入 userMessage 判为代理注记 —— `rootTurnId` 判据 + 3 例单测 |
