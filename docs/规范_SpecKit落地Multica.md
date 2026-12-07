# Spec Kit 落地 Multica：资料核验、工作流程与智能体／小队方案

> 取证日期：2026-11-07　｜　工作区：`E:\WorkBuddy\Multica`　｜　服务范围：本工作区维护的自部署 Multica
> 证据标记：**【源码】**= 本地 `D:\GoProjects\multica` v0.7.2 可读代码；**【官方文档】**= 厂商一手文档；
> **【实测】**= 他人公开的可复核实测记录；**【推断】**= 未验证，均附验证方式；**【方案设计】**= 本方案的建议，非既有事实。
> 本文只产出 Markdown，不生成同内容 HTML。

---

## 一、结论先行

| # | 结论 | 证据等级 |
|---|---|---|
| 1 | **公开网络上没有找到「在 Multica 内直接运行 Spec Kit 并已验证有效」的实测案例。** 最接近的是同一作者的两篇姊妹文章：一篇是 Multica 多智能体流水线实测，一篇是 Spec Kit 方法论；作者本人明确写道「这里提出的 Spec Kit 验收分工尚需试行，不能把其他流程的成果当成它的实测结果」 | 【官方文档／实测原文】交叉核对 |
| 2 | 可复用的不是「现成集成」，而是**两侧各自成熟、且机制互补**：Spec Kit 提供阶段化产物与门禁，Multica 提供 Issue／评论／状态／小队／stage 屏障作为编排与审计层 | 【官方文档】+【源码】 |
| 3 | **落地最大的技术障碍不是角色设计，而是产物存放**：Spec Kit 的 `spec.md`／`plan.md`／`tasks.md`／`.specify/` 必须跨阶段在同一目录连续演进，而 Multica 每个 run 默认在隔离 workdir 执行 | 【源码】+【推断，验证方式见 §四】 |
| 4 | 本工作区源码 v0.7.2 **已具备** squad、`issue create --stage` 屏障、project workflow（API）、`local_directory --execution-mode worktree`；但**现网 3100 运行的是 v0.7.1 + 补丁**，功能集未核实 | 【源码】+【待核】 |
| 5 | 推荐路线：**阶段主干用 project workflow／stage 子议题，验收复核用 squad fan-out，规格仓用独立 `in_place` 资源串行共享**；先在一个中等需求上试点，不直接全量铺开 | 【方案设计】 |
| 6 | 有三处与已声明约束冲突或需裁决：git 提交授权、现网版本能力、Spec Kit skills 在四个 runtime 上的调用语法 | 见 §四、§九 |

---

## 二、检索到的高价值资料（9 份，逐一列出）

### 2.0 价值排序总表

| 序 | 资料 | 类型 | 与本题相关度 | 证据强度 | 时效 |
|---|---|---|---|---|---|
| 1 | puppylpg《Multica 多 agent 流水线实践》 | 个人实测记录 | 最高（唯一 Multica 多智能体实测数据） | 高（三轮实验、可复核数字） | 2026-08-20 |
| 2 | Multica 官方文档：Tutorial / Squads / Core concepts | 厂商一手 | 最高（决定编排契约） | 最高 | 2026 现行 |
| 3 | GitHub Spec Kit 官方：README / agentic-sdd / workflows | 厂商一手 | 最高（决定阶段与门禁） | 最高 | README commit 2026-11-06 |
| 4 | puppylpg《Spec 驱动开发：用 Spec Kit 串起需求、实现与验收》 | 方法论 + 边界澄清 | 最高（桥接两侧） | 高（引官方源码，自标「尚需试行」） | 2026-09-09 |
| 5 | EPAM《Using Spec Kit for Brownfield Codebase》 | 企业生产实践 | 高（既有代码库、门禁量化论证） | 高（280k 行生产系统试点） | 2025-11-13 |
| 6 | 本地 `D:\GoProjects\multica` v0.7.2 源码 | 一手源码 | 高（决定能不能落地） | 最高 | `f05a525ac` 2026-10-30 |
| 7 | Microsoft《From Spec-First to Enterprise-Ready》 | 厂商治理文章 | 中高（宪法分层、preset/bundle） | 高 | 2026-10-07 |
| 8 | `machbuilds/atom` 的 `INSTALL.md` | GitHub 项目配置 | 中（两者并存于同一工具链） | 中（配置文件，非实测） | 现行 |
| 9 | V2EX「spec-kit + codex 首次体验」／hicalvin「Spec Kit 流水线试用」 | 中文社区实操 | 中（迭代用法、半自动、token 裁剪） | 中（个人体验） | 2025-09 / 2025-11 |

---

### 资料 1｜Multica 多 agent 流水线实践（**最有价值**）

- **出处**：<https://puppylpg.github.io/ai/2026/08/20/multica-multi-agent-pipeline/>
- **性质**：作者用本机 Codex / Kimi / Cursor 三个 CLI 接入 Multica，跑了三轮完整实验并公开耗时与发现。
- **核心内容**：
  - 三轮实测：① 只读分析任务 **55 分钟**；② 三棒流水线 **约 8 分钟**（2.5 / 3.5 / 2 分钟）；③ stage 屏障全自动交付「每日一句」应用 **约 9 分钟**。
  - **独立上下文复查的真实收益**：第三棒 Cursor 核对 15 条草稿，放行 7 条、修订 8 条，抓到 1 处事实错误（「甲午变法」应为「甲午战争」与维新变法）和 7 条 55–61 字超长。作者原句：「生产 agent 写得再流畅，换一个持有独立上下文的 agent 拿原文核对，事实错误和约束违规才浮得出来」。
  - stage 实战中刻意让「写代码（Codex）／测试（Kimi）／验收（Cursor）」三方互不重叠。
- **可复用经验（逐条）**：
  1. 角色按「分析 → 生产 → 评审」拆，验收独立成棒，比按模型强弱分更可靠；
  2. **接力只有两种有效方式**：UI 选择器产生的真 `@mention`，或 CLI `issue assign --to`；CLI 评论里手写 `@名字` 是纯文本，只会唤醒当前 assignee 做自审查；
  3. 阶段屏障用父子 issue + `--stage`，**放行信号是子 issue 进入 `in_review`**，不需要人点状态；
  4. 所有 agent 任务默认停在 `in_review`，**关单权 `done` 留给人**；要全自动需在任务描述里显式授权；
  5. 踩过的坑立刻写成 Skill 挂到所有 agent（作者把《本机代理使用指南》沉淀为技能）；
  6. `in_place` 资源强制串行（作者用「同 agent 并发设为 6」做对照实验，证实是资源互斥而非并发上限），并行要用 worktree 或远程资源。
- **两个必须避开的坑**：agent 流量不继承系统代理（第一轮 37 分钟里约 30 分钟耗在 `git clone`）；CLI 的纯文本 `@` 不派发。
- **边界**：这是 **Multica 多智能体** 的实测，**不是 Spec Kit 的实测**；作者本人禁止把两者成果互相套用。平台机制描述与本地 v0.7.2 源码一致（squad、stage、worktree 均存在），可交叉采信。

### 资料 2｜Multica 官方文档三件套

- **出处**：<https://www.multica.ai/docs/tutorial>、<https://www.multica.ai/docs/squads>、<https://www.multica.ai/docs/concepts>
- **核心内容**：
  - `Agent` 是「可复用配置」（name / instructions / model / skills / runtime），**不是常驻进程**；`Run` 是一次具体执行；`Runtime` 是真正执行的电脑。
  - `Issue` 的 assignee 可以是 member / agent / **squad**；评论、状态、历史构成审计链。
  - **Squad = 一个 leader agent + 若干成员**。派给 squad 时**只唤醒 leader**，leader 读上下文后用精确 mention markdown（`[@Name](mention://agent/<uuid>)`）发一条委派评论；委派后 leader **停止**，不自己实现；成员回复时 leader 被自动重新唤醒；`done` 留给人类或集成。
  - Leader 每轮必须 `multica squad activity <issue-id> action --reason "..."` 写评估；`Backlog` 不触发；显式 `@` 他人时 leader 不介入以免空转。
  - **何时用 squad**：「需要多种能力、且建 issue 时无法确定具体负责人」；范围明确时直接派给对应 agent。
  - 反复出现的问题应写回 agent 的 `instructions`（教程用 `multica agent update` 把两条规则写进 Engineer 自身提示词）。
- **可借鉴点**：这是小队方案的硬契约——leader 只路由、不生产；`done` 归人；路由靠精确 mention，不靠纯文本 @。

### 资料 3｜GitHub Spec Kit 官方（README + 命令参考 + Workflows）

- **出处**：<https://github.com/github/spec-kit>（commit `c2174b5`，2026-11-06）、<https://github.github.io/spec-kit/reference/agentic-sdd.html>、<https://github.github.io/spec-kit/workflows/overview.html>
- **重要时效校正**：Spec Kit 已不是早期「specify→plan→tasks→implement」四命令版本。现行 1.0 采用 `speckit-*` skills 语法，并新增 `/speckit.converge`、extension、preset、workflow、bundle、catalog；另有 Bug fixing 与 Idea assessment 两条独立流程。
- **SDD 九个命令与门禁**（官方推荐顺序）：

| 命令 | 产物 | 门禁性质 |
|---|---|---|
| `/speckit.constitution` | 项目原则（每项目一次，变更时更新） | 后续所有阶段的评判基准 |
| `/speckit.specify` | `spec.md` + `checklists/requirements.md` | **唯一严格前置**：plan 之前必须先 specify |
| `/speckit.clarify` | 把答案写回 `spec.md` | 可选质量门禁，最多 5 个定向问题，可多次运行 |
| `/speckit.plan` | `plan.md` | 技术栈/架构/约束在此注入，Spec 阶段不得写 |
| `/speckit.checklist` | 需求质量清单（"unit tests for your requirements"） | 可选；`[x]` 表示 reviewer 判定，**实现不得自行勾选** |
| `/speckit.tasks` | `tasks.md`（Setup → Foundational → 每个用户故事一阶段 → Polish，标并行标记） | 规格缺口收紧后才拆 |
| `/speckit.analyze` | 只读一致性报告（spec/plan/tasks） | **绝不改文件**；有问题须回到拥有该问题的上游阶段，重跑至 clean |
| `/speckit.implement` | 代码 | 执行前读取 checklist 勾选状态作为门禁，有未勾选项须询问；**不得修改勾选** |
| `/speckit.converge` | 严重度分级发现；`Converged` 或向 `tasks.md` 追加 Convergence tasks | **append-only**，不改代码；循环 implement→converge 直到 Converged |

- **Workflow 机制**：YAML 定义，把 agent 命令 / prompt / shell / 控制流 / 人工 review gate 串成可恢复 run；内置 `speckit` workflow 在 **spec 与 plan 之后各有一个 review gate**；`declared verdict input` 可免交互放行；每次 run 有独立 ID 与 state，已完成步骤结果重放进 expression context 而不重复执行；overlay 可 insert/replace/remove 步骤但不改输入契约。
- **官方安全边界**：community catalog 只查「形式与完整性」，不审计代码；安装前必须自行审阅脚本、被调用 workflow、自定义 step、active overlay。

### 资料 4｜Spec 驱动开发：用 Spec Kit 串起需求、实现与验收（**桥接资料**）

- **出处**：<https://puppylpg.github.io/posts/2026/09/09/spec-kit-codex-workflow>
- **核心内容**：把主线归纳为 **Spec → Plan → Tasks → Validation** 四阶段，每阶段消费上一步产物；用 `AC-001…006` 编号贯穿规格、设计、任务、验证证据，需求变更时从受影响层回拉。
- **对本题最关键的三点**：
  1. **多 agent 只增强 Validation，不改变四阶段主线**；三个 reviewer（需求符合性 / 功能测试 / 代码审查）是「建议的验收设计，不是 Spec Kit 默认创建的固定团队」；
  2. 初次接入建议「**一个实现 agent + 两个 reviewer**，观察是否发现不同类型问题、验证成本是否值得」；
  3. 自定义 workflow 可用 `prompt` 调 reviewer、`fan-out` 分发、`fan-in` 汇总、`shell` 跑测试、`gate` 等人工决定；**`max_concurrency` 默认为 1，需显式提高才并发**；仍须团队定义「怎样识别失败、哪些问题阻断交付、修复后重跑哪些检查」。
- **作者明列的边界**（直接决定方案不能吹牛）：Validation 不是官方 skill；`tasks.md` 打勾不替代运行证据；`checklist/analyze/converge/constitution` 都不能替代实际跑测试；`Converged` 只是一次检查结论；「代码已写 / 自动验证通过 / 用户验收通过」是三个不同状态；验证期间不应由多个 agent 同时改同一份业务代码；reviewer 分歧按证据复核，投票数不能覆盖可稳定复现的缺陷。
- **与资料 1 的关系（作者原话）**：「本站的 Multica 多 agent 流水线实践记录过独立上下文复查的实际效果；这里提出的 Spec Kit 验收分工**尚需试行**，不能把其他流程的成果当成它的实测结果」。

### 资料 5｜EPAM：在既有生产代码库使用 Spec Kit

- **出处**：<https://www.epam.com/insights/ai/blogs/using-spec-kit-for-brownfield-codebase>（2025-11-13）
- **定量背景**：已上线 1.5 年、10 名活跃开发者、约 280,000 行（文中另一处写 180k 行，口径不一致，均保留）的生产门户；试点「用户反馈」功能。
- **最有价值的一条论证**：每阶段约 **80%** 结构化工作可自动完成，剩余 **20%** 需人工判断；五阶段不设门禁时质量按 `0.8 × 0.8 × 0.8 × 0.8 × 0.8 = 0.33` 累乘降到约 **33%**。这是「每阶段必须设门禁」最硬的量化依据。
- **可复用规则**：
  - Constitution 必须由资深工程师起草（初稿 **2–3 天**），生成前先清理仓库里过期的 `.md`，否则规则被污染；
  - 「agent prefers writing over reading」——必须显式写「禁止重复代码；新建函数前先搜索既有实现」，否则会新建同名 `email-service` 目录；
  - 写明项目真实架构与禁止模式，避免 LLM 套用通用 service layer；不要只引用外部标准（如 RFC 编号），不要使用系统并未实现的术语（如并不存在的 "transaction"）；
  - Spec 适合「单个开发者 1–5 天」的功能，大 feature 要拆成多个 specification；澄清 10–20 分钟、评审 30–60 分钟，逐条读 40–50 条生成项；
  - Plan 阶段由人提供 API 契约（含请求/响应示例）与精确集成点，**不要让 Spec Kit 自己推断契约**；评审通过后把 `plan.md` 当契约锁定；
  - Tasks 阶段不要手改 `tasks.md`（会破坏再生成链），用 prompt 驱动重跑；「第三／第四次微调就停下，回到上游阶段重启」；
  - Implement 按 task/phase 分段执行，每阶段 Review → Validate → Correct；评审后保留 **60–80%** 生成代码属优秀结果，预期 **20–40%** 返工；
  - 模型能力直接影响 80/20 比例（Sonnet 4.0→4.5 使返工时间近乎减半），不要用弱模型省 token。
- **对本工作区的意义**：bowei-agent-work 是既有 Go monorepo，属于典型 brownfield；`p-bowei-*` 四条项目专属技能正好承担「Constitution 的项目层」。

### 资料 6｜本地 Multica v0.7.2 源码（**落地可行性的一手依据**）

- **出处**：`D:\GoProjects\multica`，`git describe` = `v0.7.2`，HEAD `f05a525ac`（2026-10-30）。
- **核实到的能力**（均为【源码】）：

| 能力 | 证据位置 | 契约要点 |
|---|---|---|
| Squad | `server/migrations/084_squad.up.sql`、`cmd_squad.go`、`internal/handler/squad_briefing.go` | 官方教程描述的 leader 协议在本地版本存在 |
| Stage 屏障 | `cmd_issue.go`：`issueCreateCmd.Flags().Int("stage", ...)`，说明文字为「Stage ordinal (>=1) grouping this sub-issue into an ordered barrier group under its parent; omit for unstaged. The parent assignee is woken only when every sub-issue in a stage finishes.」 | 可用 `--stage` 建确定性阶段流水线 |
| Project workflow | `internal/service/builtin_skills/multica-platform/references/projects.md`；`server/cmd/server/router.go` 有 `/api/issue-workflows` 与 `SetProjectWorkflow` | 有序状态列，每列可把 issue 交给固定 agent / squad / member；**状态变更即交接**；`[Project workflow]` 块注入每轮提示词；「A run works one step」 |
| CLI 缺口 | `server/cmd/multica/cmd_*.go` 全量检索无 `workflow` 子命令 | **【源码】v0.7.2 CLI 未暴露 project workflow 命令**，只能走 UI / API |
| 资源与执行模式 | `references/projects.md` | `in_place`（默认）一次一个任务、第二任务进 `waiting_local_directory`；`worktree` 每 task 独立 worktree，**同一 conversation 共享分支、每轮从上一轮工作继续而非 HEAD**，需 git 仓库且 daemon 具备 `local-worktree-v1` 能力 |
| 技能注入 | 本工作区 `memory.md` E15/E17 | 工作区技能由 daemon 写入 `{workDir}/.{provider}/skills/`；「运行时技能」是另一套发现视图 |

- **待核**：现网 `http://10.1.6.137:3100` 镜像为 `aec9b0b1`（v0.7.1）+ 自研 exitcode 补丁，与本地 v0.7.2 不一致；上述能力是否已在现网启用**未验证**。验证方式：登机查 migration 版本表 / 调 `/api/issue-workflows` / `multica issue create --help` 看 `--stage` / `/health` 的 commit。

### 资料 7｜Microsoft：把 Spec Kit 扩展到企业级

- **出处**：<https://developer.microsoft.com/blog/from-spec-first-to-enterprise-ready-extending-github-spec-kit/>（2026-10-07）
- **核心内容**：四层扩展模型——**presets** 改既有行为（模板/命令/提示词/术语，可优先级叠加）、**extensions** 加新能力（安全评审命令、可访问性门禁、内部系统对接）、**bundles** 把 preset+extension 打包成带版本的安装单元、**workflows** 自动化可重复流程。
- **最有价值的一条**：**分层 Constitution** = 组织基线（不可协商）＋领域/技术覆盖层＋团队定制层；这比每个项目从零写宪法更可控，也直接对应本工作区 `g-` / `p-` 两层技能约定。
- **治理建议**：组织 catalog 与社区 catalog 分离，社区默认「只发现不安装」；「Automate only what is understood」——先跑清流程再上 workflow；核心不 fork。

### 资料 8｜GitHub 项目 `machbuilds/atom` 的 `INSTALL.md`

- **出处**：<https://github.com/machbuilds/atom/blob/main/INSTALL.md>
- **核心内容**：这是目前检索到的、**把 Multica 与 `speckit-*` skills 并列装进同一套项目工具链**的公开项目配置。
- 第 4 节 Multica 负责「agent ownership + workspace」（`multiAgent: true` 时按 Backend / Design / Test / Deploy 拆角色）；第 7 节给出 speckit 标准序列：`constitution → specify → clarify → plan → tasks → analyze → implement`；第 8 节明确「已经用 Multica / Linear 做 tracker 的项目，Task Master 可省」。
- **项目特有的好习惯**：先按 `docs/HOW_TO_WRITE_CONSTITUTION.md` 由人起草宪法，**再**用 `speckit-constitution` 做一次「校验 pass」，而不是让 AI 主笔。
- **边界**：这是安装清单，不是集成验证记录；命令序列缺 `checklist` / `converge`，属较早期版本写法，不能当现行权威。

### 资料 9｜中文社区实操两篇

| 资料 | 关键经验 |
|---|---|
| V2EX《记录下 spec-kit + codex 的首次体验》<https://global.v2ex.co/t/1173601>（2025-11-18） | 一天拉扯 80 多次；**spec/plan/clarify 都应通过 prompt 反复驱动，不要手改生成文档**；spec 阶段要写足细节，避免一句话需求；产出后逐条看 US / FR；implement 按 checklist 的 phase 多轮推进，setup 阶段最易出问题；也提到官方提示词全英文、token 消耗大 |
| hicalvin《试用 Spec Kit 的流水线式开发体验》<https://hicalvin.github.io/tech/2025/09/rise_of_genai_27_try_spec-kit>（2025-09） | 适合 MVP／后台管理／表单页／流程试点，不适合算法创新与需求游移的探索；**推荐半自动**：在 `/implement` 生成改动前、合入重要任务前必须人工过一眼；Plan 后裁剪省 token：必需验收项与加分项分开、非功能需求只留关键指标、文档生成轻量化、在 `/tasks` 标注「暂缓」防误触发；作者用 GPT-5 做 specify/plan、Claude Sonnet 4 做 implement |

### 2.10 检索到但**不采信**的资料（说明取舍）

`sjxi.cn`《用 Multica 让编码 Agent 不再失忆》、`hqwc.cn`《多智能体协作平台 Multica 实战》、`txtmix.com`、`chenxutan.com` 等文章给出「准确率接近 100%（基于 50 次实验）」「`agents.yaml` 自动注册」「`max_iterations` 配置」等说法，但**无原始实验记录、无可复核仓库路径，且 `agents.yaml` / `max_iterations` 与本地 v0.7.2 源码的 CLI/API 形态不符**。按「先取证后判断」，仅作为背景阅读，**不作为方案依据**。同理，`guoxudong.io` 的中文介绍引用的是 v0.10.2 与 105 扩展/22 预设的旧快照，时效已被官方 1.0 README 覆盖。

---

## 三、可行性与约束基线（先看约束，再看流程）

| 约束 | 事实 | 对方案的影响 |
|---|---|---|
| 本机现网版本 | `实例-1` 为 v0.7.1 + 补丁；本地源码 v0.7.2 | project workflow / `--stage` / worktree 能力**在现网未验证**，方案需有降级路径 |
| 已有智能体 | `bowei-agent-work` 工作区共 5 个：Mika（系统内置）+ 方案架构师(dsh) / 方案审核官(codebuddy) / 开发工程师(opencode) / 测试工程师(traecli) | 可复用，不必从零建；但需新增「队长」与「独立 reviewer」角色 |
| 已有技能 | 11 条：`g-` 通用 7 条 + `p-` 项目专属 4 条（`p-bowei-architecture/conventions/domain/verify`） | 直接承担「分层 Constitution」的项目层；`g-acceptance-criteria`、`g-critical-review`、`g-verification-before-completion` 正好对应 Spec Kit 门禁 |
| 技能作用域 | `skill` 表只有工作区级，靠 `g-`/`p-` 前缀 + `config.scope` 区分 | Spec Kit 的阶段技能须按 `p-` 项目级建，不落用户级 |
| 写操作契约 | 所有读写 API 都需 `?workspace_id=<uuid>`；`PUT /api/agents/{id}/skills` 缺参直接 400 | 批量建角色脚本必须统一带参并回读子资源 |
| 执行位置 | agent 实际工作目录在 `E:\Multica\workspaces\<ws-slug>-<wsid>\<task>\workdir` | **不是** `E:\WorkBuddy\Multica`；规格产物不能写在文档工作区里 |
| 工作区根 | 根下不能放归档目录（GC 会清理无 `.gc_meta.json` 的目录） | 规格仓若放根内必须挂在项目资源上，不能自建裸目录 |
| 用户红线 | 不执行 git 提交（人工执行）；批量改动走「只读扫描 → dry-run → 确认 → 执行」；文档只出 MD | 见 §四冲突说明 |

---

## 四、核心工程冲突（**需先裁决，不自行取舍**）

### 4.1 冲突一：Spec Kit 产物连续 vs Multica run 隔离

| 项 | 说明 |
|---|---|
| 现象 | `spec.md` / `plan.md` / `tasks.md` / `.specify/` 必须在同一目录被多个阶段**顺序读写**；Multica 每个 run 默认落在自己的 workdir，`worktree` 模式更是每 task 一份副本 |
| 源码依据 | `references/projects.md`：`in_place` 一次一个任务；`worktree` 每 task 独立 worktree，「Every task of one conversation shares that branch… each turn's worktree starts from the previous turn's work」 |
| 候选 | ① 规格仓单独挂 `local_directory` + `in_place`（共享、串行、最稳）；② `github_repo` 资源 + 每阶段 commit/push（可并行，但**要 git 提交**）；③ 规格仓 `worktree` 模式（需验证不同 agent 是否共享同一 conversation）；④ 每阶段把产物贴到 issue 评论、下阶段重新落盘（不依赖共享目录，但要写注入步骤） |
| 推荐 | **试点用 ①**，把「规格仓」与「代码仓」拆成两个项目资源：规格仓小、串行无所谓；代码仓保持现有隔离方式。验证通过后再评估 ③ |
| 未验证 | 【推断】不同 agent 在同一 issue 上是否共享 conversation 分支 → 验证方式：在规格仓连派两个不同 agent，第二个 run 里 `git log -1` 与 `ls specs/` 看能否看到第一个的产物 |

### 4.2 冲突二：git 提交授权（**与用户已声明红线直接冲突**）

- 用户工作纪律：**不执行 git 提交（人工执行）**。
- 若采用 4.1 候选 ②（每阶段 commit/push 传递 artifacts），Multica agent 必须自行提交；资料 1 的 stage 实测里 Codex 确实做了 `git commit`。
- **影响评估**：不让提交 → 只能用串行共享目录或评论交接，阶段并行度下降；让提交 → 与红线冲突，且引入「谁审 agent 的 commit」问题。
- **本方案处理**：**不自行取舍**。默认按 ①（不提交）设计；是否对「规格仓」开一个例外（仅 `specs/**`、`.specify/**`，由人工统一提交）请用户裁决。

### 4.3 冲突三：Spec Kit skills 在四个 runtime 上的调用语法

- 官方命令写法因 agent 而异：文档写 `/speckit.*`，Copilot skills 模式写 `/speckit-*`，Codex 写 `$speckit-*`，Kimi 写 `/skill:speckit-*`。
- 本工作区四个 runtime 是 `dsh` / `codebuddy` / `opencode` / `traecli`，【推断】至少有部分不在 Spec Kit 官方约 30 个 integration 列表内。
- **验证方式**：在试点仓库跑 `specify init --here --integration <key>` 逐个试探；或 `specify integration status` 看支持清单。
- **规避设计**：**不强依赖 slash command 语法**。把每个阶段「读哪些文件、产出什么、门禁是什么」写进 agent 的 `instructions`，让 agent 直接读写 `specs/<id>/` 下的 Markdown；Spec Kit 的 templates / skills 作为可选的模板与脚本来源。这样多 runtime 差异被收敛到「读写文件」这一共同能力上。

### 4.4 冲突四：半自动门禁 vs stage 自动放行

- 资料 1 实测：stage 屏障靠子 issue 进入 `in_review` 自动放行；资料 5 论证：每阶段不设门禁质量累乘降到 33%。
- 若直接照搬全自动 stage，`in_review` 会被当成「已通过」而放行走，**等于取消门禁**。
- **方案处理**：把「agent 自检通过」与「人工/独立 reviewer 放行」拆成两个状态：agent 交付停在 `in_review`；由**独立 reviewer 小队**复核并给出放行结论后，才由人（或显式授权）推到下一阶段。绝不把 `in_review` 自动等同于验收通过。

---

## 五、推荐工作流程（Spec Kit 阶段 × Multica 承接）

### 5.1 阶段总表（先表后说明）

| 阶段 | Spec Kit 命令／动作 | 主要产物 | 门禁（阻断条件） | Multica 承接 | 主责智能体 |
|---|---|---|---|---|---|
| P0 宪法 | `constitution` + 人起草 | `.specify/memory/constitution.md` | 人（资深）签字；`p-*` 技能与宪法一致 | Project description / 项目资源 + 技能 | 人 + 方案架构师 |
| P1 规格 | `specify` | `specs/<id>/spec.md`（含 AC 编号） | 业务方确认 What/Why；不写技术栈 | Issue 正文 + 一条交接评论 | 规格撰写（方案架构师） |
| P2 澄清 | `clarify`（可多次） | 更新后的 `spec.md` | 无未决歧义 | 同一 Issue 的评论链 | 规格撰写 + 人 |
| P3 需求质量清单 | `checklist` | `checklists/*.md` | 评审者判定 `[x]`；**实现者不得勾** | 独立 reviewer 的评论 | 方案审核官 |
| P4 技术方案 | `plan` | `plan.md` + API 契约 | 架构/资深评审通过，锁定为契约 | Issue 状态列 handoff | 方案架构师 |
| P5 任务拆解 | `tasks` | `tasks.md`（含并行标记） | 每个任务有路径/对应 AC/完成条件 | 子议题（可按 stage 分组） | 方案架构师 |
| P6 一致性分析 | `analyze` | 只读报告 | 报告 clean；否则回退到 P1/P4/P5 重跑 | 审核官评论（不改文件） | 方案审核官 |
| P7 实现 | `implement` | 代码 + 变更清单 | 每 phase 后自检；checklist 未勾须询问 | 子议题 `--stage` | 开发工程师 |
| P8 收敛 | `converge` | `Converged` 或追加任务 | 循环至 Converged；**不等于测试通过** | Issue 评论 | 方案审核官 |
| P9 独立验收 | 真跑测试 + 三方 reviewer | `validation.md`（本工作区约定，非官方产物） | 每个 AC 有证据；失败/未验证分开 | **Squad fan-out** | 验收小队 |
| P10 交付 | 人工 sign-off | 验收结论 + 遗留项 | 人把 issue 推 `done` | 人 | 人 |

### 5.2 流程要点说明

1. **P0 是唯一跨需求复用的阶段**，且按资料 5、7 必须人主导：先清理仓库过期 `.md`，再由资深工程师写组织基线＋项目层，`speckit-constitution` 只做校验 pass（资料 8 的做法）。本工作区直接用 `p-bowei-architecture` / `p-bowei-conventions` / `p-bowei-domain` 作为项目层，`g-*` 作为组织基线。
2. **AC 编号贯穿全链**：`AC-001…` 在 P1 定义，P4 说明如何兑现，P5 挂到任务，P9 逐条贴证据；需求变更时只从受影响层回拉，旧证据保留但标记「仅适用旧版本」（资料 4）。
3. **门禁不靠 Markdown 声明**：资料 4/5 都指出「把『必须验收通过』写进任意 md 不会变成能阻止错误代码的测试」。因此每道门禁都绑定一个**独立的 run + 可复核的评论产物**，并明确「谁有权放行」。
4. **P3 与 P6 天然对应已有角色**：`checklist` 的需求质量清单、`analyze` 的只读一致性检查，与 `g-critical-review`、`g-acceptance-criteria` 的取证式评审同构，不需要新建能力。
5. **P9 是资料 1 与资料 4 的交汇点**：资料 1 证明独立上下文能抓到真错误，资料 4 给出三个 reviewer 分工但明确「尚需试行」。因此 P9 按资料 4 的建议**先只上两个 reviewer + 一个实现 agent**，记录「是否发现不同类型问题」与耗时，再决定是否扩到三个。
6. **不使用 `/speckit-converge` 的 `Converged` 作为交付判据**：官方明确它只是一次检查结论，不替代测试证据或用户验收。

### 5.3 三种 Multica 编排机制的选用（**推荐组合，不抛给用户选**）

| 机制 | 适合 | 本方案用途 | 代价／限制 |
|---|---|---|---|
| **Project workflow**（状态列 + handler + step instructions） | 阶段顺序确定、每步负责人确定 | **主干**：P1→P4→P5→P7→P9 映射为状态列，进入列即 reassign 并起 run | 【源码】v0.7.2 **CLI 无对应命令**，需 UI/API；现网是否可用待核；「A run works one step」，必须自己改状态才交接 |
| **Staged 子议题**（`issue create --parent --stage N --assignee`） | 同阶段内并行实现、按屏障放行 | P7 的多个实现任务；同 stage 全完成后唤醒父 issue | 【源码】`--stage` 在 v0.7.2 CLI 存在；放行靠 `in_review`，需按 §4.4 加独立放行，不能裸用 |
| **Squad**（leader 只路由） | 建 issue 时无法确定负责人、需要按内容分派 | **P9 验收小队**：leader 按 reviewer 结论 fan-in 汇总；以及需求入口的分流 | 官方明确「范围明确时直接派给对应 agent」，不要滥用；leader 每轮要写 `squad activity`，`done` 归人 |

**推荐组合**：主干用 project workflow（若现网不支持则降级为 staged 子议题 + 显式改派），P9 用 squad，P7 并行用 stage 屏障。理由：主干是确定性顺序，squad 的价值恰在「不确定谁来做」的验收分发上；两者混用符合官方各自适用条件。

---

## 六、智能体方案

### 6.1 角色总表（复用 4 个 + 新增 3 个）

| 角色 | 状态 | runtime（建议） | 职责 | 绑定技能 | 禁止 |
|---|---|---|---|---|---|
| `规格撰写员` | **复用**方案架构师，`instructions` 增加 P1/P2 段 | dsh（保持） | 把议题写成含 AC 编号的 `spec.md`；反复 `clarify`；**只写 What/Why** | `g-repo-forensics`、`g-acceptance-criteria`、`p-bowei-domain`、`p-bowei-architecture` | 写技术栈、估工期、写实现代码 |
| `方案审核官` | **复用** | codebuddy（保持） | P3 需求质量清单、P4 评审、P6 只读一致性、P8 收敛检查 | `g-critical-review`、`g-repo-forensics`、`g-acceptance-criteria`、`p-bowei-conventions` | 改文件（analyze 只读）、自行勾 checklist、无证据意见 |
| `开发工程师` | **复用** | opencode（保持） | P7 按 `tasks.md` 分 phase 实现，每步自检，产出变更清单 | `g-tdd`、`g-root-cause-tracing`、`g-verification-before-completion`、`p-bowei-conventions`、`p-bowei-verify` | 超范围重构、为了让测试过改测试、自行改设计 |
| `测试工程师` | **复用** | traecli（保持） | P9 从验收标准正向设计用例，真跑并留证据 | `g-tdd`、`g-testing-anti-patterns`、`g-verification-before-completion`、`p-bowei-verify`、`p-bowei-domain` | 用实现反推用例、无断言「验证」、把偶发失败当通过 |
| `SDD 队长` | **新增** | 需与成员不同（建议 codebuddy 之外任选一个可用 runtime） | 只路由：读 issue → 用精确 mention 委派 → 写 `squad activity` → 停止；汇总验收分歧；**不实现、不评审、不关单** | `g-critical-review`（仅用于判分歧证据）、`p-bowei-conventions` | 自己干活、把父 issue 推 `done`、用纯文本 `@名字` |
| `需求符合性 reviewer` | **新增** | 与实现不同 | 对照 `spec.md` 逐条核 AC，给「通过/失败/未验证」+ 证据 | `g-acceptance-criteria`、`g-repo-forensics`、`p-bowei-domain` | 修改业务代码、依据实现自述判断 |
| `代码审查 reviewer` | **新增** | 与实现不同 | 查代码缺陷、权限、回归风险，给 `file:line` | `g-critical-review`、`g-root-cause-tracing`、`p-bowei-architecture`、`p-bowei-conventions` | 改代码、把风格偏好当阻断项 |

> **独立性依据**：本工作区既有设计已把四角色分跑四个不同 runtime，资料 1 也用三个不同 CLI 验证「独立上下文」的价值。新增的 reviewer 必须继续与实现 agent 不同 runtime；资料 4 同时提醒「换不同模型也不能保证消除共同盲点」，所以独立性只是必要条件，不是充分条件。

### 6.2 技能增量（仅 3 条，全部项目级 `p-`）

| 技能 | 内容 | 为什么是项目级 |
|---|---|---|
| `p-speckit-artifacts` | 规格仓目录约定、`specs/<id>/` 命名、AC 编号规则、`validation.md` 模板、各阶段读写清单 | 含具体路径与仓库约定 |
| `p-speckit-gates` | 每道门禁的判据、谁有权放行、失败回退到哪个阶段、证据格式 | 含团队流程与本项目红线 |
| `p-speckit-handoff` | Multica 交接契约：精确 mention、评论格式、`in_review` 语义、`squad activity` 写法、状态变更命令 | 含本项目工作区与 CLI 用法 |

> 按本工作区「技能归属四问」，这三条换仓库就要改，因此**不得建到用户级**；也不要把本次检索结论写成技能（那属于一次性总结，应进 `docs\日志`）。

### 6.3 instructions 写法（沿用官方模板五段式）

沿用本工作区已确认的官方模板范式：① 角色一句话 ② 编号工作步骤 ③ 优先级排序 ④ 输出格式 ⑤ 显式负面清单。
新增要求：每个角色的 instructions 必须写明**本阶段的调用语法**（见 §4.3）与**「越界即停」**——发现上游产物缺陷时停下回退，不自行修补。

---

## 七、小队方案

### 7.1 编组总表

| 小队 | Leader | 成员 | 触发条件 | 交付判据 |
|---|---|---|---|---|
| `SDD 规格小队` | `SDD 队长` | 规格撰写员、方案审核官、人（业务方） | 新需求入口、需求范围不明 | 规格与清单通过 P3，产出可锁定的 `spec.md` + `plan.md` |
| `SDD 交付小队` | `SDD 队长`（可同一 leader 兼两个小队） | 开发工程师、测试工程师、`需求符合性 reviewer`、`代码审查 reviewer`、人 | 进入 P9 | 三类结论汇总，每个 AC 有证据，`done` 由人给 |

### 7.2 Leader 的路由规则（写进 squad instructions）

```text
1. 需求未定 AC → 派 规格撰写员；AC 已定但未过需求质量清单 → 派 方案审核官。
2. 方案/清单已通过 → 派 开发工程师（按 stage 子议题并行）。
3. 实现交付 → 同时派 测试工程师 + 需求符合性 reviewer + 代码审查 reviewer（fan-out）。
4. 三方结论回来 → 汇总分歧与未验证项；有可稳定复现缺陷 → 派回 开发工程师修复并安排复验；
   证据充分 → 把父 issue 推 in_review 并 @人 请求 sign-off。
5. 任何一轮都不得把父 issue 推 done；不得自己改业务代码。
```

> 必须用 UI 选择器或 roster 里的精确 mention markdown；CLI 评论里的纯文本 `@名字` 不派发（资料 1 实测）。

### 7.3 交接物与状态契约

| 移交物 | 产出者 | 验收者 | 不合格时 |
|---|---|---|---|
| `spec.md`（含 AC 编号） | 规格撰写员 | 方案审核官 + 人 | 退回 `clarify`，不进 plan |
| 需求质量清单 / analyze 报告 | 方案审核官 | SDD 队长 | 回退到拥有该问题的上游阶段重跑，直至 clean |
| 锁定的 `plan.md` + `tasks.md` | 方案架构师 | 方案审核官 | 缺 AC 映射或完成条件则退回 |
| 代码 + 变更清单 | 开发工程师 | 测试工程师 + 两 reviewer | 缺陷单（可复现）派回实现 |
| `validation.md` 证据表 | 测试工程师 | 人 | 「未验证」不得写成「通过」 |
| `done` | **人** | — | 不由任何 agent 或 leader 给出 |

---

## 八、落地步骤（严格按「只读 → dry-run → 确认 → 执行 → 回读」）

| 步 | 动作 | 性质 | 校验 |
|---|---|---|---|
| 1 | 核实现网 3100 的实际能力：`/health` commit、migration 版本、`multica issue create --help` 是否含 `--stage`、`/api/issue-workflows` 是否可用 | **只读** | 记录原始输出，判断用主干方案还是降级方案 |
| 2 | 在试点仓库试 `specify init --here --integration <key>` × 4 个 runtime，记录哪些官方支持、哪些只需文件读写 | **只读/临时**（产物进 `temp/`） | 形成语法对照表，决定 §4.3 走哪条路 |
| 3 | 建规格仓资源：确定是 `in_place` 还是 `worktree`，挂到项目；不碰代码仓配置 | 需确认 | `project resource list` 回读 |
| 4 | 写 3 条 `p-speckit-*` 技能 + 3 个新 agent 的 instructions，生成 dry-run 脚本 | **dry-run** | 脚本默认不写，`-Execute` 才落库 |
| 5 | **请用户确认**后执行创建；所有 API 读写带 `?workspace_id=` | 变更 | 回读 `GET /api/agents`、逐个 `skills list` 核对数量与中文无乱码 |
| 6 | 建小队与 project workflow，填 roster 与路由规则 | 变更 | UI/API 回读 leader、成员、role description、squad instructions |
| 7 | 用一个「单人 1–5 天」规模的中等需求跑完整一轮，记录每阶段耗时、门禁拦截数、reviewer 是否发现**不同类型**问题 | 试点实测 | 对照资料 1 的 8 分钟三棒、资料 5 的 20–40% 返工率，判断值不值得推广 |

> 步骤 1、2 未出结果前，**不建任何智能体、不改任何配置**。本轮工作只产出本方案文档。

---

## 九、风险与需用户裁决事项

| # | 事项 | 影响 | 需要用户决定 |
|---|---|---|---|
| 1 | **git 提交授权**（§4.2） | 不授权 → 规格仓只能串行共享；授权 → 与「不执行 git 提交」红线冲突 | 是否给「规格仓仅 `specs/**`、`.specify/**`」开例外，且由谁审这些提交 |
| 2 | **现网版本能力**（§4/§三） | v0.7.1+补丁是否具备 project workflow / `--stage` / worktree 未验证 | 是否允许登机只读核实（不重启、不升级） |
| 3 | **是否升级自部署实例** | 若现网缺能力，主干方案要降级为 staged +  squad | 本方案**不建议**为落地 Spec Kit 而升级；升级会打断在跑任务，需单独裁决 |
| 4 | **试点范围** | 全量铺开会让 4 个既有角色同时改 instructions，影响正在跑的任务 | 是否同意先只在一个新项目／一个中等需求上试点 |
| 5 | **成本** | Spec Kit 每阶段携带大量上下文，社区反馈 token 消耗大；资料 5 证明弱模型会显著抬升返工 | 是否接受 P1/P4 用更强模型、P7 用现有模型；是否设单需求 token 上限 |
| 6 | **「尚需试行」的诚实边界** | 资料 4 明确 Spec Kit 多 reviewer 分工未实测；资料 1 的 Multica 成果不能当 Spec Kit 成果 | 试点结论须按【实测】单独记录，禁止把两者成效合并汇报 |

---

## 十、参考链接汇总

| 资料 | URL |
|---|---|
| Multica 官方教程 | <https://www.multica.ai/docs/tutorial> |
| Multica Squads 文档 | <https://www.multica.ai/docs/squads> |
| Multica Core concepts | <https://www.multica.ai/docs/concepts> |
| GitHub Spec Kit 仓库 | <https://github.com/github/spec-kit> |
| Spec Kit SDD 命令参考 | <https://github.github.io/spec-kit/reference/agentic-sdd.html> |
| Spec Kit Workflows overview | <https://github.github.io/spec-kit/workflows/overview.html> |
| puppylpg：Multica 多 agent 流水线实践 | <https://puppylpg.github.io/ai/2026/08/20/multica-multi-agent-pipeline/> |
| puppylpg：Spec Kit 串起需求/实现/验收 | <https://puppylpg.github.io/posts/2026/09/09/spec-kit-codex-workflow> |
| EPAM：brownfield Spec Kit | <https://www.epam.com/insights/ai/blogs/using-spec-kit-for-brownfield-codebase> |
| Microsoft：企业级扩展 Spec Kit | <https://developer.microsoft.com/blog/from-spec-first-to-enterprise-ready-extending-github-spec-kit/> |
| machbuilds/atom INSTALL.md | <https://github.com/machbuilds/atom/blob/main/INSTALL.md> |
| V2EX：spec-kit + codex 首次体验 | <https://global.v2ex.co/t/1173601> |
| hicalvin：Spec Kit 流水线试用 | <https://hicalvin.github.io/tech/2025/09/rise_of_genai_27_try_spec-kit> |
| 本地源码（一手） | `D:\GoProjects\multica` @ `v0.7.2` / `f05a525ac` |

---

## 十一、落地执行结果（2026-11-12）

> 详细 ID、回读数据与踩坑见 `docs\智能体_角色设计与创建.md` §七 与 `docs\日志_2026-11-12.md`。

**已完成**：3 条 `p-speckit-*` 技能、3 个新智能体（SDD 队长 / 需求符合性 reviewer / 代码审查 reviewer）、2 个小队、1 个工作流 `SDD SpecKit`（11 列），既有 4 角色的 instructions 追加「SDD 流水线职责」段。全部回读校验通过。

**五条事实校正（本文档前文的旧表述按下表作废）**：

| 前文说法 | 实测（2026-11-12） |
|---|---|
| 本地 CLI 0.7.2 | **CLI 0.8.2**（`b7f8efcaa`） |
| §5.3「CLI 无 workflow 子命令」 | **已具备** `multica workflow create/get/list/update/delete/handoff` 与 `project workflow get/set` |
| 四角色分跑四个 runtime | **现网仅 1 个 runtime**（`80a8117d` opencode，offline），7 角色全绑它；独立性只剩「独立 run + 独立上下文」 |
| §5.3 / §7.1「P9 挂 squad」 | **handler 不接受 squad**（只收 agent / member / project_lead），已改为挂 `SDD 队长` 做三方 fan-out |
| 服务端 commit `aec9b0b1` | `/health` 现返回 `commit: "unknown"`；三入口指纹仍一致 |

**未做（需裁决，不在本轮授权范围）**：

1. **工作流未绑项目**（`project_ids: []`）。`project workflow set 3290c159 481fe457 --dry-run` → `affected_issues: 0`，技术上零影响，但「让现有项目改走 11 列 SDD 看板」属 §九-4 试点范围取舍。
2. **daemon 当前 `stopped`**、runtime `offline`：不启动 daemon，任何工作流/智能体都不会真正跑起来；启动属「不擅自重启」红线。
3. **试点未跑**（§八 步骤 7）：需选一个「单人 1–5 天」规模需求，记录每阶段耗时、门禁拦截数、两个 reviewer 是否发现**不同类型**问题。
4. **git 提交授权**（§4.2 / §九-1）仍未裁决；本轮按「不提交」设计，规格仓走 `in_place` 串行共享，未产生任何 commit。
