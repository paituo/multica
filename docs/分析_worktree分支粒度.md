# 分析：Multica worktree 与分支的创建粒度

> 结论日期：2026-11-24 ｜ 源码版本：`D:\GoProjects\multica`（当前工作副本）｜ 实测环境：本机 daemon + `D:\GoProjects\bowei-agent-work`

## 一、结论

工作目录与分支是**两个不同粒度**，不能合并回答：

| 对象 | 粒度 | 生命周期 | 依据 |
|---|---|---|---|
| worktree 目录（`<env_root>/worktree`） | **每个 task 一个**（= 每次运行一个） | 运行结束 `Finalize` 提交 → 移除 worktree → env root 交 GC | 【源码】`local_worktree.go:20-24` |
| git 分支 | **每个会话一个**（issue 或 chat session） | 跨轮复用；下一轮从上一轮分支 tip 继续 | 【源码】`local_worktree.go:104-108`、`1402-1441` |

所以「一个任务一个分支」和「一轮一个分支」**都不是设计本意**。设计是：**分支按会话复用，worktree 按轮一次性**。

## 二、源码机制（关键路径）

1. 会话标识：`localWorktreeConversation()`（`local_worktree.go:142-153`）
   - 有 issue → key = issue identifier（如 `EWORK-77`），id = issue UUID
   - 有 chat session → key = `chat-<short>`，id = session UUID
   - 都没有 → 返回空，退化为 task 分支

2. 分支选择：`resolveTaskBranch()`（`1402-1441`），优先级：
   - `agent/<agentName>/<issueKey>`（首选）
   - `agent/<agentName>/<issueKey>-<ownerFingerprint>`（首选名被占/不属于本会话）
   - `agent/<agentName>/<taskKey(taskID)>`（无会话，或前两者都不可用）

3. 延续判定：`planForConversationBranch()`（`1445-1477`）
   - 分支不存在 → 新建，`base = headSHA`（用户仓库 HEAD）
   - 分支存在且 `branchOwnedBy()` 通过（record 中 workspace/agent/conversation 三项匹配，且 checkpoint 是 tip 祖先）→ `plan.base = tip`，`continues = true`，**这就是"下一轮接着上一轮"**
   - 分支已被合入 HEAD → `reset`，从 HEAD 重建

4. 落空兜底：`addLocalWorktree()`（`1518-1564`）
   - 首选分支被另一 worktree 占用（git 报 `already checked out` / `already used by worktree`）→ 走 `altName()`（`1392-1400`）→ 生成 `<branch>-<taskKey>`，**从 `plan.base` fork**
   - 该分支的 `tracksState` 被置 false（`local_worktree.go:428`）：`plan.tracksState && actualBranch == plan.name`
   - 因此**兜底分支永远不写 record**，下一轮无法被认领 → 继续兜底，形成"每轮一条新分支"

5. 交付与 push：
   - `git push` 不在平台代码里。prompt 只告诉智能体「如需以别的名字发布（提 PR），可 `git push origin HEAD:<name>`」（`prompt.go:212`）
   - 即：**分支留在用户本地仓库，平台不推送**

## 三、EWORK-77 实测（本机仓库 `D:\GoProjects\bowei-agent-work`）

`git for-each-ref refs/heads/agent` 共 16 条，其中 12 条是 `agent/agent/ework-77-3ef00f76145a-<taskKey>`：

| 分支 | tip | 相对 `9cb0a8a05` 独有提交 |
|---|---|---|
| `agent/agent/ework-77`（17:42） | `bd5be5423` | 2 |
| `agent/agent/ework-77-3ef00f76145a`（会话分支） | `9cb0a8a05` | **0** |
| `…-3ef00f76145a-556c50f51b0b`（09:16） | `9cda292a8` | 2 |
| `…-3ef00f76145a-634001275454`（09:28） | `8fc6c71d7` | 4 |
| `…-3ef00f76145a-cec5b9c32e86`（10:41） | `82acbbd70` | 64 |
| `…-3ef00f76145a-1cd641336998`（13:51，仍在跑） | `9cb0a8a05` | 0 |
| 其余 8 条 | 各自 tip | 1～4 |

`git worktree list` 显示两条**未被清理的 worktree**仍挂在分支上：

```
E:/Multica/workspaces/bowei-agent-f2a46c74353e/ework-77-269c9d96e222/worktree  9cb0a8a05  [agent/agent/ework-77-3ef00f76145a]
E:/Multica/workspaces/bowei-agent-f2a46c74353e/ework-77-1cd641336998/worktree  9cb0a8a05  [agent/agent/ework-77-3ef00f76145a-1cd641336998]
```

第一条创建于 **2026-11-23 19:25:36**，`.task_owner` = `01a20827-6d81-72f6-ae9d-269c9d96e222`（即 `sdd_build` 19:25 那轮）。它一直持有会话分支 `agent/agent/ework-77-3ef00f76145a`，导致此后每一轮 `git worktree add <path> <branch>` 都失败，全部走兜底。

`git for-each-ref --format='%(upstream)'`：除 `agent/agent/ework-77-97f3f87fdc90` 外**全部为空**，即从未推送。

## 四、根因：两个因素叠加

1. **僵尸 worktree 占住会话分支**（主因）
   19:25 那轮运行结束后 worktree 未移除（`Finalize` 未完成或进程中断），env root 至今未回收。git 不允许同一分支被两个 worktree 检出 → 后续每轮都进 `addLocalWorktree` 的兜底分支。

2. **跨智能体交接天然换分支**（结构性）
   分支名与 `branchOwner` 都含智能体身份（`owner = workspace + agentID + conversationID`，`local_worktree.go:1258-1261`）。SDD 工作流 `todo → sdd_spec → sdd_build` 每列换不同智能体，因此：
   - 17:42（架构师）落在 `agent/agent/ework-77`
   - 19:27 起（开发工程师）落在 `agent/agent/ework-77-3ef00f76145a`
   - 这是**两条独立的线**，不会互相延续

`base` 恒为 `9cb0a8a05` 的原因：会话分支停在 `9cb0a8a05`（0 独有提交），兜底分支又从 `plan.base`（= 会话分支 tip）fork，所以所有兜底分支都从同一固定点出发。

## 五、判定

| 说法 | 判定 |
|---|---|
| 「每轮运行都从固定起点新开一条私有 worktree 分支」 | 【实测】现象成立，但不是设计意图，是兜底路径的结果 |
| 「下一轮继续上一轮在仓库层面不成立」 | 【实测】对 EWORK-77 成立：兜底分支不写 record，永远无法被认领 |
| 「分支从未 push，所以接不上」 | ❌ 归因错了。分支是否 push 与延续无关；延续靠本地 `refs/multica/local-state/<branch>` 记录 + tip 祖先校验 |
| 「每一轮运行一个 worktree」 | ✅ 设计如此，无问题 |

## 六、处置建议（未执行，待裁决）

| 优先级 | 动作 | 说明 |
|---|---|---|
| 高 | 清理 19:25 僵尸 worktree | `git worktree remove --force` + 对应 env root；**动前须确认其中无未交付改动**（该轮 tip 等于 base，理论上无提交，但需查未提交文件） |
| 中 | 汇总裁剪 12 条兜底分支 | 各含 1～4 个提交，散落无法自动合并；需人工挑选或全部丢弃重跑 |
| 中 | 查 env root 为何未被子 GC 回收 | 目录无 `.gc_meta.json`，按 `gc.go` 的 orphaned 策略应被清；实际留存 18 小时以上，属次生缺陷，需单独立项 |
| 低 | 跨阶段分支不连续 | SDD 每列换智能体，分支必然分叉；工作流层无解，除非同一智能体贯穿多阶段 |

## 七、与其他文档的关系

- 工作流列结构见 `docs\配置_工作流现状.md`
- 当日变更过程见 `docs\日志_2026-11-24.md`
- 本文件是 worktree 交付模型的唯一真源，后续排障以此为准
