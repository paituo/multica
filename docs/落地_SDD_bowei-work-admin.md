# Spec Kit（SDD）在 bowei-work-admin 工作区的落地记录

> 执行时间：2026-11-13 ｜ 实例：云端 `https://api.multica.ai`（profile `desktop-api.multica.ai`）
> 工作区：`bowei-work-admin`（`086033f2-821f-42fc-b5f9-0e62c371631f`）
> 构建脚本：`temp\build_speckit_ws.py`（幂等，默认 dry-run，`--execute` 才写，`--phase` 可分阶段）

---

## 一、起点状态（构建前实测）

| 项 | 数量 | 明细 |
|---|---|---|
| 智能体 | 1 | 仅 `Mika` |
| 技能 | 0 | — |
| 小队 | 0 | — |
| 工作流 | 1 | `Default`（7 步，`c88f2ad4`），0 个项目在用 |
| 项目 | 0 | 工作区全空 |
| 运行时 | 2 | `Opencode (TST-liuyue)` `082fa880` 在线、`Trae (TST-liuyue)` `e9feff14` 在线 |

**结论**：这是一个干净工作区，全部资产需从零构建；与 `AI造价工作台` 那套互不共享（技能、角色、状态目录均按工作区隔离）。

---

## 二、构建结果（全部回读校验）

| 类别 | 数量 | 说明 |
|---|---|---|
| 技能 | **14** | `g-*` 7（scope=generic）+ `p-bowei-*` 4 + `p-speckit-*` 3（scope=project） |
| 智能体 | **7 新增** | 工作区共 8（含 `Mika`），7 个角色状态均 `idle` |
| 小队 | **2** | 规格小队（4 人）、交付小队（5 人），共用 leader `SDD 队长` |
| 工作流 | **1 新增** | `SDD SpecKit` `12823cec-c4a0-43a1-854e-0b71f8ff3db5`，11 列 |
| 自定义状态 | **5** | `sdd_spec` / `sdd_plan` / `sdd_gate` / `sdd_build` / `sdd_verify`，分类均 `in_progress` |
| 项目 | **1 新建** | `bowei-work-admin SDD 试点` `61838b2c`，已绑定 `SDD SpecKit`（`uses_default: False`） |

### 2.1 技能（14 条）

| 技能 | ID 前 8 位 | scope |
|---|---|---|
| `g-acceptance-criteria` | `4f3b28f9` | generic |
| `g-critical-review` | `9809ad18` | generic |
| `g-repo-forensics` | `cf73641f` | generic |
| `g-root-cause-tracing` | `38a057f1` | generic |
| `g-tdd` | `6821a97c` | generic |
| `g-testing-anti-patterns` | `668cffe3` | generic |
| `g-verification-before-completion` | `f2e3a2ea` | generic |
| `p-bowei-architecture` | `52fb6815` | project |
| `p-bowei-conventions` | `fb2fe29c` | project |
| `p-bowei-domain` | `ff0ac4b4` | project |
| `p-bowei-verify` | `be34b3c1` | project |
| `p-speckit-artifacts` | `d35d137f` | project |
| `p-speckit-gates` | `ca345a4a` | project |
| `p-speckit-handoff` | `dfd7984b` | project |

正文完整性抽查：`p-speckit-gates` 2,206 字符、`U+FFFD` 计数 0。

### 2.2 智能体（7 个）与技能绑定

| 角色 | ID | instructions 字符 | 技能数 |
|---|---|---|---|
| SDD 队长 | `4c4032d2-22ae-4afe-83ff-c61adfdaea1b` | 2,154 | 4 |
| 方案架构师 | `a9a07a6e-33ab-43cc-80cf-9778ea10c9ae` | 2,091 | 4 |
| 方案审核官 | `1e43f89a-5fe1-4381-934b-94bea7bd3721` | 2,266 | 5 |
| 开发工程师 | `a1e22a61-32ea-4889-a86f-b1f2e520784f` | 1,959 | 5 |
| 测试工程师 | `43b68e41-637c-40ed-ab3f-0c1eaf1fcb20` | 1,852 | 6 |
| 需求符合性 reviewer | `4cc6d887-bf71-4044-839d-04bb09df8990` | 1,516 | 5 |
| 代码审查 reviewer | `f89394e2-e61d-427b-aa6e-898ed69ecf14` | 1,338 | 5 |

全部绑同一运行时 `Opencode (TST-liuyue)` `082fa880`（该工作区 `Opencode` 的 ID，与 `AI造价工作台` 的 `c91153ef` **不同**，运行时 ID 是按工作区分配的），`max_concurrent_tasks=2`，`visibility=workspace`，instructions `U+FFFD` 计数全为 0。

### 2.3 小队

| 小队 | ID | Leader | 成员（含 leader 行） |
|---|---|---|---|
| SDD 规格小队 | `578d6e4a-1f1f-4ac1-8180-70087e2475d8` | SDD 队长 | 队长 + 方案架构师 + 方案审核官 + 需求符合性 reviewer = 4 |
| SDD 交付小队 | `dbc02354-1699-4c06-a152-8ba29175a3ed` | SDD 队长 | 队长 + 开发工程师 + 测试工程师 + 需求符合性 reviewer + 代码审查 reviewer = 5 |

### 2.4 工作流 `SDD SpecKit`（11 列）

| 列（status_key） | 显示名 | handler | next | back |
|---|---|---|---|---|
| `backlog` / `todo` / `in_review` / `blocked` / `done` / `cancelled` | 内置 | — | — | — |
| `sdd_spec` | SDD-Spec 规格 | 方案架构师 | `sdd_plan` | — |
| `sdd_plan` | SDD-Plan 方案 | 方案架构师 | `sdd_gate` | — |
| `sdd_gate` | SDD-Gate 门禁 | 方案审核官 | `sdd_build` | `sdd_spec` |
| `sdd_build` | SDD-Build 实现 | 开发工程师 | `sdd_verify` | — |
| `sdd_verify` | SDD-Verify 验收 | SDD 队长（run 内 fan-out 三方） | `in_review` | `sdd_build` |

各列 instructions 字符数：180 / 129 / 204 / 120 / 699（与源一致）。
`Default` 工作流回读仍为 7 步 `[backlog, todo, in_progress, in_review, blocked, done, cancelled]`，**未被污染**。

---

## 三、复用到的四条硬约束（已在前两次落地中实测确认，本轮直接沿用）

1. **自定义状态必须用 `new_status` 声明**，不能直接给 `status_key`；`key` 由 `slugify(name)` 派生，`slugify` 只保留 ASCII，故名称必须带英文前缀 → `"SDD-Spec 规格"` → `sdd_spec`。
2. **`workflow handoff` / 步骤 handler 不接受 squad**，只接受 `agent` / `member` / `project_lead` → 验收列挂 `SDD 队长`，由其在 run 内精确 mention 分发给三方 reviewer。
3. **`agent skills set` 的参数是 `--skill-ids`（逗号分隔）**，位置参数会被当未知 flag。
4. **状态分类传入 `started` 会被归一化为 `in_progress`**；三个实例的 5 个 `sdd_*` 状态实测均为 `in_progress`，包括原设计中想设为 `in_review` 的 `sdd_verify`。

---

## 四、与 `AI造价工作台` 那套的差异

| 项 | AI造价工作台（c41eaa55） | bowei-work-admin（086033f2） |
|---|---|---|
| 构建时间 | 2026-11-12 | 2026-11-13 |
| 起点 | 有 A1–A7 与旧小队，需先归档清理 | 干净工作区，无清理动作 |
| 技能 | 17 条（额外含 `grilling` 系列 3 条） | 14 条（本工作区原本 0 条，未引入 grilling） |
| 项目 | 复用既有项目 `97906b09` | **新建** `bowei-work-admin SDD 试点` `61838b2c` |
| 工作流 ID | `2bcc239d` | `12823cec` |
| 运行时 | `c91153ef`（Opencode） | `082fa880`（Opencode） |

**未引入 `grilling` 系列**的原因：那是上一工作区原有的 3 条技能，与 Spec Kit 流水线无关，本工作区起点为空，不属本次构建范围。如需，可按 `temp\build_speckit_ws.py` 的同一方式单独补。

---

## 五、未完成 / 需裁决

1. **试点未跑**：尚未用真实需求走一轮 P1–P9，门禁拦截数、两个 reviewer 是否发现**不同类型**问题均无实测数据。
2. **`p-bowei-*` 4 条技能的适用性**：其正文明确绑定 `D:\GoProjects\bowei-agent-work` 仓库与 `project: bowei-agent-work`。若本工作区并不处理该仓库，这 4 条不会被触发（技能按需加载，不会报错），但 `code-reviewer` 的 instructions 有对它们的引用——删掉会造成悬空引用。保留是当前最稳妥选择，是否替换为本工作区专属知识待定。
3. **项目名 `bowei-work-admin SDD 试点` 可随时改名**：我新建它仅为满足「工作流必须绑定项目才在看板可见」，若不合适可直接改标题或换绑其他项目。

---

## 六、回滚方式

| 动作 | 命令 |
|---|---|
| 项目解除绑定（回 Default） | `multica --profile desktop-api.multica.ai --workspace-id 086033f2-821f-42fc-b5f9-0e62c371631f project workflow set 61838b2c default` |
| 删除工作流 | `... workflow delete 12823cec` |
| 删除小队 | `... squad delete 578d6e4a` / `... squad delete dbc02354` |
| 归档角色（可 restore） | `... agent archive <agent-id>` |
| 删除技能 | `... skill delete <skill-id>` |

全部资产均为本工作区新建，回滚不影响其他工作区；唯一副产物是 5 个 `sdd_*` 自定义状态（状态目录级，暂不支持删除，只会保持无引用状态）。

---

## 补正（2026-11-13 16:50）：官方工具链已补齐

本文 §一~§六 记录的是**基于手写摘要**搭建的角色/技能/工作流。后续核实发现：工作区从未初始化 spec-kit 官方脚手架，
3 份 `p-speckit-*` 技能是手写总结而非官方命令正文。

已补正项（详见 `docs\规范_SpecKit官方工具链.md`、`工作项-8`）：

- 云端新增官方 9 技能 `speckit-{constitution,specify,clarify,checklist,plan,tasks,analyze,implement,converge}`（正文 1:1）。
- 7 角色增量绑定官方技能，原有 `g-*` / `p-bowei-*` 保留不动。
- 队长 instructions 的过期 `--profile desktop-10.1.6.137-3100` / 旧工作区 `785513ef…` 已改为云端值。

**未变动**：工作流 `SDD SpecKit` `12823cec` 仍为 11 列原样，门禁语义差异 D1–D5 待裁决。
