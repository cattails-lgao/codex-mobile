# Round-195：v0.1.140 发版（round-193 + round-194 合并；tag / Release / 线上部署 / npm 上架 已闭环）（2026-12-16）

> **起因：** 用户口径「**发版**」。上一版 `v0.1.139`（round-192）之后累积两轮代码：round-193（#22 刷新 PUT 风暴根治，`3bfc4319`）与 round-194（适配 codex-cli 0.177.4，`ea6e62e7`）。本次版本号取 **0.1.140**，内容 = `v0.1.139..58f39e3d` 的代码提交。

---

## 一、范围（`v0.1.139..58f39e3d`）

| 提交 | 内容 |
| --- | --- |
| `3bfc4319` | round-193 fix(turn-durations)：前端批量镜像 PUT + 桥层轮耗时读改写串行化（`withTurnDurationsLock` + `PUT { entries }`） |
| `ea6e62e7` | round-194 feat(protocol)：app-server 快照升级到 codex-cli 0.177.4（json 447→495 / ts 888→998）+ `ThreadPayload` 入参放宽 + `audio { fileId }` 可见占位 + UI 契约 62 条 |
| `58f39e3d` | chore(release)：bump 0.1.140（仅 `package.json`） |

（另有 round-193/194 文档提交 `6918e728`、`7202ba71`、`141ec357`、`fb65f01f`，不含代码改动。）

## 二、发版前闸门（本机 2026-12-16 20:11–20:12，bump 之后）

| 项 | 结果 |
| --- | --- |
| `vue-tsc --noEmit` | 0 |
| 全量单测 | **1128 / 1128（103 文件）** |
| `vite build` | 0 — `dist/assets/index-BTQE_OYw.js`，内嵌 `0.1.140` ×2；`dist/sw.js` `BUILD_ID = '13df45c698'` |
| `tsup` | 0 — `dist-cli/index.js` 700.82 KB，含 `withTurnDurationsLock` / `persistThreadTurnDurations` ×4 |
| UI 契约 | **62 / 62** |
| `check-session-log-memory` | 61 个服务端源文件，0 处整读，4 处显式例外 |
| `check-md-links` / `check-handover-desensitization` | 0 失效 / 0 违规 |
| `regen-app-server-schemas --check` / `regen-app-server-doc --check` | drift 0 / drift 0 |

## 三、bump / tag / Release

- bump `58f39e3d chore(release): bump 0.1.140`（仅 `package.json` 一行），已推送；
- annotated tag `v0.1.140`（对象 `a6e26422` → 提交 `58f39e3d`）已推送（`ls-remote` 有）；
- Release **`0.1.140 — 刷新 PUT 风暴根治 + 适配 codex-cli 0.177.4`**，`--latest`，`publishedAt 2026-12-16T12:13:02Z`（北京 20:13:02），`gh release list` 已回读为 **Latest**。

## 四、线上部署（root@1.15.149.204，20:13:36 CST）

1. 本地 `tar -czf tmp/deploy-0.1.140.tar.gz dist dist-cli package.json`（1.6 MB，sha256 `bcfb7a3f…`）→ `scp` 至 `/root/deploy-0.1.140.tar.gz`，服务器复算 sha256 一致。
2. 服务器先在**真实目录**（`readlink -f` 解析 pnpm 符号链接：`/root/.local/share/pnpm/bin/global/5/.pnpm/codex-mobile-re@0.1.138/node_modules/codex-mobile-re`）对旧 `dist` / `dist-cli` / `package.json` 做**有效备份** `/root/backup-codexapp-0.1.139.tar.gz`（吸取 round-192「打到 150B 符号链接」的教训）。
3. 解包 `/tmp/deploy-0.1.140` → `chown -R root:root` → 替换 `dist` / `dist-cli` / `package.json` → `chown -R root:root` + `chmod +x dist-cli/index.js` → `systemctl restart codexapp`。
4. 部署前 `df`：40G 盘 36G 已用（**90%**，可用 4.4G）；部署后同为 90%。

**线上核验（部署后即时）**：

| 检查 | 值 |
| --- | --- |
| 服务状态 | `active (running)`、`NRestarts=0`、`ExecMainStartTimestamp` **2026-12-16 20:13:36 CST** ✅ |
| 启动日志 / 横幅 | `Version: 0.1.140` ✅ |
| `package.json` | `0.1.140` ✅ |
| 前端 chunk / 内嵌版本串 | `index-BTQE_OYw.js`，`0.1.140` ×2；`audioAttachmentIds` ×6 ✅ |
| `dist/sw.js` `BUILD_ID` | `13df45c698` ✅ |
| `dist-cli/index.js` | 含 `withTurnDurationsLock` / `persistThreadTurnDurations` ×4（round-193 修复已上线）✅ |
| 重启后错误 | `FATAL` / `heap limit` / `core-dump` 计数 **0** ✅ |
| 本机端点 | `GET /` 200、`GET /sw.js` 200（BUILD_ID 一致）、`GET /codex-api/server-requests/pending` 200 ✅ |
| 进程内存 | RSS ≈ 394.6 MB（重启后 ~1 分钟） |

## 五、npm 上架：维护者已发布，注册表侧核对闭环（2026-12-16T12:40:14.951Z）

- 用户口径「我已经publish，可能有延迟」：20:37–20:39 轮询版本端点均 404；**20:40:18 起 `/codex-mobile-re/0.1.140` 返回 200**；`packument` 的 `dist-tags.latest` 同步为 `0.1.140`，`time['0.1.140']` = `2026-12-16T12:40:14.951Z`（北京 20:40:14），`_npmUser` = `lgao7779`（发布传播约 4 分钟）。本机 npm 凭据仍 `E401`，本轮全部为 registry 只读核对。
- 元数据：`dist.shasum` = **`bca1ed31e61102164caa22348712aed87948bb66`**；tarball 1,679,856 B 复算 sha1 **逐位一致**、sha512（base64）与 `dist.integrity` **逐位一致**；`fileCount` = **54**、`unpackedSize` = **5,240,145 B**。
- 内容级：解包与本地（20:34 `prepublishOnly` 重建的产物）逐文件 sha1 对比 —— **53/54 相同**，唯一差异 `package.json` 被 npm 发布期重写（去掉 `packageManager` / `prepublishOnly`，属正常）；包内 `index-BTQE_OYw.js` 内嵌 `0.1.140`×2、`audioAttachmentIds`×6，`dist/sw.js` `BUILD_ID = 13df45c698`，`dist-cli/index.js` 锁串行化修复命中 4 处（20:34 重建产物与 20:12 构建同指纹）。
- 线上对齐：`readlink -f` 真实目录下 `dist` + `dist-cli` 共 49 个文件 sha1 与 npm 包 **49/49 相同**（唯一差异：线上 `package.json` 是本地版含 `packageManager`，对运行无影响）⇒ **无需重部署**；`systemctl is-active codexapp` = `active`。

## 六、诚实边界

1. **线上已部署 0.1.140**（§四），线上不再是 0.1.139；round-193 与 round-194 的改动随本次部署生效。
2. **round-193 的线上闭环复测未在本轮做**：需页面刷新一次后确认服务端 `.codex-global-state.json` 的 `thread-turn-durations` 补齐（约 1377 条），**再次刷新 `PUT /codex-api/thread-turn-durations` 应为 0**（仅新完成轮次各 1 次批量 PUT）。本轮只做了部署级核验（版本串 / 产物 / 端点 / 进程）。
3. **npm 已上架 0.1.140**（维护者 20:40:14 发布，见 §五）；本机 npm 凭据仍 E401，本轮核对为 registry 只读；线上 `package.json` 仍是本地版（含 `packageManager`），未用 npm 重写版替换（无运行影响）。
4. **pnpm 目录名仍滞后**：符号链接与 `.pnpm` 目录名仍是 `codex-mobile-re@0.1.138`（内容/`package.json` 为 0.1.140）。
5. **回滚源**：真实目录备份 `/root/backup-codexapp-0.1.139.tar.gz`（服务器上，解包到真实目录可回退 0.1.139），另可用 npm `0.1.139` tarball。
6. **未做浏览器级端到端复跑**：本轮只做构建/产物/端点/进程级核验。

## 七、提交清单

| 提交 | 内容 |
| --- | --- |
| `58f39e3d` | chore(release): bump 0.1.140（仅 `package.json`） |
| tag `v0.1.140` | annotated（对象 `a6e26422` → `58f39e3d`），已推送 |
| `615e10fb` | round-195 轮次文档 + 总入口联动（快照表 / 历轮索引 / 台账 #22 改判 + #24 / 页脚）+ `commit-history` |
| 本笔（闭环回填） | 总入口「Git 分支 / 最近提交」回填 `615e10fb` 并推送（随本笔推送成功） |
| 本笔（npm 上架补记） | §五 / §六 更新为已上架事实 + 总入口 npm `latest` 行 + 台账 #24 闭环 + `commit-history` 补记 |
