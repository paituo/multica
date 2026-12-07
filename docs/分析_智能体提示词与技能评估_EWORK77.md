# 分析：EWORK-77 复盘 —— 智能体提示词、技能与运行机制评估

> 取证日期：2026-11-24 ｜ 环境：`bowei-agent-work`（`c41eaa55-8ffc-49a0-aee9-f2a46c74353e`）/ profile `desktop-api.multica.ai`
> 取证方式：`multica agent list/get`、`skill get --with-content`、`workflow get`、`issue runs/comment/timeline`、`git` 只读命令、daemon.log
> 本文只做评估与建议，**未修改任何线上配置**

---

## 一、结论摘要

1. **EWORK-77 没有跑偏，是"任务的类型"和"角色的定义"不匹配**：开发工程师的提示词只教它"按方案写业务代码"，而这个任务 90% 的工作量是补丁链重放、基线归位、脚本同步 —— 提示词里一个字都没提，它只能靠"越界即停"反复停。
2. **"看不懂汇报"是设计取向问题，不是模型能力问题**：10 个角色的提示词全部要求"附证据、贴原始输出、逐条判定"，**没有一条**要求"用业务语言说明这轮对用户意味着什么"。输出是给审计看的，不是给决策看的。
3. **存在 3 个必修的硬缺陷**（不是风格问题）：`sdd_verify` 列的 4 个协作智能体 UUID 全部失效；队长提示词与 `p-speckit-handoff` 技能硬编码旧 profile/工作区；起点 `9cb0a8a05` 不在 master 上且落后 **97 个提交**。
4. **10 个智能体共用同一个 runtime、model 全为空** —— 四个角色的"视角隔离"实际已经消失，审核官和作者是同一个模型在自审。
5. **分支不延续是平台能力的边界，不是 bug**：修法只有"固定远端分支 + 平台指定起工 ref"，提示词层面无法自救；但提示词可以让智能体**每轮主动 push 固定分支**，把损失从"全丢"降到"半自动接回"。

---

## 二、被评估对象

### 2.1 智能体（10 个，全部 `runtime_id=c91153ef` 同一运行时，`model` 全为空）

| 智能体 | 提示词字数 | 绑定技能 | maxConc |
|---|---|---|---|
| 项目执行计划助手 | 1007 | grilling, grill-me, grill-with-research | 6 |
| Mika（系统） | 0 | — | 3 |
| SDD 队长 | 2154 | g-critical-review, p-bowei-conventions, p-speckit-gates, p-speckit-handoff | 2 |
| 方案架构师 | 2091 | g-acceptance-criteria, g-repo-forensics, p-bowei-architecture, p-bowei-domain | 2 |
| 方案审核官 | 2266 | g-acceptance-criteria, g-critical-review, g-repo-forensics, p-bowei-architecture, p-bowei-conventions | 2 |
| 开发工程师 | 1959 | g-root-cause-tracing, g-tdd, g-verification-before-completion, p-bowei-conventions, p-bowei-verify | 2 |
| 测试工程师 | 1852 | g-acceptance-criteria, g-tdd, g-testing-anti-patterns, g-verification-before-completion, p-bowei-domain, p-bowei-verify | 2 |
| 需求符合性 reviewer | 1516 | g-acceptance-criteria, g-repo-forensics, p-bowei-domain, p-speckit-artifacts, p-speckit-gates | 2 |
| 代码审查 reviewer | 1338 | g-critical-review, g-root-cause-tracing, p-bowei-architecture, p-bowei-conventions, p-speckit-gates | 2 |
| 禅道缺陷同步器 | 423 | — | 6 |

### 2.2 技能（17 个）

| 类型 | 技能 | 字数 | 与本任务的相关性 |
|---|---|---|---|
| 通用 g-* | g-acceptance-criteria / g-critical-review / g-repo-forensics / g-root-cause-tracing / g-tdd / g-testing-anti-patterns / g-verification-before-completion | 1.0k～9.7k | 方法层，**不涉及 Multica 平台机制** |
| 项目 p-* | p-bowei-architecture / p-bowei-conventions / p-bowei-domain / p-bowei-verify / p-speckit-artifacts / p-speckit-gates / p-speckit-handoff | 1.8k～3.0k | 前四个直接相关；后三个是 SDD 流程 |
| 外部 | grilling / grill-me / grill-with-research | 1.9k～7.7k | 与 SDD 流水线无关，仅计划助手用 |

**缺失的一类技能**：没有任何一个技能讲"补丁链 / 依赖升级 / subtree 只读子集"的操作手册。EWORK-77 里 162 条 series、`pop/push`、`sync-lobsterai.sh`、`deps/lobsterai` 归位，全部现场推理。

### 2.3 工作流（11 列，Default `87162c6d` 与 SDD SpecKit `2bcc239d` 列结构相同）

| 列 | handler | next | 交接指令字数 |
|---|---|---|---|
| backlog | — | — | 0 |
| todo | squad `8b015585`（SDD 规格小队） | sdd_spec | 0 |
| sdd_spec | 方案架构师 `b001af10` | sdd_plan | 180 |
| sdd_plan | 方案架构师 `b001af10` | sdd_gate | 129 |
| sdd_gate | 方案审核官 `f96e02fe` | sdd_build | 204 |
| sdd_build | 开发工程师 `16b4d089` | sdd_verify | 120 |
| sdd_verify | SDD 队长 `c7269ca4` | in_review | 699 |
| in_review / blocked / done / cancelled | — | — | 0 |

---

## 三、EWORK-77 事实压缩

| 项 | 数值 |
|---|---|
| 创建 → 最后一次运行 | 2026-11-23 17:30 → 2026-11-24 14:03（约 20.5 小时） |
| 运行次数 | 40+ 次（`issue runs` 41 行，含重复 ID） |
| 评论 | 54 条（其中 agent 44 条、人 8 条、system 2 条） |
| 阶段 | `todo → sdd_spec → sdd_plan → sdd_gate → sdd_build`（停在 build，未进 verify） |
| 推送 | **0** |
| 合入 master | **0**（master 仍 `0e3e9a4e2`） |
| 本议题分支 | 11 条并列：`…-9ec367faf2bc` `…-556c50f51b0b` `…-634001275454` `…-cec5b9c32e86` `…-b41741283396` `…-0cede61a082b` `…-8b79d5651962` `…-3ff6fbf07d99` `…-602a19beeae4` `…-1cd641336998` `…-cdebe294e8e5` |
| 僵尸 worktree | 2 个（`ework-77-269c9d96e222` 11-23 19:25 起、`ework-77-1cd641336998` 05:53 拒收） |
| 起点 | `9cb0a8a05`，**不在 origin/master 上**，master 比它多 **97 个提交** |

### 3.1 关键时间线（北京时间）

| 时间 | 事件 | 判定 |
|---|---|---|
| 11-23 17:43 | 调研完成，交付 `specs/refactors/…-design.md` | 符合预期 |
| 11-23 19:25 | 审核官「通过（G2/G3 放行）」→ 进 `sdd_build` | 正常 |
| 11-23 19:36 / 20:35 / 11-24 01:43 | 三次 `execenv`/`opencode session/prompt` 失败 | 环境层，非任务问题 |
| 11-24 08:35 | 第一次真实现：155 号补丁撤不回 → 停 | 合理停下 |
| 09:17 | 按裁决重做 155 → 自检 152/152 | 正常 |
| 09:28 | 发现起点 `deps` 是"成品态"、与方案要求不符 → 停 | 合理停下 |
| 10:41 | 发现用户本地新增 10 条补丁（163–172） | 正常 |
| 10:58 | 承认上轮判断错（"两个都是成品态"） | 诚实，但暴露无自查 |
| 11:06 | **自己证伪**了上轮给的"40 键 vs 60 键"选择题 | 反面教材，被写进 AGENTS.md |
| 11:43 | 155 修好，但 G0 仍不过（11 个文件无补丁承载） | 正常 |
| 12:50 | 归位完成，报"G0 全绿" | **与 13:47 自相矛盾** |
| 13:47 | 19 个文件补成 201–211（11 条新补丁） | 有实际产出 |
| 13:53 | 承认 201–211 不在本分支；报"0 提交/0 推送/0 合并" | 关键暴露 |
| 13:53 | 平台拒收（10 个未合并路径） | 整轮作废 |
| 14:03 | 解释拒收原因、合并 `auth.ts`、抛 Q1/Q2 | 停在等人 |

---

## 四、问题清单

### A. 平台与配置层（必修）

| # | 问题 | 证据 | 后果 |
|---|---|---|---|
| A-1 | **`sdd_verify` 列 4 个协作智能体 UUID 全部失效** | 指令里写 `1fe032f5…`/`9579c527…`/`bf27da35…`/`39be0727…`，`agent get` 全部 `not found`；当前实际为 `c2ef4188`/`176b1453`/`7fbc8dbc`/`16b4d089` | 一旦进验收列，三方 mention 全部指向虚空，**静默死锁**。EWORK-77 没触发只是因为从没走到 |
| A-2 | **队长提示词硬编码旧 profile 与旧工作区** | `--profile desktop-10.1.6.137-3100 --workspace-id 785513ef-daae-4c51-9fe8-432504afc23e`（当前为 `desktop-api.multica.ai` / `c41eaa55…`） | 队长按提示词执行 `squad activity` 必失败；靠平台内部事件兜底，文档与现实脱节 |
| A-3 | **`p-speckit-handoff` 技能同样硬编码旧值** | 技能 §4 的 `P="--profile … --workspace-id …"` 同 A-2；且写"工作区：`785513ef…`" | 任何角色按技能执行 CLI 都会打错环境 |
| A-4 | **起点 `9cb0a8a05` 不在 master，落后 97 个提交** | `merge-base --is-ancestor` exit 1；`rev-list --count 9cb0a8a05..origin/master` = 97 | 全部 15+ 轮工作建立在过期孤立基线上；接回成本随时间线性上升 |
| A-5 | **分支不延续，每轮从固定点重开** | 11 条并列分支，tip 各自独立；`git worktree list` 2 个僵尸占住会话分支 | 每轮成果只活在临时分支，下一轮查不到；"接着上一轮"在仓库层不成立 |
| A-6 | **10 个智能体同一 runtime、model 全空** | `runtime_id` 均为 `c91153ef`，`model=""` | 四角色没有视角隔离，审核=自审；与设计文档"四角色分跑四 runtime"不符 |

### B. 提示词层（核心，直接导致行为偏差）

| # | 问题 | 证据（原话） | 后果 |
|---|---|---|---|
| B-1 | **开发工程师职责未覆盖"非代码类实现"** | 提示词通篇"按已通过审核的方案实现代码""一次一个工作项"；无一条提及依赖升级、补丁链、基线 | 面对 162 条 series 只能反复"越界即停"，20 小时 11 轮其中 7 轮在停 |
| B-2 | **"越界即停"没有配"停前取证"** | "发现方案的前提与实际代码不符 → 立即停止编码" | 它把"我观察到差异"直接升级成"要你裁决"，把可自查的事变成人的负担 |
| B-3 | **没有任何"交付闭环"条款** | 全篇无"push""分支""合并"字样（平台 prompt 也只允许自愿 push） | 13:53 那轮明确"0 提交 0 推送 0 合并"却自认合规 |
| B-4 | **输出格式为审计设计，不为决策设计** | 每角色都有"附证据/贴原始输出/逐条判定"，无"用业务语言说明影响" | 单条汇报 5000 字，10+ 二级标题，用户读不出结论 |
| B-5 | **无输出预算** | 同上 | 越写越长，最新一条 5166 字 |
| B-6 | **无术语翻译要求** | 汇报直接使用 `series`/`155`/`pop`/`G0`/`归位`/`162/162` | 不看代码的人无法理解 |
| B-7 | **门禁编号一套名字两种含义** | 提示词/技能：G1–G9 = SDD 阶段门禁；EWORK-77 汇报：G0 = 补丁链自检、G1 = 切基线、G2/G3 = 人工/文档门禁 | 同名不同义，直接造成"看不懂" |
| B-8 | **产物目录与项目约定冲突** | SDD 产物落 `specs/EWORK-77/`；`p-bowei-conventions` 要求 `specs/<类>/<主题>/YYYY-MM-DD-<主题>-design.md` | 产物落在项目规范之外，`pre-commit` 与同步脚本都不认 |
| B-9 | **自查义务缺失** | 11:06 那轮自认"把没验证清楚的口径差当成内容裁决丢给您" | 用户被迫为智能体未验证的问题做决策，两次（40/60 键、201–211 接不接） |
| B-10 | **把规则写进仓库文件无效** | 03:06 写 `AGENTS.md §7.1`（提交 `ef2a499df`），05:53 自己发现"被平台拼接块顶掉，实测不生效" | 提示词治理必须落在 agent instructions / skill，不能靠仓库文件 |

### C. 技能层

| # | 问题 | 证据 | 后果 |
|---|---|---|---|
| C-1 | **验证命令与实际执行不一致** | `p-bowei-verify` 规定前端全量用 `npm run test:all`、构建 `build:desktop`；EWORK-77 全程只跑 `npm test` + `test:wails`，从未跑全量与构建 | "全绿"的分母不完整，`build:desktop` 从未验证 |
| C-2 | **技能里的基线数字从未被引用** | `p-bowei-verify` §6 写明 `vitest.deps` 基线 1058 通过/24 失败；汇报里从未区分 pre-existing | 无法判断失败是新增还是既有 |
| C-3 | **缺补丁链/依赖治理技能** | 17 个技能无一涉及 `patches/lobsterai/series`、`sync-lobsterai.sh`、`pop/push` 往返 | 每轮重新推理，反复踩同一个坑（155 被修了三次） |
| C-4 | **handoff 技能只讲 mention，不讲分支** | `p-speckit-handoff` 全文无 worktree/branch/push | 交接只解决"唤醒谁"，不解决"代码在哪" |
| C-5 | **g-* 与 p-* 职责重叠** | `g-acceptance-criteria` 绑定给架构师、审核官、测试、需求 reviewer 四个角色 | 同一方法四处重复注入，挤占上下文 |

### D. 汇报与可读性（用户直接痛点）

| # | 症状 | 具体表现 |
|---|---|---|
| D-1 | 结论被淹没 | 开头一句结论后，接 8～10 个 `###` 小节，结论与依据比例约 1:20 |
| D-2 | 只讲过程不讲影响 | 通篇"我改了什么"，缺"你的仓库现在是什么状态、你下一步要不要动" |
| D-3 | 每轮重述前情 | 同一段"C1 归位/R-5/R-7/红线 7.5"反复出现 |
| D-4 | 自相矛盾不标注 | 12:50「G0 全绿」× 13:47「pop 停在 18/163 卡在 155」 |
| D-5 | 选择题未证伪 | 11:06 自我承认（40/60 键）；13:53 又给 A/B/C/D 未附实测 |
| D-6 | 术语零解释 | `series`/`pop`/`归位`/`162/162`/`E 类` 直接出现 |

### E. 流程设计层

| # | 问题 | 后果 |
|---|---|---|
| E-1 | 队长在两小时内介入 8 次（10:20–11:07） | 队长路由与审核官门禁职责重叠，产生大量空转轮次 |
| E-2 | 审核官 5 次驳回、4 次退回 `sdd_spec` | 单点卡口反复消耗，缺"第二次退回即升级"的硬约束（技能里有，未执行） |
| E-3 | 一个"依赖升级"任务被套上完整 Spec Kit 全流程 | 方案阶段花 3 小时，实现在补丁链上打转；任务类型与流程重量不匹配 |
| E-4 | 状态不推进 + 抛问题等人 = 静默停住 | 看板上与"正在跑"无法区分，用户只能靠翻评论判断 |

---

## 五、根因归纳

1. **提示词是按"角色"写的，不是按"任务类型"写的。**
   开发工程师被定义成"业务代码实现者"，遇到"补丁链治理"这种任务，职责边界立刻失效，只能靠停机自保。

2. **输出契约是给门禁审计用的，不是给人决策用的。**
   所有角色都被要求"举证"，没有角色被要求"翻译"。用户实际需要的三件事（现在什么状态 / 要不要我动手 / 动了有什么后果）没有任何格式位承载。

3. **平台能力边界没有被写进任何提示词。**
   分支不延续、状态不推进、worktree 拒收 —— 这三条是 EWORK-77 里 80% 浪费的直接原因，但 10 个提示词 + 17 个技能里没有一处提到它们。智能体只能每轮现场发现、现场解释、现场道歉。

---

## 六、改造建议

### P0 —— 正确性缺陷，必须先修（不改则下一单还会踩）

| # | 动作 | 具体改法 | 验证判据 |
|---|---|---|---|
| P0-1 | 修 `sdd_verify` 的 4 个失效 UUID | 两个工作流（`87162c6d`、`2bcc239d`）该列指令改为：测试工程师 `c2ef4188-fc02-444f-afce-ba12b4fa4e16`、需求符合性 `176b1453-9eba-4b96-af1b-1f009ac412e8`、代码审查 `7fbc8dbc-6085-4dc6-ac4c-f9e87b0ce30d`、开发工程师 `16b4d089-3004-419d-9275-633dfdd88acf` | 用 `issue status` 把一个探针推到 `sdd_verify`，观察三方是否真被唤醒 |
| P0-2 | 清掉队长提示词与 `p-speckit-handoff` 的硬编码 | 把 `--profile X --workspace-id Y` 整段删除，改为「CLI 已由运行环境注入当前 profile/工作区，直接 `multica issue …`；需要自查时用 `multica config show`」 | 队长一轮跑完，`squad_leader_evaluated` 事件存在且评论里无 CLI 报错 |
| P0-3 | 清两个僵尸 worktree + 收拢 11 条并列分支 | `git worktree remove --force` 两条；11 条分支先 `git branch --merged` 判定，能合的合、不能合的归档到 `refs/archive/ework-77/*` | `git worktree list` 只剩主工作树；分支数从 17 降到 ≤4 |
| P0-4 | 统一门禁编号 | 全局只用一套：`G0 环境自检 / G1 规格 / G2 澄清 / G3 需求清单 / G4 方案 / G5 任务 / G6 一致性 / G7 实现 / G8 收敛 / G9 验收`。工作流列名与提示词用同一张表 | 两份文档 + 工作流列指令里不再出现同名不同义 |

### P1 —— 提示词改造（直接解决"看不懂"和"反复停"）

| # | 动作 | 具体改法 |
|---|---|---|
| P1-1 | 给**每个**角色加「人机汇报」章节（8～10 行） | 强制四段式，总长 ≤800 字：①一句话结论（≤50 字，不带术语）②你的东西现在什么状态（代码在哪、能不能用）③我做了什么（≤3 条，一条一句）④要不要你动手（要/不要；要就说一句话怎么说） |
| P1-2 | 加「术语首次出现必须翻译」 | 例：`series（补丁清单，共 162 条）`、`pop（把补丁撤回去）`、`G0（动手前的自检）` |
| P1-3 | 给开发工程师加「交付闭环」4 条 | ①每轮结束必须回答"产出在哪个分支、该分支能否被下一轮拿到"；②能 push 就 push 固定名 `agent/<issue>`；③不能 push 必须写明原因；④汇报里"零提交"必须单独标红并说明为什么 |
| P1-4 | 把「越界即停」改成「越界即停 + 停前取证 + 停时给可执行选项」 | 停之前必须做到：自己跑过一遍、给出 ≥2 个**可执行**选项、每个选项附实测影响与回退方式；做不到就不许停，继续查 |
| P1-5 | 加「先证伪自己的问题」 | 提任何选择题之前，先自问"这两个选项是不是真的不同"，并贴出证伪用的命令与输出（40/60 键的反面教材写进条款） |
| P1-6 | 加「不确定就标不确定」 | 禁止用肯定语气写推断；推断必须标 `【推断】` + 验证方式 |
| P1-7 | 给开发工程师加「任务类型识别」开头 3 行 | 先判本任务属于：业务功能 / 依赖升级 / 补丁治理 / 环境修复；不同类型走不同自检清单（依赖升级 = 补丁链往返 + 全量测试 + 构建；业务功能 = 单测 + 类型检查） |
| P1-8 | 把 SDD 产物目录与项目约定对齐 | 二者取一：要么 SDD 产物改落 `specs/<类>/<主题>/`，要么 `p-bowei-conventions` 增加例外条款。**不允许两套并存** |

### P2 —— 结构与技能

| # | 动作 | 理由 |
|---|---|---|
| P2-1 | 恢复 runtime 隔离（四角色四个 runtime/模型） | 同一模型自审等于没审；这是唯一靠配置实现的视角隔离 |
| P2-2 | 新增工作流 `依赖升级`（轻量 5 列：待规划 → 分析 → 实施 → 验证 → 完成） | 依赖升级不需要 spec-kit 全流程；避免再次把 3 小时花在写方案上 |
| P2-3 | 新增技能 `p-lobsterai-patch-chain` | 收录：series 结构、`sync-lobsterai.sh` 用法、pop/push 往返判据、155 类方向性错误的识别、`deps` 成品态污染的处理 |
| P2-4 | 新增技能 `p-multica-delivery` | 收录：worktree 粒度、分支延续条件、兜底分支特征、固定远端分支的做法、拒收原因清单 |
| P2-5 | 收紧 `p-bowei-verify` 的"全绿"定义 | 依赖升级类必须 `npm run test:all` + `build:desktop`，并分栏列 pre-existing 失败 |
| P2-6 | 把"人决策六项"写进 agent instructions，不写 AGENTS.md | 实测：仓库文件会被 `MULTICA-RUNTIME` 拼接块覆盖 |

### P3 —— 可观测（"调试顺手"的关键）

| # | 动作 | 效果 |
|---|---|---|
| P3-1 | 每轮汇报末尾固定一行机器可读摘要 | 例：`<!-- run: branch=… commit=… pushed=no status_col=build need_human=yes reason=Q1 -->`，便于 `grep` 快速扫全历史 |
| P3-2 | 给 issue 加自定义属性 `阶段进度` | 看板一眼看到 G0/G1/…，不用翻评论 |
| P3-3 | 定期跑一次"分支/僵尸"体检 | 一条命令出报告，避免再次积累 11 条并列分支 |

---

## 七、"调试顺手"操作手册（现象 → 命令 → 判据）

| 你看到的现象 | 先跑这条 | 判据 |
|---|---|---|
| 任务不动了 | `multica issue get <KEY>` + `issue wakeup list <KEY>` | `wakeup=[]` 且 `last_activity` 早于 10 分钟 = 静默停住，需人评论唤醒 |
| 不知道它到底改了什么 | `multica issue runs <KEY>` → `issue run-messages <run-id>` | 看最后一次 run 的 messages，不看评论摘要 |
| 汇报说"零提交" | `git for-each-ref refs/heads/agent --sort=-committerdate` | 出现新 hash 后缀分支 = 兜底分支，成果在里面但接不回 |
| 分支为什么每轮都换 | `git worktree list` | 有僵尸占着会话分支 → 全部走 `altName` 兜底 |
| 状态为什么没推进 | `issue timeline <KEY>` | 最后一条是 `task_completed` 而非 `status_changed` = 正常契约，不是故障 |
| "本地目录出错" | 看 run 的评论里的 `local_directory worktree: refusing…` | 工作树有未合并路径，整轮拒收，产出归零 |
| 门禁是不是真跑过 | 看汇报里的命令原文，自己复跑一遍 | 只有贴了命令 + 输出的才算实测 |
| 智能体是不是真的在线 | `multica runtime list` 看 `last_seen` | 秒级新鲜 = 在线；`daemon status: stopped` 是 CLI 自身视角，不代表桌面端 daemon |

---

## 八、建议的执行顺序

1. **今天**：P0-1（修 4 个 UUID）→ P0-2（删硬编码）→ P0-4（统一门禁编号）。半小时内可完成，且不改任何业务代码。
2. **本周**：P1-1～P1-6（汇报四段式 + 停前取证 + 先证伪）。这是"看得懂"的直接解药。
3. **本周内**：P0-3（清 worktree、收拢分支），配合 P2-4 技能，把"每轮丢成果"按住。
4. **下一单前**：P2-1（runtime 隔离）、P2-2（轻量工作流）、P2-3（补丁链技能）。
5. **持续**：P3 的三条可观测，让"调试"从翻评论变成看一行。

---

## 九、与既有文档的关系

- 工作流列结构与落点口径：`docs\配置_工作流现状.md`
- worktree/分支模型：`docs\分析_worktree分支粒度.md`
- SDD 规范与门禁：`docs\规范_SpecKit官方工具链.md`
- 本文是**提示词与技能层**的唯一评估真源，后续改造以此为准
