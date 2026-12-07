# 规范：SpecKit 官方工具链（本工作区强制规范）

> 更新时间：2026-11-13 ｜ 地位：由 `.specify/memory/constitution.md` 授权的执行细则，冲突时以宪法为准。
> 本文只写**已实测的事实**与**强制规则**；推断一律标注。

---

## 一、结论

此前本工作区的 SDD 只是"手写流程"：3 份摘要技能 + 自拟 11 列工作流，**没有安装、也没有运行过 GitHub Spec Kit**。
2026-11-13 已补正：

1. 官方 CLI `specify` **1.3.1 已装**（早于本次会话即存在，从未在本工作区初始化）。
2. 官方脚手架已初始化到本仓库：`.specify/`（20 文件）+ `.codebuddy/commands/`（9 条命令）。
3. 官方 9 条技能已**原样入库**云端 `bowei-work-admin`（正文 1:1，未改写），并按角色绑定到 7 个 SDD 智能体。
4. 宪法已从占位模板改写为**已生效版本 1.0.0**，作为最高约束。

---

## 二、安装事实【实测】

| 项 | 值 |
|---|---|
| CLI 路径 | `C:\Users\liuyue\.local\bin\specify`（uv tool 管理，包名 `specify-cli`） |
| 版本 | `specify 1.3.1`；`uv tool list` 显示 `specify-cli v1.3.1` |
| 模板来源 | **包内置**（`specify_cli/core_pack/`），`init` 全程**不需要联网** |
| 初始化集成 | `codebuddy`（落 `.codebuddy/commands/`），`--ignore-agent-tools` 跳过 CLI 探测 |
| 初始化选项 | `.specify/init-options.json`：`script: "ps"`、`ai_skills: true`、`feature_numbering: sequential` |
| 官方资产规模 | 9 命令 2,344 行；5 模板 591 行；3 套脚本（bash/ps/python 各 6 个）；3 套 workflow；5 扩展；2 预设 |

**为什么必须用官方脚手架**：命令正文里引用了 `.specify/scripts/powershell/*.ps1`、`.specify/templates/*`、
`.specify/memory/constitution.md`。没有这些文件，所谓"按 Spec Kit 干活"只是照名字演戏 —— 这正是此前的状态。

---

## 三、目录落位与作用【实测】

```
.specify/
├── memory/constitution.md          项目宪法（已生效 v1.0.0，最高约束）
├── templates/                      spec / plan / tasks / checklist / constitution 五份骨架
├── scripts/powershell/             common / create-new-feature / setup-plan / setup-tasks /
│                                   check-prerequisites / resolve-template
├── workflows/speckit/workflow.yml  官方全流程定义（含 3 道 gate）
├── integrations/                   codebuddy.manifest.json / speckit.manifest.json
├── init-options.json / integration.json
.codebuddy/commands/speckit.*.md    9 条命令正文（IDE 内以 /speckit.* 调用）
```

---

## 四、九命令与门禁【源码】

| # | 命令 | 产物 | 官方定位 | 是否必跑 |
|---|---|---|---|---|
| 1 | `speckit.constitution` | `.specify/memory/constitution.md` | 建立/修订最高约束 | 项目立项时一次，之后按修订 |
| 2 | `speckit.specify` | `specs/NNN-<name>/spec.md` | 需求 → 结构化规格 | 必跑 |
| 3 | `speckit.clarify` | 回填 spec.md | 消除歧义 | 可选（歧义多时） |
| 4 | `speckit.checklist` | `checklists/*.md` | 需求质量清单 | 可选（推荐） |
| 5 | `speckit.plan` | `plan.md` | 技术方案 | 必跑 |
| 6 | `speckit.tasks` | `tasks.md` | 任务拆解 | 必跑 |
| 7 | `speckit.analyze` | 一致性报告（只读） | 跨产物校验 | **必跑**，非 clean 不得实现 |
| 8 | `speckit.implement` | 代码 + 任务勾选 | 逐任务实现 | 必跑 |
| 9 | `speckit.converge` | 追加任务 | 收口遗漏 | 交付前必跑 |

官方 `workflow.yml` 定义的人工门禁（【源码】，`core_pack/workflows/speckit/workflow.yml`）：

| gate | 位置 | 语义 |
|---|---|---|
| `review-spec` | `specify` 之后、`plan` 之前 | `options: [approve, reject]`，`on_reject: abort`（驳回即终止） |
| `review-plan` | `plan` 之后、`tasks` 之前 | 同上 |

> 关键语义：**驳回 = 终止**，不是"退回后稍后再看"。我们此前把它实现成"审核官自动判通过"，偏离官方意图。

---

## 五、日常用法

```powershell
# 新建一个特性（生成 specs/003-xxx/ 并从模板复制 spec.md）
.\.specify\scripts\powershell\create-new-feature.ps1 -Json "需求一句话描述"

# 查看脚本参数
Get-Help .\.specify\scripts\powershell\setup-plan.ps1 -Detailed

# CLI 自省：当前项目装了哪些命令/模板/脚本
specify artifact list --json
specify integration list          # 需在已初始化项目内执行
```

IDE 内直接输入 `/speckit.specify`、`/speckit.plan` 等即可（命令落在 `.codebuddy/commands/`）。

---

## 六、三条实测结论

1. **中文特性名可用**：`specs/003-路径一致性测试中文/` 实际落盘正常，脚本返回的 `SPEC_FILE` 经 `Test-Path -LiteralPath` 校验为 `True`。
   （过程中 bash 管道曾显示出多余空格，属**显示层解码假象**，不是缺陷 —— 已用 `Test-Path` 证伪。）
2. **PowerShell 5 兼容**：脚本在本机 PS 环境下直接可跑，无需转换。
3. **init 离线可复现**：模板来自包内，换机器只要 `uv tool install specify-cli` 即可得到同版本同内容。

---

## 七、Multica 侧映射（bowei-work-admin `086033f2`）

### 7.1 技能（官方 9 条，正文未改写）

| 技能名 | ID | 定位 |
|---|---|---|
| `g-constitution` | `5140b7b5` | **宪法本体**（v1.0.0，`scope: generic`，与本地 6417 B 一致），7 角色全员绑定 |
| `speckit-constitution` | `eb2353ee` | 宪法拟定/修订**命令** |
| `speckit-specify` | `7ef1ca19` | 规格撰写 |
| `speckit-clarify` | `0e0c5dc5` | 歧义澄清 |
| `speckit-checklist` | `8e4653e9` | 需求质量清单 |
| `speckit-plan` | `37074255` | 技术方案 |
| `speckit-tasks` | `3a181cf0` | 任务拆解 |
| `speckit-analyze` | `428dc10a` | 一致性分析 |
| `speckit-implement` | `e57cfa34` | 实现 |
| `speckit-converge` | `e9a539b5` | 收口 |

技能 `config`：`{"scope":"project","owner":"speckit-official-1.3.1"}`；载荷 = 官方命令正文 + 4 行来源说明头。

### 7.2 角色绑定（增量添加，未替换原有 `g-*` / `p-bowei-*`）【实测回读】

| 角色 | 官方技能数 | 绑定内容 |
|---|---|---|
| SDD 队长 `4c4032d2` | 7 | g-constitution / constitution / specify / plan / tasks / converge / analyze |
| 方案架构师 `a9a07a6e` | 7 | g-constitution / constitution / specify / clarify / checklist / plan / tasks |
| 方案审核官 `1e43f89a` | 5 | g-constitution / specify / clarify / checklist / analyze |
| 开发工程师 `a1e22a61` | 3 | g-constitution / tasks / implement |
| 测试工程师 `43b68e41` | 4 | g-constitution / analyze / checklist / implement |
| 需求符合性 reviewer `4cc6d887` | 4 | g-constitution / specify / analyze / checklist |
| 代码审查 reviewer `f89394e2` | 3 | g-constitution / implement / analyze |

各角色技能总数（含原有 `g-*`/`p-bowei-*`）：11 / 11 / 10 / 8 / 10 / 9 / 8。
工作区技能总数：**24**（原 14 + 官方 9 + 宪法 1）。

---

## 八、工作流对齐（已于 2026-11-13 18:30 实施为 13 列）【实测】

**当前线上状态**：`SDD SpecKit` `12823cec`，**13 列**，项目 `61838b2c` 绑定保留，`issue_count` 仍 0。
改前快照：`temp\backup_20261113\workflow_12823cec.json`（5,940 B）与 `steps_v1.json`（11 列，可回滚）。
设计与验收判据见 `docs\方案_SDD工作流重构.md`。

| 序 | status_key | 显示名 | handler | next | back |
|---|---|---|---|---|---|
| 1 | backlog | Backlog | 无 | - | - |
| 2 | todo | Todo | 无 | - | - |
| 3 | sdd_spec | SDD-Spec 规格 | 方案架构师 `a9a07a6e` | sdd_gatespec | - |
| 4 | sdd_gatespec | SDD-GateSpec 规格待批 | **人 `b10d5b66`** | sdd_plan | sdd_spec |
| 5 | sdd_plan | SDD-Plan 方案与任务 | 方案架构师 `a9a07a6e` | sdd_gate_plan | - |
| 6 | sdd_gate_plan | SDD-GatePlan 方案待批 | **人 `b10d5b66`** | sdd_analyze | sdd_plan |
| 7 | sdd_analyze | SDD-Analyze 一致性 | 方案审核官 `1e43f89a` | sdd_build | sdd_plan |
| 8 | sdd_build | SDD-Build 实现 | 开发工程师 `a1e22a61` | sdd_verify | - |
| 9 | sdd_verify | SDD-Verify 验收与收口 | SDD 队长 `4c4032d2` | in_review | sdd_build |
| 10–13 | in_review / blocked / done / cancelled | — | 无 | - | - |

> **门禁落地路径 G2**：两道 gate 的 handler 直接挂人类成员 `b10d5b66`（刘岳），不用 `project_lead`。
> 因为项目 `61838b2c` 的 `lead_id` 是 SDD 队长这个**智能体**，挂 `project_lead` 会变成智能体自我放行。
> 换人时需同时改这两列的 handler。

### 8.1 原 11 列与官方的 5 处差异及消除结果

| # | 差异 | 官方 | 原 11 列现状 | 现处置 |
|---|---|---|---|---|
| D1 | `specify` 后无人工门禁 | `review-spec` + `on_reject: abort` | `sdd_spec → sdd_plan` 由 agent 直接接续 | **已消除**：插入列 4 `sdd_gatespec`（人审，驳回回 `sdd_spec`） |
| D2 | `plan` 后无人工门禁 | `review-plan` | `sdd_plan → sdd_gate`（审核官自查） | **已消除**：插入列 6 `sdd_gate_plan`（人审，驳回回 `sdd_plan`） |
| D3 | `converge` 位置错 | 在 `implement` 之后 | 塞在 `sdd_gate`（实现前） | **已消除**：`converge` 移入列 9 `sdd_verify` 指令第三步，实现之后执行 |
| D4 | `checklist` 顺序错 | 在 `plan` 之后 | 塞在 `sdd_gate`（与 analyze 同列） | **已消除**：checklist 并入列 5 `sdd_plan` 指令，与 plan 同阶段产出 |
| D5 | 多出 `sdd_verify` | 无对应命令 | 独立一列，队长派三方 | **保留并标注**：列 9 明确写为"我方扩展：三方验收 + converge 收口" |

### 8.2 实施中发现的两个平台行为（写进纪律）

1. **`handler=none` 的步骤 instructions 会被丢弃**：`workflow update --steps-file` 写入时，无 handler 的列其 `instructions` 落库为 0 字；
   `workflow handoff set` 同理（不传 `--instructions` 会清空）。**正确做法**：门禁指令必须用 `handoff set --instructions-file` 单独写入，写完必须回读字符数。
2. **`--handler` 只认 `user_id`**：传成员记录 id（`workspace member list` 的 `id` 字段）会报
   `no member, agent, or squad found`；必须传同一响应里的 `user_id`。

### 8.3 指令保真回读（实施后）

> 下表为 **2026-11-13 19:11 收敛修复后**的回读值（`sdd_spec`/`sdd_plan`/`sdd_analyze` 三列已重写，见 §8.5；
> 修订前的原值 215/209/189 保留在 §8.5 的对照表里）。

| 列 | 源文件字数 | 线上字数 | 结论 |
|---|---|---|---|
| sdd_spec | 424 | 424 | 逐字一致（含【退回修正分支】） |
| sdd_gatespec | 140 | 240 | 线上更完整（走 `--instructions-file` 重写，含核对三项） |
| sdd_plan | 641 | 641 | 逐字一致（含 spec 改动边界四条） |
| sdd_gate_plan | 141 | 217 | 同上 |
| sdd_analyze | 597 | 597 | 逐字一致（含 PLAN/SPEC-TXT/SPEC-SEM 三分） |
| sdd_build | 138 | 138 | 一致 |
| sdd_verify | 693 | 693 | 一致（协作方 ID 已改为云端值） |

### 8.4 历史记录：原 11 列（改造前）

> 保留供对照与回滚判断。当时 handler 为：`sdd_spec`/`sdd_plan` 方案架构师、`sdd_gate` 方案审核官、
> `sdd_build` 开发工程师、`sdd_verify` SDD 队长。

原 11 列与官方的差异描述如下（已被 §8.1 的处置取代）：

| # | 差异 | 官方 | 现状 | 影响 |
|---|---|---|---|---|
| D1 | `specify` 后无人工门禁 | `review-spec` + `on_reject: abort` | `sdd_spec → sdd_plan` 由 agent 直接接续 | 规格有缺陷也照样进方案，返工成本后移 |
| D2 | `plan` 后无人工门禁 | `review-plan` | `sdd_plan → sdd_gate`（审核官自查） | 自审代替人审，plan 错了没人拦 |
| D3 | `converge` 位置错 | 在 `implement` 之后 | 塞在 `sdd_gate`（实现前） | 实现后无人收口，"文档写完=做完" |
| D4 | `checklist` 顺序错 | 在 `plan` 之后 | 塞在 `sdd_gate`（与 analyze 同列） | 清单与方案脱钩，勾选无依据 |
| D5 | 多出 `sdd_verify` | 无对应命令 | 独立一列，队长派三方 | 属本地扩展，保留但需明确它是"验收"而非官方阶段 |

三条处置路线（当时评估，最终选 **B 的 13 列变体**，2026-11-13 已实施）：

| 方案 | 做法 | 代价 | 结果 |
|---|---|---|---|
| **A 仅调整 instructions** | 改 `sdd_gate` 指令：先 checklist→analyze→（实现后由 verify 列跑 converge）；交接 handler 改人工门禁 | 列数不变 | 门禁语义对齐，但 D3/D4 仍靠指令约束顺序 |
| **B 13 列原地重构（已采用）** | `workflow update --steps-file` 原地替换步骤，插入 `sdd_gatespec` / `sdd_gate_plan` 两道人工门禁，`sdd_analyze` 独立成列 | 零 issue 迁移；项目绑定保留 | 与官方九命令阶段对齐；具体实现见 §八 |
| **C 不动工作流** | 只在技能/宪法层强制 | 零改动 | 规范与工具脱节 |

> 实际采用路线与原 B 的差异：没有拆 `sdd_clarify`（并入 `sdd_spec` 指令）、也没有为 `converge` 单开列
> （并入 `sdd_verify` 指令），理由见 `docs\方案_SDD工作流重构.md` §3.2：同责任人、顺序固定、中间无门禁，
> 合列不改变顺序语义；单开列会让看板到 15 列。

### 8.5 分析回路收敛修复（2026-11-13 19:10）【实测】

**背景**：首轮试点 `BWWA-1` 里 `sdd_analyze` 4 轮全部非 clean，blocker 逐轮漂移（plan 层 3 → plan 文本 1 → spec 表述 2），根因是三条叠加：

1. `sdd_analyze.back` 只有 `sdd_plan`，没有回 `sdd_spec` 的口子；
2. `sdd_plan` 指令写「不改 spec 语义」，而 `sdd_analyze` 指令又写「若问题在 spec 归属，由架构师同步修 spec」——**两条指令自相矛盾**；
3. 架构师取保守解读 → 在 plan 内贴补丁 → spec 缺陷留到下一轮再被发现。

**关键取证（探针 `BWWA-2`，验证后已 `cancelled`）**：`issue status <id> sdd_spec --no-start` 从 `sdd_gate_plan` **越列回退成功**
（`revision` 1→2，assignee 自动由 member 转成该列 handler 智能体）。结论：回规格列这条边**不需要动 `back` 字段**，
用 `issue status` 就能走，`next`/`back` 保持原样。

**修复内容**：只改 3 条 instructions，零列变更（结构 diff 确认 handler / next / back 全未变，13 列与顺序不变）。

| 列 | 修订前 | 修订后 | 作用 |
|---|---|---|---|
| `sdd_spec` | 215 字 | **424 字** | 增【退回修正分支】：只修点名条目、不重写全文、不扩范围、记修订摘要 |
| `sdd_plan` | 209 字 | **641 字** | 把「不改 spec 语义」拆成四条硬边界：允许改表述层 / 禁止增删 AC 与改判据 / 语义变更唯一动作是 `issue status <id> sdd_spec` + 评论 `[退回-规格修正]` / 一次 run 只做一类事 |
| `sdd_analyze` | 189 字 | **597 字** | 问题编号化为 `[PLAN-xx]` / `[SPEC-TXT-xx]` / `[SPEC-SEM-xx]`，并给三条互斥分类口径 |

**为什么没走另外两条路**：

- **把 `back` 改成 `sdd_spec`**：plan/tasks 层问题（首轮占一半）也会被迫重跑规格正文与规格门禁，多一次重写风险 + 一道人工门禁；
- **加第 14 列 `sdd_respec`**：语义最清晰，但看板加列，且工作量校验脚本（正是试点要写的 `check_sdd_workflow.py`）得跟着改，收益与本方案相同。

**回滚**：`temp\backup_20261113\wf_snapshot_1910.json`（修复前完整快照）；线上正文源文件 `temp\instr_sdd_{spec,plan,analyze}.txt`。

---

## 九、遗留与风险

| 编号 | 内容 | 状态 |
|---|---|---|
| 风险-3 | `.specify/` 与 `.codebuddy/` 未纳入 `.gitignore` 决策（当前无 `.gitignore`） | 待定 |
| 风险-4 | 自部署 `Ework工作区` 仍存旧一套（3 摘要技能 + 旧工作流），与云端两套并存 | 待明确以哪侧为准 |
| 待办-1 | `p-speckit-artifacts`（手写摘要）被官方模板/脚本覆盖 | **已处置**：导出归档 5,738 B → 解绑 → 删除 |
| 待办-2 | 试点实跑一次 `specify → plan → tasks → analyze → implement`，验证门禁真能拦住 | **已跑首轮**（`BWWA-1`）：门禁全生效、0 次自行推进；但 analyze 4 轮不收敛，未触达 build/verify。详见 `docs\试点_SDD门禁_BWWA-1.md` |
| 待办-3 | 状态目录残留 `sdd_gate`（13 列已不再使用）、`sdd_converge`（15 列备选预留） | **已处置**：两者 `issue-status archive`，目录 16→14 |
| 待办-4 | 工作流 `sdd_verify` 原指令里的三个协作智能体 ID 是自部署旧值（`1fe032f5`/`9579c527`/`bf27da35`/`39be0727`），在云端不存在 | **已修复**：改为云端 `43b68e41`/`4cc6d887`/`f89394e2`/`a1e22a61` |
| 待办-5 | `sdd_analyze` 的 `back` 只有 `sdd_plan`，spec 缺陷无法回 `sdd_spec` 真修 | **已处置**（2026-11-13 19:10）：查清"回规格列"无需改 `back`，用 `issue status` 越列可达（探针实测）；改为在 `sdd_spec`/`sdd_plan`/`sdd_analyze` 三列写入互不矛盾的硬边界与分类口径，详见 §8.5 |
| 待办-6 | 修复后需重跑同一需求，验证能进 `sdd_build`/`sdd_verify` | **进行中**：`BWWA-3`（2026-11-13 19:12 起跑），结果回填 `docs\试点_SDD门禁_BWWA-1.md` §七 |


