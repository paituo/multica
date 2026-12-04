# 方案：变更面板的"三类提交"视图（未提交 / 未推送 / 已推送）

> 状态：**已实现（形态 A）**。实现记录与偏离说明见 `docs/日志_2026-12-04.md` §7。
> 日期：2026-12-04 ｜ 适用：`apps/desktop` 任务探查窗口的 Source Control 视图
> 关联日志：`docs/日志_2026-12-04.md`（第二轮 §6、第三轮 §7）

---

## 一、现状（实测）

任务窗口的"变更"面板目前是两段，按仓库各一份：

| 段 | 数据来源 | 看到的内容 |
|---|---|---|
| 变更列表 | `gitStatus` → `collectWorktreeChanges` | 未提交改动（`git status --porcelain` + `diff HEAD`），按 暂存/未暂存 分组 |
| 图表 | `gitLog` → `collectLog` | 最近 50 条提交（`git log -n 50`），只带 ref 徽标（`master` / `origin/...`） |

**缺口**：`git log` 不区分"这条提交推没推出去"。截图里 `workdir` 干净、图表列出 6 条 `master` 提交，
但读者无法判断这些提交是否已出现在远端，更看不出哪些是"本分支专有、且已推送"的内容。

另有一个已存在但只服务 `project` target 的能力：`collectBranchChanges`（`explorer-ipc.ts:438`）用
"基线提交 → 分支"的 diff 列出本分支改动。`worktree` target 完全用不到它，这正是用户说"这项没有"的地方。

---

## 二、目标

同一个仓库 section 内，把提交按"与远端的关系"分成三组，且每组都能展开文件、点开 commit diff：

1. **已修改未提交** —— 现有变更列表（不动）。
2. **已提交未推送** —— `@{upstream}..HEAD`。
3. **已推送（本分支专有）** —— `merge-base(HEAD, @{upstream})..@{upstream}`，即已经出现在远端、
   但只存在于本分支的提交。合并进 `origin/main` 之后它们会自然消失，符合"专有"语义。

第三组是用户明确缺失的那一项。三者合起来回答："我到哪一步了、哪些已经发出去了"。

---

## 三、数据可得性（命令与边界）

| 项 | 命令 | 失败时的语义 |
|---|---|---|
| 上游 | `rev-parse --abbrev-ref --symbolic-full-name @{upstream}` | 无上游（新分支未 push）→ `upstream=null` |
| 领先/落后 | `rev-list --left-right --count @{upstream}...HEAD` | 同上 → 都为 0 |
| 未推送列表 | `log -n N --format=… @{upstream}..HEAD` | 无上游时退化为 `base..HEAD` |
| 已推送专有 | `log -n N --format=… <base>..@{upstream}` | 无上游 → 空 |
| 基线 `base` | `merge-base HEAD <origin/HEAD｜origin/main｜origin/master>`，依次回退；都没有再退化为 `@{upstream}` | 全无 → 只显示第一、二组 |

> **实现时修正**：初稿把 `base` 写成 `merge-base HEAD @{upstream}`，这在**已同步**时等于 HEAD，
> `base..@{upstream}` 恒为空——最该看到清单的时刻反而清空。现行实现以默认分支岔点作 `base`，
> 提交合并进默认分支后才自然消失，与"本分支专有"一致。

已覆盖的边界：

- **detached HEAD**：`currentBranch()` 已返回 `null`，此时只显示第一组 + 全量历史，不猜上游。
- **多仓库**：每个 `repoId` 独立算，符合现有"一仓一段"结构。
- **未 fetch**：`@{upstream}` 是本地跟踪引用，未 fetch 时"已推送"可能滞后；界面上标注上游名
  （如 `origin/ework-112`）即可让读者自己判断，不做自动 fetch（探查窗口只读）。
- **大仓库**：两组都设 `limit`（建议 50，超出显示"N 条更多"），与现有 `truncated` 模式一致。

---

## 四、三种呈现形态（需裁决）

| 形态 | 说明 | 优点 | 代价/风险 |
|---|---|---|---|
| **A. 三分组列表**（推荐） | 变更列表下新增两个可折叠分组「未推送的提交 (N)」「已推送的提交 (N)」，原「图表」保留为更早历史 | 与用户描述一一对应；一眼看清"还有 N 条没推"；复用现有 commit 行渲染 | 面板要重新排：从"一段列表 + 一段图表"变成"三组 + 历史"，需调整 `fill` 高度分配 |
| **B. 提交徽标** | 保持单一 `git log` 列表，在每条提交前加 `↑`（未推送）/ `✓`（已推送）标记 | 改动最小（只动 `commit-graph.tsx` + 一次 `rev-list` 集合查询） | "已推送内容"仍混在长列表里，数量感弱；用户要的"分区"没有 |
| **C. A+B 结合** | 三分组为主，组内行保留徽标 | 信息最全 | 工作量最大，且两组内徽标恒定，冗余 |

**推荐 A**。理由：用户的诉求是"能不能显示这三类"，本质是分区而非标记；A 的实现基本是
把 `gitLog` 拆成三次范围查询 + 一个分组容器，现有 `ExplorerCommit` / 展开文件 / 打开 diff 都可直接复用，
没有新的交互概念。

---

## 五、落地清单（按 A 形态）

### 1. 契约层 `apps/desktop/src/shared/explorer-api.ts`

```ts
export type ExplorerBranchState = {
  branch: string | null;
  upstream: string | null;          // e.g. "origin/ework-112"
  ahead: number;                    // 未推送条数
  behind: number;                   // 远端领先条数
  base: string | null;              // merge-base(HEAD, upstream)
  unpushed: ExplorerCommit[];       // @{u}..HEAD，新→旧
  pushedOnBranch: ExplorerCommit[]; // base..@{u}，新→旧
  truncated: boolean;
};
// ExplorerApi 增加
branchState: (target: ExplorerTarget, options?: { limit?: number } & ExplorerRepoOptions)
  => Promise<ExplorerResult<ExplorerBranchState>>;
```

新增通道常量 `EXPLORER_BRANCH_STATE_CHANNEL = "explorer:branch-state"`。

### 2. 采集层 `apps/desktop/src/main/explorer-ipc.ts`

新增 `collectBranchState(root, limit)`，实现 §三 的五条命令，全部 `catch` 到空值；
复用 `parseCommitLog` / `COMMIT_FORMAT`，不新增解析器。注册 IPC handler 走现有
`rootForTarget` 的路径约束（与 `gitLog` 同形）。

### 3. 桥接层 `apps/desktop/src/preload/index.ts`

按 `gitLog` 的写法加一行 `branchState`（`ipcRenderer.invoke`）。

### 4. 渲染层

- `components/explorer/commit-list.tsx`（从 `commit-graph.tsx` 抽出提交行 + 展开文件的部分，
  现有 130 行左右，抽成受控组件），供三处复用：未推送组、已推送组、图表。
- `components/explorer/changes-panel.tsx`：section 内顺序改为
  `ChangeList` → `UnpushedSection` → `PushedSection` → `CommitGraph`（更早历史）。
- `strings.ts`：新增 `unpushedCommits`（未推送的提交）、`pushedCommits`（已推送的提交）、
  `noUpstream`（该分支未跟踪远端）、`aheadBehind`（↑{ahead} ↓{behind}）。
- 组头沿用现有 `ChevronDown + GitBranch + 计数` 样式，与「图表」一致。

### 5. 测试

| 文件 | 用例 |
|---|---|
| `main/explorer-ipc.test.ts` | 有上游：三组数量正确、`base` 命中 merge-base；无上游：`upstream=null`、`pushedOnBranch=[]`、`unpushed` 退化为 `base..HEAD` |
| `main/explorer-git-parse.test.ts` | `--left-right --count` 输出 `3\t1` 解析为 `behind=3, ahead=1`（左=upstream 独有） |
| `renderer/.../explorer-interactions.test.tsx` | 两个新分组的展开/折叠、点击提交行打开 diff、空组显示 `noUpstream` |
| `renderer/.../explorer-views.test.ts` | 分组顺序固定：变更 → 未推送 → 已推送 → 图表 |

---

## 六、验收判据

1. 在 `bowei-work-agent` 这类 worktree 里：改一个文件 + 本地提交 1 次（不 push）→
   「未推送的提交」显示 1 条，「已推送的提交」显示该分支此前已推送的提交（无则空）。
2. `git push` 之后再刷新：「未推送」归零，同一提交出现在「已推送」。
3. 在 `origin/main` 上直接提交（无专有分支）：两组语义仍成立——未推送 = 本地领先条数，已推送 = 0。
4. 新分支未 `push -u`：出现「该分支未跟踪远端」提示，不报错、不空白。
5. 未提交改动仍然只出现在第一组，不重复计入任何提交组。
6. `typecheck:node` / `typecheck:web` exit 0；`vitest run src/main src/renderer/src/components/explorer` 全绿。

---

## 七、工作量与风险

- 估算：契约 + 采集 ≈ 120 行；渲染重构（抽 `commit-list.tsx` + 面板排版）≈ 180 行；测试 ≈ 150 行。
- 主要风险：**面板高度分配**。现在"最后一个仓库的图表吃掉剩余高度"（`ChangesPanel` 的 `grow` 逻辑），
  插入两个分组后要重新决定谁 `flex-1`；建议改为"三个分组内容自适高，图表仍吃剩余"。
- 次要风险：`git log` 调用从 1 次变 3 次（每组一条范围查询）。同一仓库冷启动实测成本可忽略
  （gopls 之外，git 读引用是毫秒级），但如果要省，可只查 `rev-list` 拿 sha 集合再复用一次 `gitLog` 结果做分组——不建议，复杂度换不来收益。
