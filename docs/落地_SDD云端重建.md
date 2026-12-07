# SDD 资产云端重建记录（2026-11-12）

> 背景：客户端启动后看不到 SDD 工作流与智能体。根因是**客户端连的是云端 `https://api.multica.ai`，而 11-12 上午的资产写进了自部署 `http://10.1.6.137:3100`**，两个实例数据完全隔离。经裁决改为在云端重建，并清理旧资产。

- 目标实例：`https://api.multica.ai`
- 工作区：`AI造价工作台` / `c41eaa55-8ffc-49a0-aee9-f2a46c74353e`
- 源基线：自部署 `Ework工作区` / `785513ef-daae-4c51-9fe8-432504afc23e`

## 一、根因取证

| 证据 | 内容 |
|---|---|
| 客户端活跃 daemon | `desktop-api.multica.ai`，pid 29984，日志 16:29 仍在心跳 |
| 客户端本地存储 | 仅含 `c41eaa55`（AI造价工作台）与 `ef4c76e8`（MPP），**无 `785513ef`** |
| 两个实例的 `/health` | `10.1.6.137:3100`、`192.168.2.214:3100`、`192.168.2.214:3180` 三个入口 `started_at` 与 pid 完全一致，是同一自部署实例 |
| 自部署 runtime | 唯一一个 `Opencode (TST-liuyue)` **offline**，last_seen 2026-10-30（停摆 13 天） |
| 云端 runtime | `Opencode` / `Trae` **online**（2026-11-12 08:30） |

结论：自部署那套即使切过去也跑不起来；云端才是可执行环境。

## 二、执行前的清理（均经确认）

### 2.1 issue 全部转 cancelled（23 个，6 个原已 cancelled）

- 29 个 issue：17 done、6 cancelled、1 in_progress、2 in_review、3 todo
- 命令统一带 `--no-start`，**避免触发 29 个 agent run**
- 结果：23 成功 / 0 失败；回读 29 个全部 `cancelled`
- 硬删与 cancelled 的差异：cancelled 保留评论、run 记录、timeline，可随时改回；硬删不可逆

### 2.2 A1–A7 归档（软删，可 `agent restore`）

| 角色 | ID | 结果 |
|---|---|---|
| A1 研发总管 | `a99f9ed2-10cd-4d16-990a-1a3f220901bd` | 已归档 |
| A2 架构设计 | `7e81e6d0-2ed5-4161-ba83-0f7240e197d7` | 已归档 |
| A3 代码实现 | `2c32a74e-96f9-4f28-ac98-dfd9ee4d950f` | 已归档 |
| A4 契约集成 | `d895e830-8b65-4780-9402-f9982d21a8e4` | 已归档 |
| A5 代码评审 | `f91dc0e6-efa3-4ccf-ae6f-b921d5c1a176` | 已归档 |
| A6 CI 交付 | `16158325-5628-487b-84de-be8dbcb12aa5` | 已归档 |
| A7 度量 | `7bb72425-06a1-4479-9adc-7f02b8e80841` | 已归档 |

`bowei 自动化小队`（`95f32177`）已删除（`squad delete` 同样是 archive 语义）。

**保留**：`Mika`（系统级）、`项目执行计划助手`（`2ff0eeab`，非 A 系列，绑 3 条 grilling 技能，另有用途）。

## 三、重建结果

### 3.1 技能（14 条从自部署迁移，云端技能总数 17）

| 类别 | 技能 | 云端 ID 前缀 |
|---|---|---|
| 通用 `g-*` | g-acceptance-criteria | `f9df24ba` |
| | g-critical-review | `7c86d22a` |
| | g-repo-forensics | `84edbd99` |
| | g-root-cause-tracing | `6a786a4b` |
| | g-tdd | `8b3b8055` |
| | g-testing-anti-patterns | `7b666089` |
| | g-verification-before-completion | `c164b831` |
| 项目 `p-bowei-*` | p-bowei-architecture | `4724ce1e` |
| | p-bowei-conventions | `e01db7e2` |
| | p-bowei-domain | `ab57dc14` |
| | p-bowei-verify | `a03565ae` |
| 规格驱动 `p-speckit-*` | p-speckit-artifacts | `716a6fd2` |
| | p-speckit-gates | `9aa82131` |
| | p-speckit-handoff | `f5a63c27` |

原有 3 条 `grilling` / `grill-me` / `grill-with-research` 保留。

### 3.2 智能体（7 个，全部 `idle`，runtime `c91153ef` Opencode）

| 角色 | ID | instructions | 技能数 |
|---|---|---|---|
| SDD 队长 | `c7269ca4-1e9b-4992-bc0a-b3d8ee31380c` | 2154 | 4 |
| 方案架构师 | `b001af10-8bcd-4776-9c62-ffdf48d0cd3a` | 2091 | 4 |
| 方案审核官 | `f96e02fe-2f92-452e-b1e7-3b6181607d29` | 2266 | 5 |
| 开发工程师 | `16b4d089-3004-419d-9275-633dfdd88acf` | 1959 | 5 |
| 测试工程师 | `c2ef4188-fc02-444f-afce-ba12b4fa4e16` | 1852 | 6 |
| 需求符合性 reviewer | `176b1453-9eba-4b96-af1b-1f009ac412e8` | 1516 | 5 |
| 代码审查 reviewer | `7fbc8dbc-6085-4dc6-ac4c-f9e87b0ce30d` | 1338 | 5 |

全部 `max_concurrent_tasks=2`、`visibility=workspace`、instructions 无 U+FFFD。

### 3.3 小队（2 个，共用 SDD 队长为 leader）

| 小队 | ID | 成员数 | 成员 |
|---|---|---|---|
| SDD 规格小队 | `8b015585-651e-4d3d-9dc5-92189369c384` | 4 | 队长 + 方案架构师 + 方案审核官 + 需求符合性 reviewer |
| SDD 交付小队 | `0f77a79b-ce40-4b9c-9566-f0dae4f5dbf4` | 5 | 队长 + 开发工程师 + 测试工程师 + 需求符合性 reviewer + 代码审查 reviewer |

成员数含 leader（服务端自动计入）。

### 3.4 工作流 `SDD SpecKit`（`2bcc239d-6b9b-4e6b-aa9c-0ef97340546b`，11 列）

| 列 | key | handler | next | back | instructions |
|---|---|---|---|---|---|
| backlog / todo | 内置 | — | — | — | — |
| SDD-Spec 规格 | `sdd_spec` | 方案架构师 | sdd_plan | — | 180 |
| SDD-Plan 方案 | `sdd_plan` | 方案架构师 | sdd_gate | — | 129 |
| SDD-Gate 门禁 | `sdd_gate` | 方案审核官 | sdd_build | sdd_spec | 204 |
| SDD-Build 实现 | `sdd_build` | 开发工程师 | sdd_verify | — | 120 |
| SDD-Verify 验收 | `sdd_verify` | SDD 队长（fan-out 三方） | in_review | sdd_build | 699 |
| in_review / blocked / done / cancelled | 内置 | — | — | — | — |

- `is_default: false`，**Default 工作流仍 7 步未被污染**（回读确认）
- 5 个自定义状态已建：`sdd_spec/plan/gate/build/verify`，category 均为 `in_progress`
- 已绑定项目 `bowei-agent-work 研发`（`97906b09`）：`uses_default: false`；绑定前 dry-run `affected_issues: 0`

## 四、两条实现要点（可复用）

1. **自定义状态必须先声明**：`workflow create` 的 steps 里若直接写 `status_key: "sdd_spec"` 会报 `status "sdd_spec" does not exist`；必须用 `{"new_status": {"name": "SDD-Spec 规格", "category": "started"}}`，key 由 `slugify(name)` 派生。
2. **`slugify` 只保留 ASCII**（源码 `internal/issuestatus/issuestatus.go`）：非字母数字一律折叠成单下划线、首尾下划线裁掉。所以 `"SDD-Spec 规格"` → `sdd_spec`（中文被吞、空格被折叠），若只用中文名会退化成 `started_2` 这类不可读 key。

## 五、备份与回滚

| 内容 | 路径 |
|---|---|
| 9 个智能体完整 JSON | `temp\backup_20261112_cloud\agents\` |
| Default 工作流 / 旧小队 / 29 issue 快照 | `temp\backup_20261112_cloud\*.json` |
| 29 issue 的评论/timeline/run（87 文件、69 评论、252 事件、45 run） | `temp\backup_20261112_cloud\detail\` |
| 3 条原技能正文 | `temp\backup_20261112_cloud\skills\` |
| 14 条技能导出源 | `temp\skills_export\` |

回滚命令：

```bash
# 恢复某个被归档的角色
multica --profile desktop-api.multica.ai --workspace-id c41eaa55-8ffc-49a0-aee9-f2a46c74353e \
  agent restore <agent-id>

# 项目切回 Default 工作流
multica ... project workflow set 97906b09 87162c6d
```

## 六、未做（需另行裁决）

1. **29 个 issue 的恢复**：全部处于 `cancelled`，如需恢复历史看板需逐条改回原状态（原状态见 `issues_all.json`）。
2. **自部署实例未动**：`10.1.6.137:3100` 的 `Ework工作区` 仍保有旧的一套 SDD 资产（8 智能体 / 2 小队 / SDD SpecKit），其 runtime 仍 offline。两套并存，后续改动需明确以哪一侧为准。
3. **试点未跑**：本次只完成配置落地，尚未用真实需求跑一轮 P1–P9，门禁拦截数与双 reviewer 分工效果待验证。
