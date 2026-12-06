# local_directory + worktree 落地与 prior_branch 下发（EWORK-148 实测）

> 日期：2026-12-07 ｜ 项目：bowei-agent-work（Multica 工作区 `c41eaa55…`）
> 目的：① 给项目补一条 `local_directory + worktree` 资源并实测 ② 补上 `prior_branch` 下发，让跨 agent 交接从「靠猜」变成「有指针」

---

## 一、资源已加（HTTP 201）

```
POST /api/projects/97906b09-…/resources
{"resource_type":"local_directory",
 "resource_ref":{"local_path":"D:/GoProjects/bowei-work-agent",
                 "daemon_id":"01a0413c-d69e-726c-ae44-81422b871447",
                 "execution_mode":"worktree","label":"bowei-work-agent"},
 "label":"bowei-work-agent (local worktree)"}
→ 201 id=bbed1108-ddda-4da5-80dc-3c6c37007ab0  position=1
```

原 `github_repo`（`480c25f0…`，position=0）保留不动。两资源并存的语义：本机 daemon 命中 `local_directory` 优先，其他机器（或该路径不可用）自动回退 `github_repo`。

**保存时通过的能力校验**：`requireWorktreeCapableDaemon` 要求该 daemon 最新 runtime 上报 `local-worktree-v1`。本机 4 个 runtime（codebuddy/traecli/opencode/dsh）全部上报，故未触发 422。

---

## 二、EWORK-148 两棒实测（全部磁盘侧直证）

### 2.1 目录形态变了：`workdir` → `worktree`

| | github_repo（EWORK-147） | local_directory+worktree（EWORK-148） |
|---|---|---|
| 任务目录 | `…\ework-147-6a4f67db1585\workdir\bowei-work-agent` | `…\ework-148-436ff53a9c71\worktree`（**仓库根就是它**） |
| `.git` | 目录（clone）或指向共享 bare（worktree） | **文件**，`gitdir: D:/GoProjects/bowei-work-agent/.git/worktrees/worktree` |
| objects | 沙盒内共享 bare（`E:/Multica/workspaces/.repos/…`） | **用户仓库 `.git`** |
| 仓库名后缀 | `/<repo-label>` | 无，直接 `worktree` |

### 2.2 分支与 baseline

```text
$ git -C <worktree> log --oneline -5
f431603f chore(probe): 记录 worktree 续接验证原始输出      ← 第二棒
7d34efc2 chore(probe): worktree 模式验证探针               ← 第一棒
294de6f0 chore(agent): baseline — the task worktree started here
65bf305d feat(scripts): 指派人也按企业邮箱认人…             ← 用户本地 master
```

- 分支名 `agent/agent/ework-148`（issue 级，非 per-task 的 `<taskKey>`）
- baseline 提交由机制写入，父提交 = 用户本地 HEAD `65bf305d`
- 归属记录 `refs/multica/local-state/agent/agent/ework-148` 写入

### 2.3 同 agent 第二轮：**换目录、不换分支、接上上一棒**

```text
棒1  ework-148-436ff53a9c71/worktree   分支 agent/agent/ework-148  HEAD 7d34efc2
棒2  ework-148-f8f7ee0dcd42/worktree   分支 agent/agent/ework-148  HEAD f431603f
     reflog: 7d34efc2 HEAD@{00:20:05}: reset: moving to HEAD
     merge-base --is-ancestor 7d34efc2 HEAD → 退出码 0
```

**关键点**：棒1 的目录在本轮结束时已被 GC，棒2 照样接上——续接靠的是 `refs/multica` 归属记录 + 分支 ref，不是目录还在磁盘上。这是与 github_repo 路径最本质的差别（147 的第三棒 `base=refs/remotes/origin/master`，看不到上一棒）。

---

## 三、prior_branch：改了什么、为什么

### 3.1 为什么必须有它

| 事实 | 后果 |
|---|---|
| `GetLastTaskSession` 按 `(agent_id, issue_id)` 查 | 跨 agent 交接时查不到任何上一棒信息 |
| `prior_work_dir` 只在同 agent / rerun / chat 路径填 | 跨 agent 时目录指针也没有 |
| `branch_name` 列存在，但只有 local_worktree 路径写 | github_repo 任务全空 |
| `repo checkout --ref <branch>` 可解析裸仓本地 ref | 只要拿到分支名就能接上，但没人给 |

实测证据：133 的第四棒自己摸到分支名带了 `--ref` 接上；147 的第三棒没摸到，`base=origin/master` 断链。同一操作两种结果——这是产品级不确定。

### 3.2 三处改动

| # | 文件 | 改什么 |
|---|---|---|
| 1 | `internal/daemon/daemon.go` | 新增 `detectDeliveredBranch`，在 `reportTaskResult` 前补齐 `BranchName`：local-worktree 由 Finalize 自带，repo-cache 任务此前后端不报，这里读 `git rev-parse --abbrev-ref HEAD`（workdir 本身 + 一层子目录，detached 视为空） |
| 2 | `internal/handler/agent.go` + `internal/handler/daemon.go` | `AgentTaskResponse` 新增 `prior_branch`；claim 收尾新增 `resolvePriorBranch`：用现成的 `ListTasksByIssue`（`created_at DESC`，整行含 `branch_name`）取**本 issue 最近一条 completed 且有分支**的任务，不限 agent。**零 schema、零 sqlc 重生成** |
| 3 | `internal/daemon/types.go` + `internal/daemon/prompt.go` | `AgentTask` 接收 `prior_branch`；新增 `buildPriorBranchBlock` 注入每轮上下文：给出分支名 + `git fetch`/`git checkout` 与 `multica repo checkout --ref` 两条路径，并明确「与本任务无关就忽略，不要 checkout」 |

设计取舍：

- **不自动 checkout**。分支可能是无关工作，自动切会丢掉 daemon 已准备好的起点；只给指针，决定权交给这一棒。
- **只认 completed**。failed 任务的分支可能只有半成品提交，指过去比指空更糟。
- **仅当 `PriorWorkDir` 为空时查**。同 agent 续接已有目录，不必多一次查询，也不产生噪音。
- **能力门控** `local-worktree-v1`。老 daemon 不认这个块，跳过。

### 3.3 兼容性

| 组合 | 行为 |
|---|---|
| 新 server + 新 daemon | 正常下发与注入 |
| 新 server + 老 daemon | JSON 忽略 `prior_branch`，行为不变 |
| 老 server + 新 daemon | 字段缺失 → 空 → 不注入 |

### 3.4 验证

- `go build ./internal/handler/ ./internal/daemon/ ./pkg/...` → exit 0
- `go test ./internal/daemon/ -run 'TestBuildPriorBranchBlock|TestBuildPrompt'` → ok
- 新增单测 `TestBuildPriorBranchBlock`：断言块内含分支名、两条命令、忽略提示；空分支与 chat 任务输出为空串

**未验证（必须说明）**：本机运行的是安装版 daemon（`opencode` runtime，daemon_id `01a0413c…`），不是本次编译产物。**这三处改动要在本机生效，必须重新构建并替换 daemon（以及 server 端 `prior_branch` 下发）**，否则 EWORK-148 这轮跑的是旧二进制——它之所以能续接，靠的是 local_directory 自己的 `branchOwnedBy`，与 prior_branch 无关。

---

## 四、两种模式下的续接判据（实测汇总）

| 场景 | github_repo | local_directory + worktree |
|---|---|---|
| 同 agent 第 1→2 轮 | 新目录 + 新分支，base=origin/master（看不到上一棒） | 新目录 + **同分支**，base=上一棒 tip（**接上**） |
| 跨 agent（开发→测试） | 新目录 + 新分支，base=origin/master（断） | 新目录 + 新分支 `agent/<agent>/<issueKey>-<fp>`，base=上一棒 tip（**接上**） |
| 目录被 GC 后 | 断（只能靠 bare 里的 ref 手工 `--ref`） | 不断（`refs/multica` 记录 + 分支 ref） |
| 提交落在哪 | 沙盒共享 bare | **用户仓库 `.git`** |
| 人在 `git branch` 里能看到 | 不能 | 能 |

「跨 agent 接上」这一条由 EWORK-138 与本次 EWORK-148 的 `agent/sdd/ework-148` 共同印证：不同 agent 在同一 issue 上各自有分支，`branchOwnedBy` 按 `(workspace, agent, issue)` 判定，所以跨 agent 是**各自独立分支**，不会自动接。

---

## 五、仍待处理

1. **部署**：改动的 daemon/server 需构建与替换，验证 `prior_branch` 真实下发。
2. **base 落后远端**：local_directory 的起点是用户本地 HEAD（`65bf305d @12-04 10:49`），远端 `origin/master` 已是 `3720f36b @12-04 18:24`。**派任务前需先 pull**，否则 agent 在旧代码上工作。
3. **分支清理**：`agent/*` 与 `refs/multica/*` 会长期留在用户仓库，需要清理策略。
4. **EWORK-148 收尾**：两棒已完成，issue 停在 `in_review`；SDD 队长另起一棒 `3651b22711e0` 仍在跑（与验证目标无关，工作流并行产生）。
