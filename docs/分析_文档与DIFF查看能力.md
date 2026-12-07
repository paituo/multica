# 分析 · 文档（MD）与代码 DIFF 查看能力

> 取证：2026-11-25 08:30，源码 `D:\GoProjects\multica` @ `main b5e6204b0`（对应 tag 线 v0.12.2）。
> 问题来源：对话/评论里的交付物只给 worktree 相对路径（如 `specs/EWORK-77/evidence-g4.md`），界面无法打开。
> 编号见 `docs\编号索引.md`。

## 一、结论速览

| 能力 | 有没有 | 载体 | 触发方式 | 对本问题是否可用 |
|---|---|---|---|---|
| Markdown 渲染查看 | ✅ 有 | **附件**记录（`/api/attachments/{id}`） | 点上传播的附件卡片 → 预览弹窗；桌面端可在新标签打开 `/{slug}/attachments/{id}/preview` | ✅ 需先把文件上传为附件 |
| 代码/文本查看 | ✅ 有 | 同上（统一预览框架） | 同上；按扩展名分派 image/pdf/video/audio/markdown/html/table/structured/text | ✅ 同上 |
| 转录内代码 DIFF | ✅ 有 | agent 任务的 `tool_use` 事件 | 运行卡片「活动/Steps」→ 展开某条工具步骤 → 编辑类调用渲染为逐行 diff | ✅ 但只覆盖 agent 实际做过的编辑 |
| 仓库级 `git diff`／变更文件树 | ❌ 无 | — | — | 平台不做 `git push`/`git diff`，只在转录里给出 branch 名让人自己 `git diff <branch>` |
| 打开本地路径（worktree/磁盘） | ❌ 无 | — | — | 前端无任何 path→预览解析；桌面端 `shell` 只开放 `openExternal(http/https)` 与保存对话框 |

## 二、Markdown / 文件查看的实现链

1. **预览分派表**：`packages/views/editor/utils/preview.ts` —— `getPreviewKind()` 按 content-type + 扩展名返回
   `image|pdf|video|audio|markdown|html|table|structured|text`；`.md` 命中 `markdown`（第 195-197 行）。
2. **渲染实现**：`packages/views/editor/attachment-preview-modal.tsx:1756` 的 `case "markdown"` →
   `TextBackedPreview` 取文本 → `DocumentSheet` + `ReadonlyContent`（即富文本渲染器，只读）。
   文本体走 ID 鉴权代理 `/api/attachments/{id}/content`，**必须存在附件记录**才能取到（`canOpenPreview()` 第 251 行）。
3. **页面级入口**：`packages/views/attachments/attachment-preview-page.tsx`，路由 `/{slug}/attachments/{id}/preview`；
   弹窗内「在新标签页打开」走 `navigation.openInNewTab`（`attachment-preview-modal.tsx:600`）。
4. **正文里的可点链接只认三类**（`packages/views/rich-content/rich-content.tsx`）：
   `mention://` 工作区实体、附件 markdown 链接（`/api/attachments/...`）、`slash://skill/`；其余走 `openLink` 当外链。
   相对路径既不是上述任何一类，也不是 autolink ⇒ **只能渲染成纯文本**。

## 三、DIFF 查看的实现链

1. 时间线聚合：`packages/views/common/task-transcript/build-steps.ts`（同工具连续调用折叠为分组行）。
2. 详情分派：`trace-event-presenter.ts:550 traceEventDetail()` —— **按输入形状判断，不按工具名**：
   - `old_string` + `new_string` → `{kind:"diff"}`（逐行增删，`collapseDiffContext` 折叠未变上下文）
   - `content` → `{kind:"file"}`（整文件写入，只给 `+N` 行数，不伪造全绿 diff）
   - `changes[]`（Codex `patch_apply`）→ `{kind:"patch"}`（多文件，带 add/delete/update 与 `→` 移动）
   - 兜底：`command` → 命令+参数；其他 → pretty JSON
3. 渲染：`detail-surfaces.tsx` —— `DiffDetailSurface` / `FileWriteSurface` / `PatchDetailSurface`；
   语法高亮由 `diff-highlight.ts` 用 `lowlight` 整块着色后再按行切分（与富文本代码块同一引擎）。
4. 入口：Issue 评论区的运行卡片（`issues/components/inline-comment-run.tsx`，`InlineStep` 为 `<details>`）与
   完整转录弹窗（`agent-transcript-dialog.tsx`，`TranscriptButton` 打开）。运行结果行另有 `+N` 增行汇总。

## 四、为什么"worktree 相对路径"打不开（源码级根因）

- `server/cmd/multica/local_path_link_lint.go`（MUL-4899）：**agent 上下文**里往 issue 描述/评论发布的
  markdown 链接若指向运行机本地路径（`file://`、workdir 内绝对路径、本机存在的绝对路径），CLI 直接报错拒绝，
  要求改用 `--attachment` 上传。
- 但该检查**只解析 Link/Image/AutoLink 的 destination**；`code span` 与围栏块内的路径"结构上不可见"（注释明写）。
  因此 `` `specs/EWORK-77/evidence-g4.md` `` 这种写法**合法通过**——恰好就是无法点击的形态。
- 相对路径更不在拦截范围（`classifyLocalPathTarget` 只认 `filepath.IsAbs` 与 `file:` scheme）。
  ⇒ 现象不是 bug，是"链接被拦、纯文本放行"的必然结果。

## 五、可落地的交付约定（不改进程代码也能解决）

1. **交付物走附件**：`multica issue comment add <id> --attachment <path>`（人类 PAT 不受 lint 限制；
   agent 上下文同样可用）。非图片一律渲染为"可打开的文件卡片"（内置技能 `multica-platform/references/issues.md:400` 明示）。
2. **要就地渲染**：评论正文放 ` ```html ` / ` ```mermaid ` 围栏块，带 `title="..."`；高于 480px 折叠。
3. **要"可点"就引用同一路径**：正文写 `[evidence](specs/x.md)` 并在同一次调用 `--attachment specs/x.md`，
   CLI 会把该链接改写成上传后的附件 URL（`cmd_issue.go:824` flag help）。
4. **工作区文档（Docs）≠ 本地 MD**：Docs 是 tiptap 协同文档，可被 agent 在讨论中驱动，但没有 `.md` 导入能力。
5. **代码审查靠 branch**：转录头部给出 `branch_name` 与 workdir 拷贝按钮；平台侧没有变更文件树，审查要用
   `git diff <branch>`（`agent-transcript-dialog.tsx:706` 注释同义）。

## 六、改进建议（若要动平台代码）

- 前端：让 `rich-content` 识别"疑似仓库相对路径"的 code span，点击时若当前 task 存在 workdir，则调用新接口取文件；
  需新增 `GET /api/tasks/{id}/file?path=` 并复用 `preview.ts` 分派与只读渲染器。
- 后端：附件预览链路已具备鉴权代理与大小预算（`internal/attachmentpreview/size.go`），把 worktree 文件接进同一
  渲染器比另起一套更省；风险是 worktree 生命周期（`Finalize` 后目录删除）与权限边界（谁能读他人任务的工作区）。

## 七、实施结果（2026-11-25 10:15，已落库）

用户裁决「A + 技能里增加一节」，已写入 `bowei-agent-work`（`c41eaa55`）。

| 落地项 | 载体 | 内容 | 数量 |
|---|---|---|---|
| 附件条款 | 8 个 agent 契约块 | `0.10 交付物必须上传为附件`（计划助手编 `0.7`）：每文件必传 `--attachment`；路径只写行内代码；就地可点＝链接+同次上传；禁「见 xxx 文件」；短片段贴正文 | 8 处，各 +663 字符 |
| 冲突句修正 | 同上契约块 0.1 第 12 行 | `完整版写进文件并给出路径` → `完整版写进文件后必须按本节交付条款上传为附件，不得只给路径` | 8 处 |
| 交接强调 | Default `87162c6d`、SDD `2bcc239d`、依赖升级 `fa13d787` | 列尾追加 49 字：`交付物一律用 --attachment 上传；正文路径只写行内代码，不得写裸链接或本机绝对路径。` | 13 处 |
| 技能 | `p-multica-delivery` rev 3 | 新增 `§7 交付物怎么给人看（附件与路径，两者不等价）`：5 行写法对照表（附件卡片 ✅／行内代码 ❌／链接+附件 ✅／只有链接 ❌ 死链／绝对路径 ⛔ 拒发）+ 命令 + 收工自检；原 §7/§8 顺延 | +743 字符 |

**为什么必须同时改 0.1 第 12 行**：原句让 agent「完整版写进文件并给出路径」，与新条款直接对立。只加新条款不改旧句，模型有相当概率继续执行旧指令——这是提示词冲突，不是模型不听话。

**验证**：`temp\verify_attach_20261125_bom.ps1`，27 项 0 FAIL —— 提示词与列指令逐字节一致、3 个工作流结构投影（列数/列序/handler/next）零变化、8 个 agent 的 name/runtime/skills/model 零变化、技能 rev=3。

**未做**：发布前机器自检。`local_path_link_lint.go` 只拦绝对路径与 `file://`，相对路径链接写错**不会报错**，只会变成死链；条款第 3 条把它定性为「视为错误」，但无法自动校验。

**新发现在环境层**：CLI 0.12.1 不读 Windows 系统代理，本机出网须显式 `HTTPS_PROXY=http://127.0.0.1:10809`，否则所有网络子命令报 `Could not resolve the Multica server address`（实为直连被拒、被归类成 `KindNetworkDNS`）。

## 八、真实任务实测（2026-11-25 10:40，POC 通过）

### 8.1 是否需要重启客户端：不需要

【源码】三项配置都在服务端库，客户端每次运行现场取，无进程级缓存：

| 改动对象 | 生效点 | 位置 |
|---|---|---|
| 智能体提示词 | claim 时读 `agent.Instructions` | `server\internal\handler\daemon.go:3164` |
| 列指令 | 服务端按次渲染 `ProjectWorkflow.Brief`（注释原文 "rendered by the server for this run"） | `server\internal\daemon\types.go:70`、`prompt.go:126` |
| 技能正文 | 随 claim 下发 `SkillData.Content` | `server\internal\daemon\types.go:287-294` |

【实测】进程启动 `08:10:54` → 条款写入 `≈10:2x` → POC 运行 `10:32:02–10:33:58`，全程未重启而条款照样执行。**边界**：已在跑的 run 用启动时快照，改后下一轮才生效。

### 8.2 POC 结果

任务 `EWORK-85`（`01a2108b`，项目 `bowei-work-admin`），指派 `项目执行计划助手`，评论 mention 唤醒。run 1m56s completed；agent 评论 `attachments` = **1**，564 B，正文用平台附件链接 + 行内代码路径，**无裸路径、无绝对路径**，自检两项显式作答。→ 条款在真实链路生效。

### 8.3 对 §五第 3 条「自动改写」的实测校准

四组对照（A 相对/相对、B 相对/绝对、C 中文名、C2 `./` 前缀不一致）**全部回报 `Linked`**，即改写按 `filepath.Abs` 归一后匹配，路径写法与中文名都不影响（`attachment_link_rewrite.go:143-169`）。

【要求】唯一硬前提是 **`--attachment` 与正文链接必须在同一次 CLI 调用里**；分两次调用不共享匹配表，链接会静默留成死链。POC 中 agent 自述的一次「未改写」疑似此因（【推断】，未复现）。
