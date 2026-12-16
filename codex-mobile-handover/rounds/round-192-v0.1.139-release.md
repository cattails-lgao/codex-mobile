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

## 四、npm 上架：凭据 401，待维护者执行

- 本机 `npm whoami --registry=https://registry.npmjs.org/` ⇒ `E401`；
  单点验 `~/.npmrc` 的 `//registry.npmjs.org/:_authToken` 打 `/-/whoami` ⇒ **`HTTP 401 {}`**；
  pnpm `auth.ini` 无 `npmAuthToken`；`NPM_TOKEN`/`NODE_AUTH_TOKEN` 未设置。
  ⇒ 与 round-186 §8.3 同一堵墙（token 被收），**本轮不试 `npm publish`**（避免 `E409`/孤儿暂存）。
- **维护者执行**（必须显式 `--registry`，`~/.npmrc` 的 registry 是 npmmirror）：

  ```bash
  npm login --registry=https://registry.npmjs.org/
  npm publish --registry=https://registry.npmjs.org/   # 在仓库根，main 已含 0.1.139（prepublishOnly 会跑 pnpm run build）
  ```

- 上架后核对（沿用 round-186 §8.4 三项 + 两个缓存坑）：`dist-tags.latest` = `0.1.139`、版本端点 `/codex-mobile-re/0.1.139` 200、
  tarball 复算 sha1 与 `dist.shasum` 一致（**以 registry 为准**，本地 dry-run 因 `package.json` 发布期重写必不同）；
  第一次查可能 404，等 20s 带 `no-cache` 复测；tarball 直链加 `?cb=`。

## 五、顺带修复：UI 契约脚本失配（`6171e50e`）

发版闸门 `check-ui-contract.cjs` 报 **60/61**：round-140 条目仍是旧正则
（`if (indexAmongUserMessages <= 0) return false` + `isInjectedUserMessage(message, userMessageOrdinal)`），
而 round-190 有意把 `isInjectedUserMessage` 改成「clientId 非空放行，否则轮内非首条 || 派生轮」并传第三参 `isDerivedTurn`。
本轮同步正则，并新增 `派生轮判据`（`rootTurnId` 读取 + `isDerivedTurn` 计算）断言 ⇒ **61/61**。

## 六、线上部署（root@1.15.149.204，2026-12-16 16:19:31 CST）

步骤：本地 `tar -czf tmp/deploy-0.1.139.tar.gz dist dist-cli package.json`（1.6MB，sha256 `bb3c024d…`，传后核对一致）
→ 上传 `/root/deploy-0.1.139.tar.gz` → 服务器解压 `/tmp/deploy-0.1.139` → 删旧 `dist/` `dist-cli/` → `cp -a` 新目录 +
`package.json` → `chmod +x dist-cli/index.js` → `systemctl restart codexapp`。

**⚠️ 本轮踩到的坑（下次部署先看）**：

1. **包目录是 pnpm 符号链接**：`/root/.local/share/pnpm/bin/global/5/node_modules/codex-mobile-re` →
   `../.pnpm/codex-mobile-re@0.1.138/node_modules/codex-mobile-re`（`readlink -f` 才是真实目录）。
   因此 `tar -C … codex-mobile-re` 备份**只打了 150 字节的符号链接**（无内容），**不能当回滚源**；
   回滚源用 npm 上的 `0.1.138` tarball（shasum `e8915c7a…`）手工解包覆盖，或恢复链接目标后续版。
   替换本身沿符号链接写入目标目录，**功能上成功**；链接目录名仍叫 `codex-mobile-re@0.1.138`（仅名字滞后，不影响运行）。
2. **属主变 Windows uid**：`cp -a` 保留了本机 tar 的 uid/gid（`197609:197609`）；已 `chown -R root:root` + `chmod +x` 修正。

**线上核验（字符串级）**：

| 检查 | 值 |
| --- | --- |
| 启动横幅 / `package.json` / 日志 `Version:` | **0.1.139** ✅ |
| 前端 chunk | `dist/assets/index-CRkgmRAO.js`（与本地发版构建**同名**）✅ |
| `dist/sw.js` 的 `BUILD_ID` | **`8870c7c6df`**（与本地逐位一致）✅ |
| 标记串计数 | `turnSummaryByThreadId`=2、`rootTurnId`=2、`reconcileInProgressFromThreadGroups`=2 ✅ |
| 服务状态 | `active (running)`、`NRestarts=0`、`ExecMainStartTimestamp` **2026-12-16 16:19:31 CST** ✅ |
| 日志 | 重启后 15 行（启动横幅），无 FATAL / heap limit / Error ✅ |
| 本机端点 | `GET /` 200、`GET /codex-api/server-requests/pending` 200、`GET /sw.js` BUILD_ID 一致 ✅ |
| 进程内存 | RSS ≈ 701MB 持平（15s 内 701220 → 702784 KB）；上一进程累计峰值为 1.3G（3h32m CPU 后正常停止） |
| 公网 | `https://codex.arderpanada.top/` 无凭据 **401** —— nginx `auth_basic "Codex Access"` 正常行为，非服务异常 |

## 七、诚实边界

1. **npm 未上架**：`latest` 仍是 `0.1.138`，0.1.139 的 npm 上架由维护者 `npm login` 后执行（命令见 §四）。
   线上服务器已跑 0.1.139 构建（手动替换安装目录），**不等同于 npm 上架**；下次若重装服务器包（pnpm/npm 全局），
   会回到 registry 的 0.1.138 直到上架完成。
2. **线上目录名滞后**：符号链接与 `.pnpm` 目录名仍为 `codex-mobile-re@0.1.138`；`package.json`/横幅是 0.1.139。
3. **备份 150 字节无效**（§六-1）：回滚需用 npm `0.1.138` tarball；服务器上另有 `/root/deploy-0.1.139.tar.gz` 与
   `/tmp/deploy-0.1.139`。
4. **0.1.138 的旧记录更正**：`v0.1.138` 实际已发版/上架/部署（见文首）；台账 #16「0.1.138 已 bump 未发版」已改判已闭环。
5. **未做浏览器端到端复跑**：本轮只做到构建产物字符串与端点/进程级核验；round-189/190/191 的功能验证见各自轮次文档
   （单测 + 反跑；round-190 另有线上真实响应回归）。
6. 每次页面刷新 `PUT /codex-api/thread-turn-durations` 千余次的独立异常（round-191 §四-4 / 台账 #22）仍未修。

## 八、提交清单

| 提交 | 内容 |
| --- | --- |
| `6171e50e` | fix(ui-contract): 同步 round-190 注记判据断言（+派生轮判据），契约 61/61 |
| `935f98d3` | chore(release): bump 0.1.139（仅 `package.json`） |
| tag `v0.1.139` | annotated（对象 `be21f36c` → `935f98d3`），已推送 |
