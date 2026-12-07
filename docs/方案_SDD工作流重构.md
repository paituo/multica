# 方案：SDD 工作流按官方 Spec Kit 重构（v2）

> 状态：**已实施（2026-11-13 18:30），AC-1~AC-6 全 PASS**。实测结果见 §十。
> 依据：`docs\规范_SpecKit官方工具链.md`（`规范-7`）、`.specify\workflows\speckit\workflow.yml`（官方 gate 定义）、
> 本工作区 CLI 实测能力（2026-11-13）。

---

## 一、结论

现工作流 `SDD SpecKit`（`12823cec`，11 列）与官方语义有 5 处偏差，其中 **D1/D2 是实质缺陷**：
官方两道人工门禁（`review-spec` / `review-plan`，`on_reject: abort`）在现实现中**不存在**，规格与方案由智能体自审自过。
建议按本文 §三 的 **13 列方案**原地重构（同一 workflow ID，保留项目绑定）。

---

## 二、设计依据（均为实测/源码，非推测）

| 事实 | 来源 |
|---|---|
| 官方 gate：`review-spec`（specify 后）、`review-plan`（plan 后），`on_reject: abort` | `core_pack/workflows/speckit/workflow.yml`【源码】 |
| `handoff set --handler` 接受 `none / project_lead / creator / member / agent / squad` | `multica workflow handoff set --help`【实测】 |
| `workflow update --steps-file` **替换全部步骤**，支持 `--map old=new` 与 `--dry-run` | `--help`【实测】 |
| 状态键由名称 slug 化：`sdd-gate-plan 方案待批` → `sdd_gate_plan` | 探针工作流实测【实测】 |
| `category: started` 会被归一化为 `in_progress` | 5 个既有 `sdd_*` 状态【实测】 |
| 用 `issue-status create` 建状态会**同时塞进 Default 工作流**；用 `workflow` 的 `new_status` 不会 | 实测：探针后 Default 仍 7 步【实测】 |
| 项目 `61838b2c` 的 `lead_id` = `4c4032d2`（**SDD 队长，是智能体**） | `project get`【实测】 |
| 工作区人类成员仅 1 人：`b10d5b66`（刘岳，owner） | `workspace member list`【实测】 |
| 项目当前 `issue_count: 0` | `project get`【实测】 |

**推论（关键）**：门禁若挂 `project_lead`，会路由给队长这个智能体 → **自我放行**，等于没有门禁。
所以人工门禁必须显式指向人类成员，或先把项目 lead 改成人。

---

## 三、目标状态（推荐：13 列）

| # | status_key | 显示名 | 官方对应 | handler | next | back |
|---|---|---|---|---|---|---|
| 1 | `backlog` | Backlog | — | 无 | — | — |
| 2 | `todo` | Todo | — | 无 | — | — |
| 3 | `sdd_spec` | SDD-Spec 规格 | `specify`（+`clarify`） | 方案架构师 `a9a07a6e` | `sdd_gatespec` | — |
| 4 | `sdd_gatespec` | SDD-GateSpec 规格待批 | **gate review-spec（人审）** | 人 `b10d5b66` | `sdd_plan` | `sdd_spec` |
| 5 | `sdd_plan` | SDD-Plan 方案与任务 | `plan` + `checklist` + `tasks` | 方案架构师 | `sdd_gate_plan` | — |
| 6 | `sdd_gate_plan` | SDD-GatePlan 方案待批 | **gate review-plan（人审）** | 人 `b10d5b66` | `sdd_analyze` | `sdd_plan` |
| 7 | `sdd_analyze` | SDD-Analyze 一致性 | `analyze`（只读） | 方案审核官 `1e43f89a` | `sdd_build` | `sdd_plan` |
| 8 | `sdd_build` | SDD-Build 实现 | `implement` | 开发工程师 `a1e22a61` | `sdd_verify` | — |
| 9 | `sdd_verify` | SDD-Verify 验收与收口 | 三方验收 + `converge` | SDD 队长 `4c4032d2` | `in_review` | `sdd_build` |
| 10 | `in_review` | In Review | 人签收 | 无 | — | — |
| 11 | `blocked` | Blocked | — | 无 | — | — |
| 12 | `done` | Done | — | 无 | — | — |
| 13 | `cancelled` | Cancelled | — | 无 | — | — |

### 3.1 与现状的差异消除

| 差异 | 现状 | 目标 | 消除方式 |
|---|---|---|---|
| D1 spec 后无人工门禁 | `sdd_spec → sdd_plan` 直连 | 中间插入 `sdd_gatespec`（人） | 新增列 4 |
| D2 plan 后无人工门禁 | `sdd_plan → sdd_gate` 自审 | 中间插入 `sdd_gate_plan`（人） | 新增列 6 |
| D3 converge 位置错 | 塞在实现前 | 移到实现后（`sdd_verify` 内执行） | 改指令 |
| D4 checklist 顺序错 | 与 analyze 同列 | 并入 `plan` 阶段（官方：plan 之后） | 改指令 |
| D5 多出 sdd_verify | 独立列 | 保留，但明确为"我方扩展：验收+收口" | 改名与指令 |

### 3.2 为什么把 `plan`+`checklist`+`tasks` 合在列 5

这三步责任人相同（方案架构师）、顺序固定、中间无门禁；官方唯一插在中间的 gate 是 `review-plan`，
我们把 gate 放在"方案+任务都产出之后"更符合实际评审习惯（一次评审同时看 plan 与 tasks）。
**合列不改变顺序语义**，与 D3/D4 那两处"把后置步骤塞进前置阶段"性质不同。

### 3.3 备选：15 列全展开

把 `sdd_plan` 拆为 `sdd_plan`（plan+checklist）与 `sdd_tasks`（tasks），`sdd_verify` 拆为 `sdd_verify` + `sdd_converge`。
优点：与九命令一一对应，日后可单独停某阶段。代价：看板 15 列，操作步数更多，`gate` 位置变为 plan 之后 tasks 之前（与官方完全一致，但评审时看不到 tasks）。

---

## 四、人工门禁的两条落地路径

| 路径 | 做法 | 优点 | 代价 / 风险 |
|---|---|---|---|
| **G1（推荐）改 lead 后挂 `project_lead`** | 先 `project update 61838b2c --lead b10d5b66`（人），gate handler 用 `project_lead` | 语义化，成员变更不用改工作流 | 项目卡片负责人从队长变成人；队长不再持有 lead |
| **G2 直接挂成员 `b10d5b66`** | gate handler = member `b10d5b66` | 不动项目 lead，改动最小 | 硬编码成员 ID，换人时要改工作流 |
| G3 挂 `none` 手动拖拽 | gate 列 handler=none，靠人手动拖 | 最简 | 无提醒、易遗忘；无法记录"谁放行" |

> 建议 **G2 起步**（改动最小、可回退），试点稳定后再评估是否升级 G1。
> 注意：`creator` 也指向人（issue 创建者），但试点期创建者可能不是评审人，不建议用。

---

## 五、各列 instructions（要点，写在 handoff 里）

| 列 | instructions 要点（实现时写入，不超 6 行/列） |
|---|---|
| `sdd_spec` | 读议题与现状，用 `speckit-specify` 产出 `specs/<id>/spec.md`；含 US/FR/AC 编号，AC 必须可判真假；歧义走 `speckit-clarify`（≤5 问，回填并标 `[Clarified]`）。**禁止**技术选型、工期估算。产出后置 `sdd_gatespec`，不自行推进。 |
| `sdd_gatespec` | 人审门禁。核对：AC 可判定、范围清晰、无技术方案泄漏。放行 → `sdd_plan`；驳回 → 回 `sdd_spec` 并写明驳回理由（对应官方 `on_reject: abort` 的终止语义：退回即停，不自动重跑）。 |
| `sdd_plan` | 用 `speckit-plan` 出 `plan.md`（含契约与集成点），用 `speckit-checklist` 出需求质量清单，用 `speckit-tasks` 出 `tasks.md`（每任务带改动路径 + 对应 AC + 并行标记）。**不改 spec 语义**。 |
| `sdd_gate_plan` | 人审门禁。核对：AC 覆盖矩阵无未解释缺口、任务可执行、复杂度有理由。放行 → `sdd_analyze`；驳回 → 回 `sdd_plan`。 |
| `sdd_analyze` | 用 `speckit-analyze` 只读校验 spec/plan/tasks 一致性，出报告并给结论（clean / 非 clean + 责任归属阶段）。**绝不改文件**。非 clean → 回 `sdd_plan`（或按归属回 spec）。 |
| `sdd_build` | 用 `speckit-implement` 按 tasks 逐项实现，每项完成即勾选并贴输出。不超范围重构、不改测试凑通过、不自行改设计。 |
| `sdd_verify` | 并行派 测试工程师 + 需求符合性 reviewer + 代码审查 reviewer；三方结论齐备后跑 `speckit-converge` 收口遗漏。可复现缺陷 > 多数票；未验证项单列。齐备 → `in_review`；有缺陷 → 回 `sdd_build`。 |

---

## 六、迁移与回滚

- **原地更新**：`workflow update 12823cec --steps-file <新步骤>` —— ID 不变，项目 `61838b2c` 绑定自动保留。
- **状态处理**：被移除的两列需映射（当前无 issue，`--map` 为空操作，仍显式给出以防万一）：
  `--map sdd_gate=sdd_analyze --map sdd_tasks=sdd_plan`
- **已就位的 4 个状态**（本次已创建并统一命名，键名不可变）：
  `sdd_gatespec`（SDD-GateSpec 规格待批）、`sdd_gate_plan`（SDD-GatePlan 方案待批）、
  `sdd_analyze`（SDD-Analyze 一致性）、`sdd_converge`（SDD-Converge 收口，13 列方案中暂不入列，留给 15 列备选）。
- **回滚**：`workflow update 12823cec --steps-file temp\backup_20261113\steps_v1.json`（改前快照）。

---

## 七、实施步骤（批准后执行）

1. `workflow get 12823cec --output json > temp\backup_20261113\workflow_12823cec.json`，并从其中导出 `steps_v1.json`。
2. 写 `temp\sdd_steps_v2.json`（13 列，含 handler/instructions/next/back）。
3. `workflow update 12823cec --steps-file temp\sdd_steps_v2.json --map sdd_gate=sdd_analyze --map sdd_tasks=sdd_plan --dry-run` → 看迁移计划。
4. 干跑无误后去掉 `--dry-run` 执行。
5. 回读校验（见 §八），全部通过才算完成。
6. 同步文档：`规范-7`、`AGENTS.md` 工作项、当日日志。

---

## 八、验收判据（可判定）

| 编号 | 判据 | 判定方式 |
|---|---|---|
| AC-1 | 步骤序列严格等于 §三 表 | `workflow get` 的 `steps[].status_key` 顺序比对 |
| AC-2 | 两道 gate handler 为成员 `b10d5b66`（G2）或 `project_lead` 且项目 lead 为 member（G1） | `agent`/`project` 回读 |
| AC-3 | `sdd_analyze`：next=`sdd_build`、back=`sdd_plan` | 回读 |
| AC-4 | `sdd_verify`：next=`in_review`、back=`sdd_build` | 回读 |
| AC-5 | Default 仍 7 步；项目 `61838b2c.workflow_id` 仍 `12823cec` | 回读 |
| AC-6 | 干跑输出无 issue 迁移（issue_count=0） | dry-run 输出 |

---

## 九、风险

| 编号 | 风险 | 缓解 |
|---|---|---|
| 风险-5 | 门禁挂错人（挂到智能体 = 自我放行） | 严格按 §四 G2；AC-2 强制校验 |
| 风险-6 | 13 列看板过长、拖动易错 | 若试点反馈差，降为"合列 + 用 checklist 卡门禁"；或切 15 列 |
| 风险-7 | instructions 过长被平台截断（未实测上限） | 实施时逐列回读比对长度；超限则改为指向技能名 |
| 风险-8 | 状态目录残留 `sdd_converge` 未被任何工作流使用 | 可接受（备选方案预留）；若确定不用则 `issue-status archive` |

---

## 十、实施结果（2026-11-13 18:30，全部实测）

### 10.1 执行记录

| 步 | 动作 | 结果 |
|---|---|---|
| 1 | `workflow get 12823cec --output json` 存档 | `temp\backup_20261113\workflow_12823cec.json`（5,940 B，11 列） |
| 1b | 导出可回滚步骤文件 | `temp\backup_20261113\steps_v1.json`（4,393 B，11 列，含 handler/instructions/next/back） |
| 2 | 写 13 列定义 | `temp\sdd_steps_v2.json`（13 列，UTF-8 无 BOM） |
| 3 | `--dry-run` | `affected_issues: 0`，`required: []`，`total_issues: 0` |
| 4 | 正式 `workflow update` | 同一 ID `12823cec`，`steps=13`，`project_ids` 仍为 `61838b2c` |
| 4b | 两道门禁挂人 | `handoff set --handler <user_id>`，`--instructions-file` 写入门禁判据 |
| 5 | AC 回读 | 见 10.2 |

### 10.2 验收结果

| 编号 | 判据 | 实测 | 结论 |
|---|---|---|---|
| AC-1 | 步骤序列 = §三 表 | `backlog,todo,sdd_spec,sdd_gatespec,sdd_plan,sdd_gate_plan,sdd_analyze,sdd_build,sdd_verify,in_review,blocked,done,cancelled` | **PASS** |
| AC-2 | 两道 gate handler 是人 | 均为 `member` / `b10d5b66-5c16-48f7-9788-8f523c3f2863` | **PASS** |
| AC-3 | `sdd_analyze` next/back | `sdd_build` / `sdd_plan` | **PASS** |
| AC-4 | `sdd_verify` next/back | `in_review` / `sdd_build` | **PASS** |
| AC-5 | 无副作用 | Default 仍 7 步；项目 `61838b2c.workflow_id=12823cec`、`issue_count=0` | **PASS** |
| AC-6 | 无 issue 迁移 | dry-run `affected_issues: 0` | **PASS** |

### 10.3 实施中发现的平台行为（本次新增知识）

1. **`handler=none` 的列，instructions 会被丢弃**：`workflow update --steps-file` 与 `workflow handoff set`
   都会把无 handler 步骤的指令落成 0 字。门禁列必须先有 handler，再用 `--instructions-file` 写指令。
2. **`--handler` 只认 `user_id`**：`workspace member list` 的 `id`（成员记录 id，`54f2069c`）会报
   `no member, agent, or squad found`；必须用同一响应里的 `user_id`（`b10d5b66`）。
3. **`sdd_verify` 原指令的协作方 ID 全是自部署旧值**（`1fe032f5` 测试 / `9579c527` 需求符合性 /
   `bf27da35` 代码审查 / `39be0727` 开发），在云端工作区不存在，fan-out 会失败。已改为云端值。

### 10.4 回滚方式

```
multica --profile desktop-api.multica.ai --workspace-id 086033f2-821f-42fc-b5f9-0e62c371631f `
  workflow update 12823cec --steps-file temp\backup_20261113\steps_v1.json
```
（回滚不影响 issue：当前 `issue_count=0`。）
