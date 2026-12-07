# 方案：任务工作区的 Git 变更列表与 DIFF 查看

> 目标：在 Multica 任务页看到「本轮改了哪些文件 + 逐文件 diff」，不依赖用户自己去终端 `git diff`。
> 取证：2026-11-25，源码 `D:\GoProjects\multica` @ `b5e6204b0`；检索 GitHub/npm 同日。
> 标注约定：`【源码】` 来自本仓库代码，`【检索】` 来自外部仓库文档，`【实测】` 本机命令输出。

---

## 一、结论速览

1. **能做，而且不需要引入任何 Go 侧的 git 库**。daemon 已有 `runGitCommandContext`（带超时、`-C` 指定仓库）与整套「采集→上报→落库→读回」通道，`context-receipt` 就是可以照抄的成品模板。
2. **前端也不必引新库就能做出 P0**。已有 `PatchDetailSurface`（多文件 + add/delete/update + 重命名箭头）与逐行 diff 渲染，把 `git diff` 转成同构数据即可复用；只有「左右分栏」才需要新增依赖。
3. **不建议引入 go-git**。它与本仓库「exec git 命令」的既有范式冲突，且未跟踪文件多时慢一个量级（见 §五）。

---

## 二、现成可复用的四块骨架（这是本方案的核心成本优势）

| 能力 | 现成件 | 位置 | 复用方式 |
|---|---|---|---|
| 跑 git 命令 | `runGitCommandContext(ctx, repo, timeout, args...)` | `server\internal\daemon\gc.go:1700` | 直接调用，已处理 `-C`、超时、stderr 归并 |
| 采集→上报 | `Client.ReportTaskContextReceipt` → `POST /api/daemon/tasks/{id}/context-receipt` | `server\internal\daemon\client.go:760`、`handler\task_context_receipt*.go` | 照抄一条 `POST .../change-set` |
| 落库 | 表 `task_context_receipt`（jsonb + schema_version） | `handler\task_context_receipt_test.go:89` | 新建 `task_change_set`，同构 |
| 读回给前端 | `GET /api/tasks/{id}/context-receipt` | 同上 | 同构一条 GET |
| 多文件 diff 渲染 | `PatchDetailSurface({files, truncated})` | `packages\views\common\task-transcript\detail-surfaces.tsx:107` | 传入同构 `TracePatchFile[]` |
| 单文件逐行 diff | `DiffDetailSurface` + `diff-highlight.ts`（增删着色、行号槽、上下文折叠） | 同目录 | 已具备 |
| 长列表虚拟化 | `@tanstack/react-virtual` | `packages\views\package.json` | 已装，直接用于大 diff |

**关键结论**：这不是"从零造一个 diff 查看器"，而是"把已有回执通道复制一份，把已有渲染组件接上"。真正的新代码集中在「git 采集 + 状态枚举」这一层。

---

## 三、Go 侧候选库对比

| 库 | 能做什么 | 星/维护 | License | 适配性判断 |
|---|---|---|---|---|
| **不引库：`exec git` + 自写切分** | `status --porcelain=v2 -z` + `diff --no-color -U3` | — | — | ✅ **首选**。与 `gc.go` 现有范式一致；零依赖、零版本升级负担；输出可直接喂前端 |
| `bluekeyes/go-gitdiff` | 解析多文件 unified diff、**唯一支持 binary patch**、可 apply | 158★，MIT，活跃（2026-07 仍在合并） | MIT | ✅ **备选**。需要服务端做结构化查询（按文件统计、影响面、AST 级分析）时引入 |
| `mroth/porcelain` | 解析 `status --porcelain=v2`（含 `-z`），fuzz 测试，单次解析 ~1µs | 小库 | MIT | 🟡 可选。省掉自己 split；但 status 格式简单，自写约 60 行 |
| `go-git/go-git` | 纯 Go 完整 git 实现（Status/Worktree/Log/Push） | 大库、活跃 | Apache-2.0 | ❌ **不推荐**，理由见 §五 |
| `sourcegraph/go-diff` / `sergi/go-diff` | 前者解析 patch，后者是文本 diff 算法 | 中/大 | MIT | 🟡 已被 go-gitdiff 覆盖，不必单独引 |
| `znkr/diff` | 高性能差异算法 + `textdiff.Unified` 输出 | 新库 | — | ❌ 用途不符：它是**生成** diff，不是解析仓库状态 |

**建议**：P0 不引任何 Go 依赖；仅在 P2 需要结构化分析时加 `bluekeyes/go-gitdiff`。

---

## 四、前端候选库对比

| 方案 | Split 对照 | 输入形态 | 版本/维护【检索】 | 适配性 |
|---|---|---|---|---|
| **复用 `PatchDetailSurface`（零新增）** | ❌ 仅统一视图 | 自定义 `TracePatchFile[]` | 本项目自研，已上线 | ✅ **P0 首选**，改动最小 |
| `@git-diff-view/react` | ✅ | `{oldFile,newFile,hunks}` | v0.1.8（4 周前），周下载 15.6 万，MIT | ✅ **P1 首选**：GitHub 风格、Web Worker、虚拟滚动、纯 CSS 无 Tailwind 冲突 |
| `react-diff-view` | ✅ | **git unified diff 文本**（`parseDiff`） | v3.3.3（2026-03），React ≥16.14，MIT | ✅ 备选：直接吃 patch 文本，省掉中间结构；生态老但稳 |
| `react-diff-viewer-continued` | ✅ | **两段字符串**（非 patch） | v4.4.0（2026-07），React 15–19 | 🟡 适合"比两个文件内容"，不适合 git patch 场景 |
| `react-diff-viewer` | ✅ | 两段字符串 | v3.1.1，**2020 年后停更**，peer 仅 React 15/16 | ❌ 排除（版本不兼容） |

---

## 五、为什么不推荐 go-git（三条硬理由）

1. **范式冲突**【源码】：本仓库 daemon 全程 `exec.Command("git", ...)`（`gc.go:1700`、`gc.go:1546` `worktree list --porcelain`、`gc.go:1612` `branch -D`）。引入 go-git 会出现「同一个仓库两套 git 实现」，行为不一致时极难排查。
2. **性能**【检索】：go-git PR #2282 实测——同一 worktree，30k 未跟踪文件时 `Status()` 约 **2s**，参考 `git status` 约 **0.1s**；该 PR 正为此把未跟踪目录改为折叠上报（v6 行为变更）。
3. **行为差异**【检索】：go-git 官方声明「并非 100% 复刻 git」；`.gitignore` 规则、行尾、submodule 语义都有偏差。DIFF 是给人用来做判断的，任何一处偏差都会让结论失真。

---

## 六、推荐架构：「daemon 采集 → 随任务上报 → 随任务读回」

```
[run 结束前]                      [上报]                          [读回]
daemon 持 workDir                 POST /api/daemon/tasks/{id}      GET /api/tasks/{id}
  ├─ git status --porcelain=v2 -z  /change-set                      /change-set
  ├─ git diff --no-color -U3 -M     → 表 task_change_set            → 前端 PatchDetailSurface
  └─ 二进制/大文件只报元数据            (jsonb + schema_version)        或 @git-diff-view/react
```

### 6.1 采集时机与范围

| 项 | 取值 | 理由 |
|---|---|---|
| 时机 | run 结束前，紧邻 `CompleteTask` | 此时 `workDir` 仍存在；`Finalize` 后 worktree 会被删 |
| 基线 | `merge-base <base_branch> HEAD`（`base` 由 daemon 已有的 `worktreeBase` 提供） | 拿到"本轮相对基线的全部改动"，而非仅工作区未暂存 |
| 范围 | `git diff <base>...HEAD` + 工作区未提交 + 未跟踪文件清单 | 三类都要，否则漏 agent 未 commit 的产物 |
| 上限 | 单文件 512 KB、总计 4 MB、文件数 200，超限只报 `stat` 与 `truncated=true` | 与 `internal\attachmentpreview\size.go` 的预算口径保持一致 |
| 二进制 | 只报 `path/size/kind=binary`，不出内容 | 避免 base64 撑爆 jsonb |

### 6.2 数据形状（照抄 context-receipt 的写法）

```jsonc
{
  "schema_version": 1,
  "base_commit": "abc1234",
  "head_commit": "def5678",
  "branch": "agent/agent/73240c8a4604",
  "truncated": false,
  "files": [
    { "path": "server/internal/daemon/gc.go", "change_kind": "update",
      "additions": 12, "deletions": 3, "binary": false,
      "patch": "@@ -1700,6 +1700,9 @@\n ..." }
  ]
}
```

`change_kind` 直接对齐前端已有的 `add | delete | update` 三态，重命名用 `move_path` 表达——与 `PatchDetailSurface` 现有字段一一对应，**前端零改造**。

### 6.3 落点清单（可验证，避免实施时再翻代码）

| 环节 | 现成参照 | 新增文件/改动 |
|---|---|---|
| 迁移 | `server\migrations\753_agent_task_queue_doc_idx.up.sql`（当前最大编号 753） | 新增 `754_task_change_set.up.sql` / `.down.sql` |
| SQL 查询 | `server\pkg\db\queries\*.sql` | 新增 `task_change_set.sql`（Upsert + Get 两条） |
| 生成物 | `sqlc.yaml` → `pkg\db\generated`（pgx/v5） | `sqlc generate` 后自动产出 |
| handler | `server\internal\handler\task_context_receipt.go`（含 256 KB body 上限、`maxContextReceiptSources` 等防滥用常量） | 新增 `task_change_set.go`，常量口径改成"文件数/总字节" |
| 路由 | 与 receipt 同处注册（`POST /api/daemon/tasks/{id}/…`、`GET /api/tasks/{id}/…`） | 两条 |
| daemon 上报 | `Client.ReportTaskContextReceipt`（`client.go:760`） | 新增 `ReportTaskChangeSet` |
| daemon 采集 | `runGitCommandContext`（`gc.go:1700`） | 新增 `changeset.go` |
| 前端 | `PatchDetailSurface`（`detail-surfaces.tsx:107`） | 新增容器组件 + 任务页折叠区 |

### 6.4 三阶段实施

| 阶段 | 范围 | 新增代码量（估） | 风险 |
|---|---|---|---|
| **P0 最小可用** | daemon 采集 + `task_change_set` 表 + 两条端点 + 任务页「变更 N 个文件」折叠区（复用 `PatchDetailSurface`） | Go ~450 行、迁移 1 个、TSX ~180 行 | 低。零新增依赖 |
| **P1 可读性** | 引 `@git-diff-view/react` 做左右分栏 + 逐文件跳转 + 大文件虚拟滚动 | TSX ~250 行，+1 依赖 | 中。需处理 CSS 与现有 token 的冲突（用 `diff-view-pure.css`） |
| **P2 分析能力** | 引 `go-gitdiff` 做服务端结构化：按目录聚合、影响面标注（改了哪些模块）、与 spec 比对 | Go ~300 行，+1 依赖 | 中。需明确"分析结论仅供参考"的定位 |

---

## 七、实测数据（本机，2026-11-25）

| 仓库 | 状态条目 | `status --porcelain=v2` | 同 `-z` | `diff -U3` | diff 体积 |
|---|---|---|---|---|---|
| `D:\GoProjects\multica`（干净） | 0 | 158 ms | 84.7 ms | 82 ms | 0 B |
| `D:\GoProjects\bowei-agent-work`（2 处改动） | 2 | 127 ms | 139.6 ms | 119 ms | 6,802 B |

【实测】单次采集在 **80–160 ms** 量级，主要是进程启动开销；放在"run 结束前采集一次"完全可接受，不需要常驻监听或文件系统监视。

---

## 八、代价与风险

| 风险 | 说明 | 缓解 |
|---|---|---|
| worktree 生命周期 | `Finalize` 后目录删除，事后无法补采 | 必须在 `CompleteTask` 之前采集；失败时 `truncated=true` + 明确文案，不伪造空 diff |
| 大 diff 撑爆存储 | 单个 jsonb 行可达数 MB | 设上限（§6.1），超限只存 stat；大 patch 落对象存储（已有 S3 依赖 `aws-sdk-go-v2/service/s3`） |
| 权限边界 | diff 含源码内容，谁能看 | 沿用 task 的可见性判定，不新增旁路 |
| 与 run 内转录 diff 重复 | 转录已显示 agent 每次编辑 | 二者定位不同：转录=过程，变更列表=结果。UI 上分区块，不合并 |
| Windows 路径与编码 | `core.quotepath` 会把中文文件名转义 | 采集用 `-z`（NUL 分隔，不转义），复用现有 UTF-8 处理 |
| 符号链接/submodule | diff 形态特殊 | P0 只报 kind 与路径，不渲染内容 |

---

## 九、如果要动，第一步做什么

不写新协议、不引新依赖，先把 §6.1 的采集函数落到 daemon，用一条真实 POC 任务（如 `EWORK-85` 那类）验证三件事：

1. 采集耗时是否仍在 200 ms 内；
2. `change_kind` 三态与前端 `TracePatchFile` 是否真能一一对上（拿一份真实 patch 手喂组件）；
3. 未 commit 的产物文件（agent 常留 `?? docs/xxx.md`）是否被正确计入——这一类恰恰是当前最常漏的。
