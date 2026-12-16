# Round-192：v0.1.139 发版（round-189/190/191 三轮合并；tag / Release / 线上部署 已闭环，npm 待维护者上架）（2026-12-16）

> **起因：** 用户口径「**发版**」。按既定流程（round-186 §8）核对时发现一条过时记录：
> **0.1.138 其实早已发过** —— tag `v0.1.138`（对象 `f39b5d5f` → 提交 `d1df78a9`）、GitHub Release `0.1.138`
> （`2026-10-29T01:54:01Z`）、npm `0.1.138`（`2026-10-29T02:04:38Z` 上架，shasum `e8915c7a…`，54 文件 /
> unpacked 5,236,534 B），服务器也在 **2026-11-13 09:48** 部署了 0.1.138 的构建（mtime 为证，含
> `reconcileInProgressFromThreadGroups`，无 `rootTurnId` / `turnSummaryByThreadId`）。
> 交接文档里「0.1.138 已 bump 未发版 / 线上仍是 0.1.137」的记录**已过时**，本轮一并更正。
> ⇒ 本次新版本号取 **0.1.139**，内容 = `v0.1.138..HEAD` 的代码提交（round-189/190/191 + UI 契约断言同步）。

---

## 一、范围（`v0.1.138..HEAD`，代码 4 提交，`src/server/**` 无改动 ⇒ 共享桥版本 v7 不变）

| 提交 | 内容 |
| --- | --- |
| `814cab6e` | round-189 fix(render)：丢弃空白 agentMessage（`toUiMessages` trim 后为空丢弃；`readAgentMessageCompleted` 不进 live） |
| `6a0ef8f4` | round-190 fix(agent-note)：派生轮（`rootTurnId` ≠ 自身 turn id）首条注入 userMessage 判为代理注记 |
| `8f8d801f` | round-191 fix(stuck-thinking)：`turn/completed` 收口后陈旧 `thread/read` 快照不得重新点亮 Thinking |
| `6171e50e` | fix(ui-contract)：同步 round-190 注记判据断言（原正则失配导致契约 60/61） |

## 二、发版前闸门（本机 2026-12-16 16:13–16:16）

| 项 | 结果 |
| --- | --- |
| `vue-tsc --noEmit` | 0 |
| 全量单测 | **1123 / 1123（102 文件）** |
| `pnpm run build`（vite build + tsup） | 0 / 0（前端 `index-CRkgmRAO.js` 627.88 kB；CLI `dist-cli/index.js` 699.49 KB） |
| UI 契约 | **61 / 61**（同步断言前为 60/61，见 §五） |
| `check-session-log-memory` | 61 个服务端源文件，0 处整读，4 处显式例外 |

**产物核对（字符串级）**：`dist/assets/index-CRkgmRAO.js` 含 `rootTurnId`（r190）、`turnSummaryByThreadId`（r191）、
`reconcileInProgressFromThreadGroups`（r186）；`dist/sw.js` 的 `BUILD_ID = '8870c7c6df'`（构建期指纹注入生效）。
（`staleInProgressAfterCompletedTurn` / `latestSnapshotTurnId` 为局部名，被压缩器改名，不出现属正常。）

## 三、bump / tag / Release

- bump `935f98d3 chore(release): bump 0.1.139`（仅 `package.json` 一行），已推送；
- annotated tag `v0.1.139`（对象 `be21f36c` → 提交 `935f98d3`）已推送（`ls-remote` 有）；
- Release **`0.1.139 — 空白气泡过滤 + 代理注记纠偏 + 陈旧 inProgress 快照修复`**，`--latest`，
  `publishedAt 2026-12-16T08:18:47Z`（北京 16:18:47），`gh release list` 已回读为 **Latest**。

## 四、npm 上架：维护者发布成功（`2026-12-16T08:46:54.097Z` ＝北京 16:46:54）

- **本机未代发**：`npm whoami --registry=https://registry.npmjs.org/` ⇒ `E401`；单点验 `~/.npmrc` 的
  `//registry.npmjs.org/:_authToken` 打 `/-/whoami` ⇒ `HTTP 401 {}`；pnpm `auth.ini` 无 `npmAuthToken`；
  `NPM_TOKEN`/`NODE_AUTH_TOKEN` 未设置 ⇒ 与 round-186 §8.3 同一堵墙，未试 `npm publish`。
- **维护者自行发布成功**（`npm publish --registry=https://registry.npmjs.org/`）。时间线备注：本轮在
  16:43–16:46:42 多次带 `no-cache` 复查（dist-tags / 版本端点 / 多前端 npmjs·yarn·unpkg·npmmirror）均 404/0.1.138，
  最后一次查询比发布时刻早 **12 秒** ⇒ 当时截图为「2 minutes ago / Published」属正常传播；16:49:41 复读全部可见。
- **三项核对（16:49–16:50，全部通过）**：

  | 检查 | 结果 |
  | --- | --- |
  | `dist-tags.latest` | **`0.1.139`** ✅ |
  | 版本端点 `/codex-mobile-re/0.1.139` | `HTTP 200` ✅ |
  | tarball 大小 / 复算 sha1 | 1,679,247 B / **`524a88a6e25bcff6081a77c8eac3213187a0aa0f`**，与 `dist.shasum` 逐位一致 ✅ |
  | tarball 复算 sha512 | `sha512-B21ACpxy…X3yw==`，与 `dist.integrity` 一致 ✅ |
  | 包规模 | 54 文件 / unpacked **5,237,157 B**；`time["0.1.139"]` = `2026-12-16T08:46:54.097Z` |

- **内容级核对（不只看哈希）**：解包 54 个文件与本地产物逐文件比 sha1 ⇒ **53 个完全相同**，唯一差异是
  `package.json`（npm 发布期重写：去掉 `packageManager` / `prepublishOnly`，与 round-186 结论一致，属正常）。
  包内 `dist/assets/index-BwtXCecI.js` 内嵌 `0.1.139` ×2，含 `turnSummaryByThreadId`×2、`rootTurnId`×2、
  `reconcileInProgressFromThreadGroups`×2；`dist/sw.js` 的 `BUILD_ID = '0f1209116d'`；`dist-cli/index.js` 含
  `attachWebSocketHeartbeat`×2、`createReadStream`×12。
- **注意**：`prepublishOnly` 会在发布时重跑 `pnpm run build` ⇒ 本地 `dist`/`dist-cli` 被重建（16:41），产物指纹与
  16:16 构建不同（`index-CRkgmRAO.js` → `index-BwtXCecI.js`，`BUILD_ID 8870c7c6df` → `0f1209116d`）——这直接引出 §六-3 的重部署。

## 五、顺带修复：UI 契约脚本失配（`6171e50e`）

发版闸门 `check-ui-contract.cjs` 报 **60/61**：round-140 条目仍是旧正则
（`if (indexAmongUserMessages <= 0) return false` + `isInjectedUserMessage(message, userMessageOrdinal)`），
而 round-190 有意把 `isInjectedUserMessage` 改成「clientId 非空放行，否则轮内非首条 || 派生轮」并传第三参 `isDerivedTurn`。
本轮同步正则，并新增 `派生轮判据`（`rootTurnId` 读取 + `isDerivedTurn` 计算）断言 ⇒ **61/61**。

## 六、线上部署（root@1.15.149.204，首发 16:19:31 CST → **重部署 16:51:43 CST**）

**首发**（16:19:31 CST）：本地 `tar -czf tmp/deploy-0.1.139.tar.gz dist dist-cli package.json`（1.6MB，sha256 `bb3c024d…`，
传后核对一致）→ 上传 `/root/deploy-0.1.139.tar.gz` → 服务器解压 `/tmp/deploy-0.1.139` → 删旧 `dist/` `dist-cli/` →
`cp -a` 新目录 + `package.json` → `chmod +x dist-cli/index.js` → `systemctl restart codexapp`。

**重部署**（16:51:43 CST，起因见 §六-3）：用 **npm 0.1.139 tarball 解包出的 `dist` / `dist-cli` / `package.json`**
（`tmp/deploy-0.1.139-npm.tar.gz`，sha256 `3be464dd…`，传后核对一致）同样替换并重启。**最终线上 = npm 0.1.139 包内产物。**

**⚠️ 本轮踩到的坑（下次部署先看）**：

1. **包目录是 pnpm 符号链接**：`/root/.local/share/pnpm/bin/global/5/node_modules/codex-mobile-re` →
   `../.pnpm/codex-mobile-re@0.1.138/node_modules/codex-mobile-re`（`readlink -f` 才是真实目录）。
   因此 `tar -C … codex-mobile-re` 备份**只打了 150 字节的符号链接**（无内容），**不能当回滚源**；
   回滚源用 npm 上的 `0.1.138` tarball（shasum `e8915c7a…`）手工解包覆盖，或恢复链接目标后续版。
   替换本身沿符号链接写入目标目录，**功能上成功**；链接目录名仍叫 `codex-mobile-re@0.1.138`（仅名字滞后，不影响运行）。
2. **属主变 Windows uid**：`cp -a` 保留了本机 tar 的 uid/gid（`197609:197609`）；已 `chown -R root:root` + `chmod +x` 修正
   （重部署时先在 `/tmp` `chown -R root:root` 再 `cp -a`）。
3. **构建必须在 bump 之后**：首发用的 16:16 构建是在 bump（`package.json` 0.1.138→0.1.139）**之前**打的 ⇒ 前端 bundle
   内嵌版本串仍是 **`0.1.138`**（`grep` 线上 `index-CRkgmRAO.js` 得 `0.1.138` ×2），而 `package.json`/横幅是 0.1.139
   —— 正是 round-185/187 记过的「版本号与代码不符」。npm 发布时 `prepublishOnly` 在 16:41 自动重建，产物变为
   `index-BwtXCecI.js` / `BUILD_ID 0f1209116d` / 内嵌 `0.1.139`；发现后按 §六-重部署用 npm 包对齐。
   **教训：发版顺序＝先 bump 再构建、再部署；部署后用「bundle 内嵌版本串」交叉核对，不只看 `package.json`。**

**最终线上核验（重部署后，字符串级 + 哈希级）**：

| 检查 | 值 |
| --- | --- |
| 启动横幅 / `package.json` / 日志 `Version:` | **0.1.139** ✅（16:51:44 启动日志） |
| 前端 chunk / 内嵌版本串 | `dist/assets/index-BwtXCecI.js`，内嵌 `0.1.139` ×2（与 npm 包一致）✅ |
| `dist/sw.js` 的 `BUILD_ID` | **`0f1209116d`**（与 npm 包一致）✅ |
| 标记串计数 | `turnSummaryByThreadId`=2、`rootTurnId`=2、`reconcileInProgressFromThreadGroups`=2 ✅ |
| 关键文件 sha1（与 npm 包逐位对比） | `index-BwtXCecI.js` `f609baf7…`、`sw.js` `9a3b6a0b…`、`index.html` `b838a271…`、`dist-cli/index.js` `15f195a3…`、`package.json` `8d918029…` —— **5/5 相同** ✅ |
| 服务状态 | `active (running)`、`NRestarts=0`、`ExecMainStartTimestamp` **2026-12-16 16:51:43 CST** ✅ |
| 日志 / 错误 | 重启后无 FATAL / heap limit / core-dump（计数 0）✅ |
| 本机端点 | `GET /` 200、`GET /codex-api/server-requests/pending` 200、`GET /sw.js` → `BUILD_ID 0f1209116d` ✅ |
| 进程内存 | RSS ≈ 583MB（重部署后 ~1 分钟读数） |
| 公网 | `https://codex.arderpanada.top/` 无凭据 **401** —— nginx `auth_basic "Codex Access"` 正常行为，非服务异常 |

## 七、诚实边界

1. **npm 已上架（§四）**：`latest` = `0.1.139`、shasum `524a88a6…`、54 文件 / unpacked 5,237,157 B；
   线上最终产物与 npm 包逐文件一致（§六）。若再发版，注意 `prepublishOnly` 会重建本地 `dist`，构建必须先于/同一于 bump。
2. **线上目录名滞后**：符号链接与 `.pnpm` 目录名仍为 `codex-mobile-re@0.1.138`；`package.json`/横幅/产物是 0.1.139。
3. **首发备份 150 字节无效**（§六-1）：回滚需用 npm `0.1.138` tarball（shasum `e8915c7a…`）；服务器上另有
   `/root/deploy-0.1.139.tar.gz`、`/root/deploy-0.1.139-npm.tar.gz` 与解包目录 `/tmp/deploy-0.1.139*`。
4. **0.1.138 的旧记录更正**：`v0.1.138` 实际已发版/上架/部署（见文首）；台账 #16「0.1.138 已 bump 未发版」已改判已闭环。
5. **未做浏览器端到端复跑**：本轮只做到构建产物字符串/哈希与端点/进程级核验；round-189/190/191 的功能验证见各自轮次文档
   （单测 + 反跑；round-190 另有线上真实响应回归）。
6. 每次页面刷新 `PUT /codex-api/thread-turn-durations` 千余次的独立异常（round-191 §四-4 / 台账 #22）仍未修。

## 八、提交清单

| 提交 | 内容 |
| --- | --- |
| `6171e50e` | fix(ui-contract): 同步 round-190 注记判据断言（+派生轮判据），契约 61/61 |
| `935f98d3` | chore(release): bump 0.1.139（仅 `package.json`） |
| tag `v0.1.139` | annotated（对象 `be21f36c` → `935f98d3`），已推送 |
