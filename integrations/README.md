# Litorbit MAL 只读适配层

本目录提供一个薄的、只读的 Multiagent_Loop（MAL）状态消费层，仅新增 5 个清单文件；不修改原生桌面 PoC（`2c1f9b4`）、视觉设计、`src/App.tsx`、合成 MAL 模拟器或任何真实数据。没有新增后端服务、调度器、审批、重试或写操作。

## 固定读取边界

`integrations/mal-readonly.cjs` 是唯一真实读取入口，只加载本地显式配置的 Multiagent_Loop 运行时中的固定模块，并核验 `src/core/paths.js` 导出的 `DATA_ROOT`：

- `src/viz/gui/control-queue.js` → `readControlQueue`
- `src/viz/gui/control-events.js` → `readRecentControlEvents`
- `src/viz/gui/control-run-summary.js` → `readRunSummaries`
- `src/viz/gui/control-task-log.js` → `readControlTaskLogs`（传入 `queue`、`events`、`runSummaries`）
- `src/viz/gui/control-status.js` → `readDynamicSlots`（传入上述四项及 `system: null`）

所有投影共享同一个 `now` 和现有 `DATA_ROOT`。不调用 `readControlStatus`（含网络探测），不启动子进程或任意命令，不读取原始日志或原始 JSONL，不接受任意模块路径。

首选固定运行时提交 `c2926806c9ecde99e08723674e4c1733743a1c46`（本机 `infra-351-merged-runtime`）；已验证可用后继 `14068cce2e4256dce3d8e6e0f0669a799caaf2bb`（仅额外提供 `build_observation` 动态槽字段）。其他提交默认拒绝，除非显式 `allowSuccessorRuntime`。

### 本地配置

- `LITORBIT_MAL_RUNTIME_ROOT`：Multiagent_Loop 运行时代码树根目录（必填，未配置时返回结构化 `OFFLINE/UNKNOWN`）。
- `CONTROLLER_LOOP_ROOT`：现有 `DATA_ROOT`，必须与固定 `paths.js` 的导出完全一致（不猜测默认路径）。
- `LITORBIT_MAL_RUNTIME_COMMIT`：可选，用于核验运行时提交。

也可向 `readMalSnapshot({ runtimeRoot, dataRoot, runtimeCommit })` 显式传入。调用方只收到白名单投影与 `source_refs`，不收到文件路径、凭据、命令或原始记录。

## 投影语义与限制

- `consistency: 'BEST_EFFORT'`、`source_version: null`、本地 `snapshot_id`：源逐文件读取，无跨文件事务快照或统一单调版本，因此**不声称原子性**；`snapshot_id` 仅标识本次本地投影。
- 120 秒新鲜阈值沿用源投影；`next_run` 仅在 `state === 'EVIDENCED'` 且为有效未来时间时投影，否则 `UNKNOWN`。
- `execution_evidence` 区分 `VERIFIED_ACTIVITY / NO_RECENT_EVIDENCE / UNKNOWN`。只有来自固定源（`minute-trace`、`run-summary` 等）且新鲜的明确执行观察（`GENERATING`、`TRACE_ACTIVITY_OBSERVED`、`TRACE_GROWTH_OBSERVED`、`ACTIVE_ACTIVITY_OBSERVED`、`AGENT_ACTIVE`、`WORKER_EXECUTING`）才计为 `VERIFIED_ACTIVITY`；`observed_activity.activity_kind` 标为 `CURRENT_EXECUTION`。注册、租约、`registered_target`、`build_invocation_recorded`、消息接收/处理（`RECIPIENT_RECEIVED/PROCESSED`）、提交/派发（`BUILD_SUBMITTED`、`PLAN_SUBMITTED`、`TASK_DISPATCHED`）、`LIVE_EVIDENCE`/新鲜度以及 `RUNNER_PHASE_TERMINAL` 等终态均**不是**当前 Worker 执行证据；终态只保留在 `history`，不得伪装为当前活动。
- `blocker` 仅在源事件明确记录时给出 `code`、`since`、`wait_duration_ms`、`needs_user`、`explicit_human_action`；缺失保持 `null`，不用最近刷新时间替代。
- `pause_state`（`EXPLICIT_PAUSED | NOT_PAUSED | UNKNOWN`）与 `connectivity`、`freshness` 正交：离线不等于暂停，暂停不等于离线。它是**全局控制暂停**状态，只有新鲜的 `scope: 'GLOBAL'` 明确暂停或恢复/未暂停证据才分别返回 `EXPLICIT_PAUSED` 或 `NOT_PAUSED`；无证据、仅过期暂停或仅任务级暂停/执行时一律 `UNKNOWN`。任务暂停不能冒充全局暂停，其他任务的执行也不能取消某任务或全局的暂停。
- `build_refusal` 是带时间的历史事件，仅在 `task_token` 与 `task_id` 同时精确匹配时绑定；`delivery` 与 `draft_ownership` 仍可为 `UNKNOWN`，invocation 文件存在不能证明执行或送达。同一绑定若有更晚的可信执行或终态证据，当前阶段取后者、拒绝标为 `HISTORICAL_SUPERSEDED` 并留在 `history`；不匹配任务的拒绝绝不合并。
- 输出有界：`maxRows: 25`、`maxSourceRefs: 6`、`maxHistory: 6`、`maxWarnings: 8`、`maxText: 96`；敏感模式与不可打印字符被清理。
- `reconcileMalSnapshots` / `applyMalReconciliation` 始终执行全量重读；仅在事件 ID 稳定且唯一时按 ID 去重（`STABLE_ID_DEDUPE`），否则降级 `DEDUP_UNAVAILABLE` 并做快照比较；缺失源版本标 `VERSION_UNAVAILABLE`，不推断可靠增量。断连保留最近已知快照并标 `STALE/OFFLINE`，不生成假事件。

`src/mal-live.ts` 为纯 TypeScript 视图模型转换层（`projectMalSnapshot`、`applyMalReconciliation`、`summarizeMalStatus`），与 CJS 投影结果保持同构并再次执行有界与脱敏；不触发任何命令、写入或视觉更新。

## 精确测试命令

在 `Litorbit` 项目根目录执行：

```powershell
npm test
npm run typecheck
node --test integrations/mal-readonly.test.cjs
```

`npm test` 运行既有 `src/tests/adapters.test.ts`、`src/tests/layout.test.ts` 以及新增 `src/tests/mal-live.test.ts`（全部合成数据）。`integrations/mal-readonly.test.cjs` 使用 `node:test`，除注入式合成投影外还包含一个真实入口验证用例：未显式配置 `LITORBIT_MAL_RUNTIME_ROOT` 与 `CONTROLLER_LOOP_ROOT` 时该用例 `SKIP`。

可选的真实只读入口验证（严禁写入或调用完整 `readControlStatus`）：

```powershell
$env:LITORBIT_MAL_RUNTIME_ROOT='<local Multiagent_Loop runtime root>'
$env:LITORBIT_MAL_RUNTIME_COMMIT='c2926806c9ecde99e08723674e4c1733743a1c46'
$env:CONTROLLER_LOOP_ROOT=(Resolve-Path -LiteralPath "$env:USERPROFILE\.cursor\controller-loop").Path
node -e "const m=require('./integrations/mal-readonly.cjs'); const s=m.readMalSnapshot({runtimeRoot:process.env.LITORBIT_MAL_RUNTIME_ROOT,dataRoot:process.env.CONTROLLER_LOOP_ROOT,runtimeCommit:process.env.LITORBIT_MAL_RUNTIME_COMMIT}); console.log(JSON.stringify({connectivity:s.connectivity,counts:s.counts,freshness:s.freshness,evidence:s.execution_evidence,pause:s.pause_state,warnings:s.warnings},null,2));"
node --test integrations/mal-readonly.test.cjs
```

## 已知观察与未决限制

- 控制器在 08:42 UTC 的有界观察为 60 条 STALE 队列、无新鲜 RUNNING、1 条任务绑定拒绝且无 invocation 记录；因此真实正常与真实阻塞样例均为 `UNKNOWN`，不得用历史或合成数据冒充。
- 实际运行时数据随时间变化；真实入口只报告当时可核对的有界计数、新鲜度与证据状态，不把投影行数当作全库总数。
- 本适配层仅提供数据投影与去重，不含桌面组件集成或视觉变更；桌面组件展示与视觉组合另待用户选定。
