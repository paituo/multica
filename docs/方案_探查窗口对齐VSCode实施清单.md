# 探查窗口对齐 VS Code：实施清单与验收标准

> 本文是**唯一的执行台账**。每一项都要能被打勾或被打回；打勾前必须贴出验收证据（命令输出 / 用例名 / 人工核对点）。
> 条目来源：① 对 `apps/desktop/src/{main,renderer,shared}` 中 explorer 相关源码的复核（P 组）；
> ② 对 VS Code 查看侧能力（资源管理器 / 编辑器 / 搜索 / 源代码管理）的逐域对照（G 组）。
> 不在本文里的"改动"不在本轮范围内；需要新增条目时先在本文件登记，再动手。

## 0. 判据与边界

- **参照物**：VS Code 1.9x 的默认键位与默认设置（不启用扩展）。凡与 VS Code 默认值不同者，必须在条目里写明"为什么故意不同"。
- **窗口定位**：这是"任务查看器"，不是通用 IDE。写入类能力（改文件、切分支、stage、安装扩展）一律单列为"需裁决"，不随实现一起落地。
- **不在范围**：调试器、终端、任务运行、扩展宿主、多根工作区管理、Remote/容器。
- **写入类能力的裁决结论（2026-12-04，全部放行）**：G-21（重命名符号/代码操作）、G-23（搜索替换）、G-29 ~ G-32（新建/重命名/删除/拖拽）、G-39（stage/unstage/提交）**全部实施**，但每条都按"先确认、可撤销"落地：删除走系统回收站、替换先出计划再写、重命名/新建先校验目标路径、stage/commit 必须在输入框里显式提交。判据：**任何一次写入都必须由读者先看到"将要改什么"，再按一次按钮**。
- **当前进行中工作**：无。`docs/方案_Git三类提交视图.md` 的实现（`changes-panel.tsx`、`commit-graph.tsx`、`commit-list.tsx`、`branch-sections.tsx`、`explorer-git-parse.ts`、`explorer-ipc.ts` 的 git 段）已随 B7 ~ B18 落盘并提交，P-05/P-06 的"挂起"前提已消失。

## 1. 总览

| 组 | 含义 | 条数 | 本轮目标 |
|---|---|---|---|
| P | 既有实现缺陷 | 11 | 必修 8 条全部修完；P-05/P-06 已随 B7 落盘（本节状态已更正） |
| G | 缺失的查看侧能力 | 39 | 39 条全部落地；写入类 9 条按"先确认、可撤销"实现 |
| 合计 | | 50 | |

分层与顺序（改过一次，理由见 `日志_2026-12-04.md` 第二轮）：**L0 修缺陷 → L1 编辑器渲染与标签 → L3 诊断与语义 → L4 搜索 → L2 树增强 → L5 Git 深化**。
先 L0 的理由：文件监听（G-40）与折叠（G-02）一旦落地，`file-viewer.tsx` 的同 URI 重建会从"偶发"变成"每存一次崩一次"。

状态图例：`待办` / `进行中` / `已完成` / `挂起`（有前置）/ `需裁决`（写操作）/ `不做`（附理由）。

---

## 2. P 组：既有实现缺陷

### P-01 同一 URI 重复 `createModel` 抛异常（阻断级）

- 位置：`renderer/src/components/explorer/file-viewer.tsx` 模型同步 effect。
- 现象：刷新（窗口重新聚焦、刷新按钮、切回标签）时对同一 `file://` URI 再调 `monaco.editor.createModel`，Monaco 直接抛 `ModelService: Cannot add model because it already exists`；旧 model 在 `setModel` 之后才 `dispose`，顺序也反了。
- 修法：按 URI 复用——同 URI 已有 model 时用 `applyEdits` 原地替换文本（保留滚动位置、查找词、折叠态）；只有新 URI 才 `createModel`；被别的标签借用的 model 不 dispose。
- 验收：
  1. 打开一个文件 → 触发一次刷新（切走再切回窗口）→ 控制台无 `Cannot add model`，滚动位置不回到顶部。
  2. 打开两个不同文件来回切换 10 次，model 数量不增长（`monaco.editor.getModels().length` 稳定）。
  3. `vitest run src/renderer/src/components/explorer` 全绿。

### P-02 差异视图"第 n / N 处变更"恒为 0（必修）

- 位置：`diff-view.tsx` 变更订阅 effect，依赖数组只有 `[pair, renderable]`。
- 现象：effect 首次运行时 diff 编辑器尚未创建（`monacoReady=false`），之后就绪不再重跑，`changeCount` 永远 0，上下箭头永久禁用，计数条永远显示"0 处变更"。
- 修法：依赖补 `monacoReady` 与"宿主是否挂载"，并在 `sync()` 里容忍 `getLineChanges()` 返回 null（首次 diff 计算前）。
- 验收：打开任意有改动的 diff → 工具栏出现 `1 / N 处变更`；点上/下箭头能跳，序号跟随光标变化。

### P-03 差异编辑器在宿主未挂载时创建失败且不重试（必修）

- 位置：`diff-view.tsx` 创建 effect，依赖 `[monacoReady]`。
- 现象：首次渲染时若 `pair.problem !== null` 或两侧都为空，`hostRef` 未渲染；等数据变成可渲染后，创建 effect 不会重跑，于是永远没有编辑器（空白）。
- 修法：把"可渲染且非空"纳入创建依赖；`empty` 的计算上移到 effect 之前。
- 验收：先打开一个二进制/超大文件的 diff（显示提示）→ 再打开一个有改动的 diff → 正常渲染出差异，无需重开窗口。

### P-04 F7 / Alt+↑↓ 在编辑器获得焦点时失效（必修）

- 位置：`diff-view.tsx` 键盘守卫 `if (target && /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName)) return;`
- 现象：Monaco 的输入靠一个隐藏 `<textarea class="inputarea">`，点进编辑器后 `event.target` 就是它，守卫把 F7/Alt+↑↓ 全部吞掉——越"在编辑器里"越用不了。
- 修法：目标在编辑器宿主内（`hostRef.current.contains(target)`）时放行；仍然拦截工具栏里真实的输入框。
- 验收：鼠标点进差异正文后按 F7 → 跳到下一处变更；在工具栏输入框里按 F7 → 不跳（不抢输入）。

### P-05 暂存区（Staged）差异实际是 HEAD↔工作区（必修，**已完成**）

- 位置：`main/explorer-ipc.ts` `EXPLORER_FILE_PAIR_CHANNEL`：worktree 目标硬编码 `base = "HEAD"`，modified 侧一律读磁盘。
- 现象：同一个文件同时有"已暂存"和"未暂存"改动时，Staged 组与 Changes 组看到的是同一份 diff，暂存区内容被完全忽略。
- 修法：`filePair` 增加 `side: "index" | "worktree"`；index 侧 modified 取 `:<path>`（`git cat-file`/`git show :0:<path>`），base 取 `HEAD`。
- 验收：`git add` 一个文件后再改一行 → Staged 组显示到暂存那一版为止，Changes 组只显示暂存之后的新改动；两组相加等于"HEAD→工作区"。
- **落盘状态**：已随 B7 提交（`fb4f37855`）落地——`git show fb4f37855` 可核对 `side` 参数与 `indexStatus`/`worktreeStatus` 的拆分；`diff-target.test.ts` 7 例覆盖"暂存区/工作区分开取数"。本节原先的"挂起"是并发工作的临时标记，未及时回填。

### P-06 Git 失败被 `.catch(() => "")` 吞成"没有改动"（必修，**已完成**）

- 位置：`collectWorktreeChanges` / `collectBranchChanges` 中的 `git diff --numstat` / `--name-status`。
- 现象：git 报错（索引锁、对象损坏、pathspec 异常）时退化成空字符串，UI 呈现为"这个仓库没有改动"，与真实状态相反；行数统计也会静默变成 `—`。
- 修法：失败向上抛，由 handler 转成 `failure("failed", stderr)`；确实可降级的字段单独标注 `partial: true`。
- 验收：临时把索引文件设为不可读（或对一个损坏仓库）→ 变更面板显示错误原因，而不是空列表。
- **落盘状态**：同 P-05，随 B7（`fb4f37855`）落地。前端侧的对应证据在 `change-list.tsx` 的错误分支：`no-git` → 「未安装 git」，其余取 `stderr` 首行，不再渲染成空列表。

### P-07 符号跳转开出的标签掉出仓库上下文（必修）

- 位置：`explorer-window.tsx` `openLocation` + `main/explorer-ipc.ts` `EXPLORER_CLASSIFY_CHANNEL`。
- 现象：`classify` 返回的 `relative` 是**相对窗口根**的路径，而标签固定写 `repoId: null`、`path: relative`。daemon 布局下树里是 `dir:<repo>` 分区、路径相对仓库，于是：同一文件出现两个标签（一个来自树、一个来自跳转）、树里永远不选中、`autoReveal` 失效、标签恢复后定位不到。
- 修法：渲染进程用 `repos[].relativePath` 做最长前缀匹配，把 `relative` 还原成"仓库 id + 仓库内相对路径"；匹配不到才回退 `repoId: null`。
- 验收：
  1. 从 A 文件 F12 跳到同仓库 B 文件 → 只出现一个 B 标签；左树选中 B 并展开祖先。
  2. 关闭窗口重开 → B 标签仍在，且切到它时树仍能选中。
  3. `explorer-window.test.tsx` 新增一条覆盖 `dir:` 布局的用例。

### P-08 gopls 猝死导致主进程未捕获异常（必修）

- 位置：`main/lsp/session.ts` `send()`：只有 `try/catch` 包 `child.stdin.write`。
- 现象：`stdin.write` 是异步写，EPIPE 以 `'error'` 事件抛出，`try/catch` 接不到 → Electron 主进程 uncaught exception，整个应用消失。
- 修法：`child.stdin.on("error", ...)` → `finish(null)`；`write` 加回调兜底。
- 验收：`vitest run src/main/lsp` 新增用例——写入已销毁的 stdin 不抛未捕获异常，会话转 `alive === false`，`onExit` 被调用一次。

### P-09 全局快捷键在后台标签上照样响应（必修）

- 位置：`file-viewer.tsx` 三个 `window.addEventListener("keydown")`（`Ctrl+Shift+O`、`Ctrl+Shift+V`、预览态 `Ctrl+F`），依赖数组漏 `visible`。
- 现象：所有标签常驻挂载、只切 `hidden`，所以开 5 个标签按一次 `Ctrl+Shift+O`，5 个面板同时弹出符号选择器；`Ctrl+F` 同理会开多个查找条。
- 修法：三个 effect 都加 `visible` 到依赖并在 `!visible` 时直接返回。
- 验收：开 3 个文件标签，在最后一个按 `Ctrl+Shift+O` → 只弹 1 个选择器（`document.querySelectorAll('[role="dialog"]').length === 1` 或等价断言）；切到别的标签再按，仍只弹 1 个。

### P-10 编辑器能力被整体关掉（必修，观感与可用性）

- 位置：`monaco-setup.ts` `BASE_EDITOR_OPTIONS`。
- 现象：`minimap` / `folding` / `stickyScroll` / `guides.indentation` / `guides.bracketPairs` / `occurrencesHighlight` / `selectionHighlight` / `renderLineHighlight` 全关。理由写的是"避免与自绘 gutter 重复"，实际是自我合理化——VS Code 默认全开，读者失去的是折叠、当前符号高亮、同类词高亮、当前行、缩进参考线、minimap。
- 修法：按 VS Code 默认值打开（`stickyScroll.maxLineCount: 5`、`folding` 开且 `showFoldingControls: "mouseover"`、`occurrencesHighlight: "singleFile"`、`guides.bracketPairs: true`、`bracketPairColorization.enabled: true`）；`glyphMargin` 保持关闭（没有断点，等 G-17 诊断落地再开）。
- 验收：打开一个 300 行的 Go 文件 → 行号右侧有折叠箭头、当前行有底色、光标停在 `fmt` 上同文件其它 `fmt` 有淡底、有 minimap、有缩进参考线；滚动时顶部有 sticky 作用域行。

### P-11 切回并排视图后原文行号不再显示（应修）

- 位置：`diff-view.tsx` `updateOptions({ ...(layout === "inline" ? INLINE_ONLY : null) })`。
- 现象：`hideOriginalLineNumbers` 只在 inline 时被设为 `true`，切回 split 时从不设回 `false`，于是并排视图左侧行号整列消失。
- 修法：显式传 `hideOriginalLineNumbers: layout === "inline"`。
- 验收：并排 → 内联 → 并排，三个来回后左侧行号仍正常显示。

---

## 3. G 组：缺失的查看侧能力

### L1 编辑器渲染（本轮做）

| ID | 能力 | VS Code 参照 | 现状 | 验收标准 | 状态 |
|---|---|---|---|---|---|
| G-01 | minimap | `editor.minimap.enabled` 默认 true | 已打开 | 右侧出现 minimap，悬停显示滑块；窄窗（<640px）自动隐藏 | 已完成 c0c74ff10 |
| G-02 | 代码折叠 | `folding` + `Ctrl+Shift+[ / ]`、`Ctrl+K Ctrl+0/J` | 已打开并绑定键位 | 折叠箭头可用；四个键位都能折叠/展开；折叠态在刷新后保留 | 已完成 e62b1ec2 |
| G-03 | sticky scroll | `editor.stickyScroll.enabled` 默认 true | 已打开 | 滚动超过一屏时顶部叠出当前作用域行，点击可跳 | 已完成 c0c74ff10 |
| G-04 | 缩进/括号参考线 + 括号着色 | `guides.indentation` / `bracketPairColorization` | 已打开 | 有竖向缩进线；嵌套括号三色可辨；光标处括号对高亮 | 已完成 c0c74ff10 |
| G-05 | 当前符号出现处高亮 | `occurrencesHighlight: "singleFile"` | 已打开 | 光标落在标识符上，同文件其它出现处有淡底 | 已完成 c0c74ff10 |
| G-06 | 选中同词高亮 | `selectionHighlight` 默认 true | 已打开 | 选中一个词，其它同词高亮 | 已完成 c0c74ff10 |
| G-07 | 当前行高亮 | `renderLineHighlight: "line"` | 已打开（主题色原为全透明，已补） | 光标所在行有整行底色 | 已完成 c0c74ff10 |
| G-08 | 空白字符显示开关 | `renderWhitespace`（视图菜单） | 无 | 工具栏可切换 `selection/all/none`，选择随标签持久化 | 已完成 3767b76a7 |
| G-09 | 行号模式 | `editor.lineNumbers` on/off/relative | 固定 on | 工具栏可切三态；relative 下显示相对行号 | 已完成 3767b76a7 |
| G-10 | 转到行 | `Ctrl+G` | 无（原判"Monaco 自带"已证伪：该键位属 workbench quick-access 服务，本窗口只装 base/host 两个服务，`gotoLineQuickAccess` 从未注册） | 按 `Ctrl+G` 弹出输入框，输入 `120:5` 跳到 120 行 5 列 | 已完成 3767b76a7 |
### L1 标签与导航

| ID | 能力 | VS Code 参照 | 现状 | 验收标准 | 状态 |
|---|---|---|---|---|---|
| G-11 | 预览态标签 | 单击预览（斜体）、双击固定、`workbench.editor.enablePreview` | 无，单击即固定 | 树里单击一个文件 → 标签斜体，再单击另一个文件复用同一标签；双击转正体 | 已完成 986eb663f |
| G-12 | 标签拖拽重排 | 默认开 | 无 | 拖动标签可换位，顺序在重开窗口后保持 | 已完成 986eb663f |
| G-13 | 标签溢出 | 溢出后滚动 + 下拉列表 | 换行（多行标签条）+ 下拉列表 | 标签数超过宽度时出现"打开的编辑器"下拉，可点击切换 | 已完成 986eb663f |
| G-14 | 编辑器历史导航 | `Alt+←/→`、`Ctrl+Tab` MRU | 无 | `Alt+←` 回到上一个光标位置/文件，`Alt+→` 前进；`Ctrl+Tab` 按最近使用排序 | 已完成 986eb663f |
| G-15 | 分屏对照 | `Ctrl+\` 左右分屏 | 单栏 | 同一文件可左右两栏独立滚动；关掉右栏不影响左栏 | 已完成 986eb663f |
| G-16 | 关闭未修改标签 | `Ctrl+K U` | 无 | 一键关闭所有非固定的文件标签，任务标签保留 | 已完成 986eb663f |

> G-13 的偏离与理由：本窗口的标签条用 `flex-wrap` 换行（B6 之前的决定，理由是"隐藏的标签等于不存在的标签"），换行后不存在横向溢出，滚动箭头无从谈起。本轮补的是同一目的的另一半——"打开的编辑器"下拉列表（含预览态标记），并在台账里显式记下这处与 VS Code 的差异。

### L3 语言与诊断

| ID | 能力 | VS Code 参照 | 现状 | 验收标准 | 状态 |
|---|---|---|---|---|---|
| G-17 | Problems 面板 | 底部问题面板 + 状态栏计数 | 诊断已回流但无人消费 | 侧栏新增"问题"视图，按文件分组、可点击跳转、显示严重级与来源 | 已完成 f033ee0b5 |
| G-18 | 语义高亮 | `semanticTokens` | 只有 monarch 语法色（`"semanticHighlighting.enabled"` 未开） | Go 文件里参数/局部变量/函数名按语义分类着色，且与语法色不冲突 | 已完成代码开关，观感待人工核对 f033ee0b5 |
| G-19 | 悬停提示 | LSP `hover` | 选项未显式打开 | 悬停标识符 300ms 弹出类型/文档 | 已完成代码开关，观感待人工核对 f033ee0b5 |
| G-20 | 内联提示 | `inlayHints`（Go 变量类型/参数名） | 显式 `off` | Go 文件里 `:=` 右侧显示推断类型 | 已完成代码开关，观感待人工核对 f033ee0b5 |
| G-21 | 重命名符号 / 代码操作 | `F2` / `Ctrl+.` | 已做（B16）：`F2` 先 `textDocument/prepareRename` 再开对话框（占位符预填旧名），确认后 `textDocument/rename` → 逐文件读改写；`Ctrl+.` 拉 `textDocument/codeAction` 列表 | 光标在符号上按 `F2` 改名，全仓库引用同步改；`Ctrl+.` 列出可用操作并可应用 | 已完成 |

> G-18 ~ G-20 的"代码开关"指：语言客户端（`MonacoLanguageClient extends BaseLanguageClient`，源码可查）在 gopls 报告能力后自己注册 hover / inlayHint / semanticTokens provider，但 Monaco 只有在编辑器/主题开关打开时才**绘制**它们——`inlayHints.enabled` 之前被钉成 `"off"`，`"semanticHighlighting.enabled"` 停在默认的 `configuredByTheme`，而两个 `IStandaloneThemeData` 主题结构里根本没有 `semanticHighlighting` 字段。三处开关已改，渲染效果需在带 gopls 的机器上按验收标准点一遍（本机无法在测试环境起 gopls，故留"观感待人工核对"）。

### L4 搜索

| ID | 能力 | VS Code 参照 | 现状 | 验收标准 | 状态 |
|---|---|---|---|---|---|
| G-22 | ripgrep 后端 | 搜索走 ripgrep | `main/ripgrep.ts`：`rg --json` 后解析 NDJSON；无 `rg` 时回退原 JS 扫描器，`engine` 字段回报实际后端 | 1 万文件仓库关键字搜索 < 300ms 返回首批；`.gitignore` 语义与 `rg` 一致；主进程不因大仓库卡住 | 已完成 |
| G-23 | 搜索结果替换 | `Ctrl+Shift+H` 替换预览→应用 | 已做（B17）：替换框折在箭头后，点「全部替换」**先算计划**（逐文件重读、逐条核对命中位置仍是原文），面板列出每文件改几处、改哪几行（旧行划掉、新行在下），确认后才写 | 替换前能看到将改哪些行，确认后一次写完，磁盘上已变的文件被跳过并计数 | 已完成 |
| G-24 | 搜索历史 | 输入框下拉最近查询 | `search-history.ts`：最近 10 条、去重（忽略大小写）、localStorage 持久化、↑↓ 选择 | 聚焦输入框显示最近 10 条，可键盘选择 | 已完成 |
| G-25 | 搜索范围 | 当前文件 / 选中内容 / 工作区 | 编辑器内 `Ctrl+F` 走 Monaco find（本文件）；侧栏新增「工作区 / 仅当前文件」开关，经 `options.files` 下传 | `Ctrl+F` 在编辑器内是本文件；侧栏提供"仅选中项"开关 | 已完成 |
| G-26 | 搜索进度与取消 | 结果流式出现、可取消 | `explorer:search-progress` 每 120ms 推批量命中 + 计数 + 耗时；`explorer:search-cancel` 按 requestId 杀子进程并保留已得结果 | 搜索中显示已扫描文件数与耗时；点取消立刻停止 | 已完成 |
| G-27 | 结果排序/分组 | 按文件分组、可按名称/计数排序 | 按文件分组不变；工具栏「按文件路径 / 按匹配数」切换，匹配数相同时按路径稳定排序 | 可切换"按匹配数降序" | 已完成 |

> **G-22 落地方式与遗留**：二进制解析顺序为 `MULTICA_RG_PATH` → `@vscode/ripgrep` → PATH 上的 `rg`；都没有则回退内置扫描器，结果里 `engine: "node"`，面板底部直接写「未找到 ripgrep，已回退到内置扫描器」。**打包内置 `rg` 已随 B19 落地**（依赖 + `asarUnpack`），解析顺序不变，只是第二档在打包版里真的有东西可用。
>
> **G-22 打包侧的两个事实（B19 落地，2026-12-04 第八轮双版本复测定稿）**：① `@vscode/ripgrep` 自 1.18 起是纯 JS 包装，二进制在**按平台的 optional 依赖**里（`@vscode/ripgrep-win32-x64` 等），`rgPath` 是该包 `require.resolve` 出来的真实路径——所以 `asarUnpack` 只写 `@vscode/ripgrep/**` 会让可执行文件留在归档内；通配必须是 `**/node_modules/@vscode/ripgrep*/**`（真机打包已确认两个包都落进 `app.asar.unpacked`）。② 归档内路径与解包副本**必须区分**：`fs.existsSync()` 对 `app.asar\…\rg.exe` 返回 `true`（asar 层对 `fs` 透明），但 `child_process.spawn()` 执行同一路径报 `ENOENT`；把首段 `app.asar` 改写为 `app.asar.unpacked` 后 `status=0`、打出 `ripgrep 15.0.0`。同一份 asar 在 **Electron 44.9.3（本项目实装版本）与 40.2.1 上结果一致**，所以 `asarUnpack` + `unpackedBinaryPath` 是**配套的正确性修复，不是偏好**：缺任一半，Windows 打包版搜索会落到 PATH 或内置扫描器。**注**：上一轮"归档内可执行、67 vs 70 ms"的结论已作废——那两个探针没有留可复现脚本、也没有检查 `spawn` 的 `status`/`error`，"完全不解包的 asar 也能跑"很可能是探针自己先解了包。
>
> **G-22 实测发现（必须记住）**：`rg PATTERN` 在**没有路径参数且 stdin 不是 TTY** 时不去遍历工作目录，而是把 stdin 当输入读，于是永久挂起且零输出。`spawn` 默认给管道，第一版因此每次搜索都卡死。现在参数始终带 `-- .`，且 spawn 用 `stdio: ["ignore","pipe","pipe"]`，两道都堵上。这条只能靠活体测试发现，纯函数测试抓不到。
>
> **G-25 与验收标准的一处偏离**：「仅选中项」实现为**「仅当前文件」**（`activeTab` 是文件标签时生效）。原因是本窗口文件树只有单选、没有多选模型（那是 G-28 的范围），把"选中项"说成多选而实际只有一个文件会误导。开关禁用时 `title` 明写"先在文件树中打开一个文件"。
>
> **G-26 的一处如实降级**：进度里"命中文件数 / 命中处数"是实时真值，但**"已扫描文件数"无法实时**——rg 只为有命中的文件发事件，跳过的文件一个事件都没有，真值只在收尾 `summary` 里，实时显示它只能是编数字。运行中显示"命中文件 · 命中处 · 耗时"，`scanned` 只在最终结果给出。原 `searchProgress` 文案"已扫描 {files} 个文件"随之改为"命中 {files} 个文件"（键名与占位符不变）。

### L2 树与文件操作

| ID | 能力 | VS Code 参照 | 现状 | 验收标准 | 状态 |
|---|---|---|---|---|---|
| G-28 | 多选 | `Ctrl`/`Shift` 多选 | 已做（B12）：`Ctrl`/`Cmd` 点加选/减选、`Shift` 连选、右键「复制选中的路径 (N)」输出多行，按**显示顺序**而非点击顺序 | 选中多行后右键"复制路径"输出多行；Shift 连选 | 已完成 |
| G-29 | 树内新建文件/文件夹 | 资源管理器工具栏 | 已做（B14/B15）：工具栏与**文件夹行的右键菜单**（后者才是"建到这个文件夹里"的唯一入口）打开单行对话框，`Enter` 确认 / `Esc` 取消，失败不关框且保留输入 | 在任意文件夹下新建文件/文件夹；重名报"已存在"而不是"操作失败" | 已完成 |
| G-30 | 重命名 | `F2` | 已做（B14/B15）：先 `stat` 目标再 rename（否则 Windows 上报 `EPERM`，会显示成"操作失败"），对话框只选中主干名（`a.ts`→`b.ts` 不用重打扩展名） | `F2` 改名；改成已存在的名字时提示重名 | 已完成 |
| G-31 | 删除 | `Delete`（进回收站） | 已做（B14/B15）：走 `shell.trashItem`，二次确认；平台无回收站时真删并回报 `trashed: false` | 删除后可在线回收站恢复；根目录与越界路径拒绝 | 已完成 |
| G-32 | 拖拽移动 | 默认开 | 已做（B15）：仅文件夹行接住 drop，同目录/自己/自己的子目录三种落点一律拒绝；**先判合法再 `preventDefault`** | 拖文件到文件夹即移动；拖到自己的子目录不产生任何动作 | 已完成 |
| G-33 | 排序方式 | 名称/类型/修改时间 + 文件夹优先 | 已做（B12）：名称/类型两态，工具栏切换，`localStorage` 持久化（`multica_explorer_file_sort`），文件夹恒优先 | 右键或工具栏切换排序，选择持久化 | 已完成 |
| G-34 | 文件图标 | Seti 图标主题 | 已做（B12）：按扩展名分 14 类图标 + 标志性文件名（`package.json`/`go.mod`/`Dockerfile`/各类 lock），颜色区分；git 状态色只落在文件名与字母上 | 按扩展名显示不同图标与颜色 | 已完成 |

> **G-33 只做两态，是有意的**：「按修改时间」没有实现，因为树是 `listFiles` 用 `git ls-files` 拿到的路径列表，**里面没有 mtime**；要它就得对每个路径 `stat` 一次——真实单仓两万条路径，即每次刷新阻塞数秒。给一个要么不准要么很慢的排序方式，比不给更糟，所以开关只有名称/类型两态，理由写在 `file-sort.ts` 头部注释里。另：`type` 只按扩展名+名称排，不猜内容。

> **G-28 的复制口径**：右键「复制选中的路径 (N)」输出**每行一个绝对路径**，顺序是**屏幕上的显示顺序**（不是点击顺序，也不是选中集合的迭代顺序），屏幕上已不存在的选中行会被丢掉。绝对路径由主进程逐条解析（`absolutePath`），**不是**渲染层拼仓库根——主进程那层校验才是"复制不会越出任务目录"的保证；批量用 `Promise.all` 并发解析，逐条串行在几百行时会有可见的等待。未选多行时菜单不出现该命令（"1 selected 的批量复制"只是换一种说法的"复制路径"）。

### L5 Git 深化

| ID | 能力 | VS Code 参照 | 现状 | 验收标准 | 状态 |
|---|---|---|---|---|---|
| G-35 | 三类提交视图 | 未提交 / 未推送 / 已推送 | 已做（B7/B13）：`branch-sections.tsx` 按 `branchState` 三段渲染，空段不显示；提交详情与经过由 `commit-graph.tsx` 补 | 三段互斥且并集等于"相对上游的全部提交"；空段不显示 | 已完成 |
| G-36 | 行内 blame | `gitlens` 式，或 `Toggle Blame` | 已做（B13）：每行尾 `作者 · 相对时间 · 摘要`，悬停给 `作者, 绝对时间 / 完整摘要 / 提交号`；工具栏一键开关（**默认关**），`git blame --line-porcelain` 一条命令一个文件 | 每行尾显示 `作者 · 相对时间 · 摘要`，悬停显示提交详情；可一键关闭 | 已完成 |
| G-37 | 提交详情 | 提交节点展开 | 已做（B13）：展开提交后文件列表上方给出作者 / 日期 / 父提交 / 文件数 / ±行数 | 选中提交显示作者/日期/父提交/文件数/±行数 | 已完成 |
| G-38 | 冲突标记与合并视图 | 冲突文件三栏 | 已做（B13）：分组原在 B7 已落盘但只显示 `U`（绿色，等同"新增"）；本批把冲突提为一等状态，`!` 红色标记，文件树与变更列表一致 | 冲突文件在变更列表有独立分组与 `!` 标记 | 已完成 |
| G-39 | stage / unstage / 提交 | SCM 输入框 | 已做（B18）：每行勾选框（勾选是请求、按钮才是写）、分组头「全部暂存 / 全部取消暂存」、列表上方提交框（`Ctrl+Enter` 提交，单 `Enter` 换行）；**提交只提交索引，绝不先 `git add`** | 勾选后点「暂存」只动勾中的路径；填写信息后提交，未暂存的改动不会被顺手带进去 | 已完成 |

> **G-36 的选型与两处如实说明**：VS Code 本体**没有**行内 blame，开启它的是 GitLens 扩展，所以这一项是"对齐 gitlens 默认观感"，不是"对齐 VS Code 默认值"。① 注释放在**行尾**（Monaco `after` 装饰）而不是左侧 gutter：gutter 会永久占一列宽度，而 99% 的文件里这个开关是关的。② **每行一个装饰，不按提交合并**：合并能省一半装饰数，但只在每段最后一行显示注释——多数行看起来就像没人写过，正好与开关的用途相反；真正需要设上限的是数据（`BLAME_MAX_LINES = 5000`），不是渲染。③ 外部文件（`$GOROOT`/`$GOMODCACHE`）不显示开关：它们不属本仓库，问了只会每次符号跳转都拿到一次失败。

> **G-36 失败时的降级**：`git blame` 不吞错误（没有 `.catch(() => "")`）——吞了会渲染成"一个注释都没有"，读起来像功能坏了。失败时开关禁用并显示「无法读取作者信息」。工作树里有未提交修改时，git 把该行归给工作副本（提交号不是真实提交），注释照常返回，这一点由 `explorer-ipc.test.ts` 的两个用例分别锁定（干净文件交叉核对 `git log --follow`、脏文件只断言"有答案"）。

> **写入类 9 条的公共口径（B14 ~ B18）**：
> 1. **根属于窗口，渲染层永不递绝对路径。** 渲染层只给"仓库内相对路径"，`normaliseNewPath`（名字质量）→ `resolveInside`（越界边界）→ 绝对路径才交给 `explorer-write.ts`。`..` **不在** `normaliseNewPath` 里拒绝，交给 `resolveInside` 报 `outside-root`——否则"你走出了任务目录"会被报成"你的文件名不对"。
> 2. **三类 Windows 名字陷阱在入口就拒**：`CON`/`NUL`/`COM1` 在每个目录都是设备；结尾的点或空格被 Win32 静默剥掉（`mkdir("a.")` 成功但 `a.` 不在）；`C:notes.txt` 是**备用数据流**（写了但在资源管理器里看不见）。三者共同点是"写了但读者找不到"，比报错更坏。
> 3. **一个文件一个 `writeFile`**：重命名符号、搜索替换、代码操作最终都汇到同一处，安全边界只有一份；换行风格在写入层统一保留（`withPreservedEol` 只在原文件纯 CRLF 且新文本纯 LF 时转换，混合风格一律不动——否则 `core.autocrlf=true` 下一次提交触碰全部行）。
> 4. **删除走系统回收站**（`shell.trashItem`），平台无回收站时真删并回报 `trashed: false`。"我能拿回来"是手滑与丢失的区别。
> 5. **批量替换先算计划**：逐文件重读、逐条核对记录里的 `text` 是否仍在原列号上，不在就整文件跳过并计数；计数用整篇文本重跑而非记录条数（每文件只留 20 条）。字面量模式下 `$` 转义，保证读者打的 `$` 还是 `$`。
> 6. **`commit` 只提交索引**，绝不先 `git add`；`unstage` 用 `git restore --staged`，无 HEAD 的仓库只能用 `rm --cached`。
> 7. **不做 `workspace/applyEdit`**：查看器是只读模型，Monaco `RenameProvider` 会把编辑应用到一个下次刷新就丢失的模型上。改法：请求走 client、答案写磁盘、窗口刷新。创建/改名/删除类文件操作（`documentChanges` 里的 `kind`）不实现，如实报告而不是假装支持。
> 8. **测试只用临时目录与临时仓库**，不碰用户工作区真实文件；写盘路径的测试全部真跑 `fs` 与真跑 `git`，不 mock 掉被测行为。

---

## 4. 执行批次（每批一个原子提交）

| 批次 | 内容 | 提交信息 | 验证 |
|---|---|---|---|
| B1 | P-01 | `fix(explorer): reuse the model for a re-read file instead of recreating it` | typecheck + explorer vitest |
| B2 | P-02 P-03 P-04 P-11 | `fix(explorer): make the diff counter, host mount and F7 navigation actually work` | 同上 + 人工 diff 核对 |
| B3 | P-08 | `fix(lsp): never let a dead stdin crash the main process` | `vitest run src/main/lsp` |
| B4 | P-09 | `fix(explorer): only the visible tab answers window shortcuts` | explorer vitest |
| B5 | P-07 | `fix(explorer): keep symbol-jump tabs inside their repository` | explorer vitest |
| B6 | P-10 G-01..G-10 | `feat(explorer): restore the editor features VS Code has on by default` | typecheck + 人工核对清单 |
| B7 | P-05 P-06 | `fix(explorer): 区分暂存区与工作区差异，git 失败不再伪装成"没有改动"` | typecheck + explorer vitest；`diff-target.test.ts` 7 例 |
| B8 | G-08 G-09 G-10 | `feat(explorer): 空白字符/行号三态开关与 Ctrl+G 转到行` | typecheck 双端 + explorer vitest 144 例；`goto-line.test.ts` 5 例、prefs 10 例 |
| B9 | G-11 ~ G-16 | `feat(explorer): 预览标签、拖拽重排、打开列表、历史导航、分屏、关闭未修改` | typecheck 双端 + explorer/stores vitest 334 例；`tab-history.test.ts` 10 例、tabs 新增 13 例、窗口新增 5 例 |
| B10 | G-17 ~ G-20 | `feat(explorer): 问题面板与语义高亮/悬停/内联提示开关` | typecheck 双端 + explorer vitest 347 例；`problems.test.ts` 11 例、`lsp-editor-options.test.ts` 2 例、窗口新增 1 例 |
| B11 | G-22 G-24 ~ G-27 | `feat(explorer): 搜索走 ripgrep，支持流式进度、取消、历史、范围与排序` | typecheck 双端 + explorer/stores/ripgrep vitest 408 例；`ripgrep.test.ts` 23 例（含 1 例真跑 `rg`）、`search-history.test.ts` 13 例、`search-results.test.ts` 14 例、面板 14 例、`explorer-ipc.test.ts` 72 例 |
| B12 | G-28 G-33 G-34 | `feat(explorer): 文件树多选复制、排序切换与按扩展名的图标` | typecheck 双端 + eslint + explorer/stores vitest 445 例；`file-sort.test.ts` 14 例、`file-icon.test.ts` 25 例、`file-selection.test.ts` 11 例、`explorer-interactions` 新增 8 例、窗口新增 1 例（多行复制走 `absolutePath`） |
| B13 | G-36 G-37 G-38 | `feat(explorer): 行内 blame、提交详情与冲突标记` | typecheck 双端 + eslint + explorer/stores/main vitest 575 例；`blame-parse.test.ts` 8 例、`inline-blame.test.ts` 13 例、`explorer-ipc` 新增 4 例（两个真跑 `git blame`）、`explorer-views` 新增 8 例、`explorer-interactions` 新增 5 例、prefs 新增 1 例 |
| B14 | 写层（G-21/G-23/G-29~G-32/G-39 的公共底座） | `feat(explorer): 写入层——改文件、新建/重命名/删除、stage/unstage/commit` | typecheck 双端 + eslint + explorer vitest 503 例；`explorer-write.test.ts` 26 例、`explorer-ipc.test.ts` 92 例（含真跑 `git add/commit`、无 HEAD 仓库 unstage） |
| B15 | G-29 G-30 G-31 G-32 | `feat(explorer): 树内新建/重命名、删除与拖拽移动` | typecheck 双端 + eslint + explorer vitest 503 例；`entry-ops.test.ts` 17 例、`entry-prompt.test.tsx` 9 例、`explorer-interactions` 新增 8 例 |
| B16 | G-21 | `feat(explorer): F2 重命名符号与 Ctrl+. 代码操作` | typecheck 双端 + eslint + explorer vitest 356 例；`workspace-edit.test.ts` 28 例（含 `applyWorkspaceEditToDisk` 8 例） |
| B17 | G-23 | `feat(explorer): 搜索替换——先出计划再写盘` | typecheck 双端 + eslint + explorer vitest 388 例；`search-replace.test.ts` 26 例、`search-panel.test.tsx` 新增 6 例 |
| B18 | G-39 | `feat(explorer): 变更列表的勾选、暂存与提交` | typecheck 双端 + eslint + explorer vitest 399 例；`change-list.test.tsx` 11 例 |
| B19 | G-22（打包侧） | `feat(desktop): 打包内置 ripgrep（依赖 + asarUnpack + asar 路径改写）`、`fix(scripts): 依赖目录检查在 CRLF 检出下解析为空`，另 `fix(desktop): asarUnpack 与路径改写是配套修复，不是偏好` | `ripgrep.test.ts` 28 例（5 例 `unpackedBinaryPath`，含 1 例只改整段 `app.asar`；实跑内置 `rg 15.0.0`）；`check-dependency-catalog.test.mjs` 7 例；`typecheck:node` + eslint exit 0；**完整 `--dir` 打包已跑通并自证 44.9.3**（见下方取证说明） |

> B6 里 G-08 ~ G-10 当时被列为"待办/待人工核对"（缺文案、误判 `Ctrl+G` 为 Monaco 自带），实际由 B8 补齐。

## 5. 每批必跑的验证

在 `apps/desktop` 下：

```
pnpm run typecheck:node
pnpm run typecheck:web
..\..\node_modules\.bin\vitest.cmd run src/renderer/src/components/explorer src/main/lsp
```

人工核对（每批都要在日志里写结论，不写"应该没问题"）：
1. 打开真实任务窗口，按验收标准逐条点。
2. 至少一个 Go 文件（有 gopls）+ 一个非 Go 文件 + 一个 diff + 一个 markdown 预览。
3. 关闭整个窗口重开，确认标签与视图偏好仍在。

## 6. 变更记录

| 日期 | 变更 |
|---|---|
| 2026-12-04 | 建表：P 组 11 条、G 组 39 条；P-05/P-06 因 Git 三类提交视图的并发改动挂起 |
| 2026-12-04 | B8 ~ B11 落盘：G-08 ~ G-20、G-22、G-24 ~ G-27 完成；`Ctrl+G` 更正为「本内核未提供，需自建」；补 G-22/G-25/G-26 三处偏离与实测发现 |
| 2026-12-04 | B12 落盘：G-28、G-33、G-34 完成；补 G-33「无修改时间」与 G-28「复制口径」两处说明；下一步重排 |
| 2026-12-04 | B13 落盘：G-36、G-37、G-38 完成；补 G-36「gitlens 而非 VS Code」「每行不合并」「失败不吞」三处说明；G 组只剩 G-21/G-23/G-29~G-32/G-39 五类需裁决项 |
| 2026-12-04 | 提交号回填：新增「批次 → 提交号」表（B8 ~ B13），G-08 ~ G-20 逐行补齐哈希；下一步列表更新 |
| 2026-12-04 | 裁决并落盘 B14 ~ B18：9 条写操作**全部放行**，按"先确认、可撤销"实现——G-21/G-23/G-29~G-32/G-39 完成；P-05/P-06 状态由「挂起」更正为「已完成（B7）」，原因记在 P 组正文；G-35 由「进行中」更正为「已完成（B7/B13）」。G 组 39 条至此全部落地 |
| 2026-12-04 | B19：打包内置 `rg` 落地（依赖 + `asarUnpack` + `app.asar` 路径改写）；顺带修 `check-dependency-catalog.mjs` 在 CRLF 检出下把整份 `pnpm-workspace.yaml` 解析为空的老毛病（它当时报的是"允许清单该删"，与实际依赖毫无关系）。完整 `--dir` 打包已在本地跑通（改用缓存里的 Electron 40.2.1 绕开 158 MB 下载），产物里 `rg.exe` 存在且可执行 |
| 2026-12-04 | 第八轮：**Electron 版本统一到 44.9.3**。出包改用 `--config.electronDist=<node_modules/electron/dist>`（pnpm 已装的同一份），不再借 40.2.1 缓存；产物 `resources/version`=44.9.3，`icudtl.dat`/`v8_context_snapshot.bin`/`snapshot_blob.bin`/`chrome_100_percent.pak` 与依赖目录同名文件 SHA256 逐一相同。同时**推翻上一轮"归档内可执行"的结论**：同一份 asar 在 44.9.3 与 40.2.1 上跑同一探针，`existsSync` 均为 true、`spawn` 均为 `ENOENT`，只有 `app.asar.unpacked` 副本能跑——`asarUnpack` + `unpackedBinaryPath` 由"偏好"改回"配套的正确性修复"，yml / `ripgrep.ts` / `ripgrep.test.ts` / G-22 四处理由同步改写 |

## 7. 进度看板（滚动更新）

> 每完成一批就在这里改状态，并回填提交号。**这里是唯一的"做到哪儿了"，聊天记录不算。**

### 批次 → 提交号

> G 组表格里只有 B8 ~ B13 之前的条目逐行写了提交号；之后按批次统一记在这里，避免同一批 8 条行里重复 8 次同一个哈希。

| 批次 | 提交 | 覆盖条目 |
|---|---|---|
| B8 | `3767b76a7` | G-08 G-09 G-10 |
| B9 | `986eb663f` | G-11 ~ G-16 |
| B10 | `f033ee0b5` | G-17 ~ G-20 |
| B11 | `f541c4125` | G-22 G-24 ~ G-27 |
| B12 | `f9d34d310` | G-28 G-33 G-34 |
| B13 | `3c8306f09` | G-36 G-37 G-38 |
| B14 | `3fc9ee482` | 写层（无台账条目，是 B15 ~ B18 的公共底座） |
| B15 | `639447b88` | G-29 G-30 G-31 G-32 |
| B16 | `df3037ee0` | G-21 |
| B17 | `81cbbc631` | G-23 |
| B18 | `9f17e4112` | G-39 |
| B19 | `0d3e972b0`（打包）/ `3ebbb14df`（脚本）；第八轮改正 `7abdb7e46`（代码+配置）/ `b7d3f33f9`（台账+日志） | G-22 打包侧；另含 `scripts/check-dependency-catalog.mjs` 的 CRLF 修复 |

### P 组

| ID | 结论 | 提交 | 验收证据 |
|---|---|---|---|
| P-01 | 已完成 | `ae62b1ec2` | typecheck/web + explorer 16 文件全绿；人工：刷新后不再出现 `Cannot add model`，滚动位置保留 |
| P-02 | 已完成 | `9ed4b9005` | 人工：diff 工具栏出现 `1 / N 处变更`，箭头可用 |
| P-03 | 已完成 | `9ed4b9005` | 人工：先开二进制 diff 再开文本 diff，不再空白 |
| P-04 | 已完成 | `9ed4b9005` | 人工：点进正文后 F7 生效；工具栏输入框内不抢键 |
| P-05 | 已完成 | `fb4f37855` | `diff-target.test.ts` 7 例；`explorer-ipc.test.ts` 覆盖 `side: "index"` 取 `:0:<path>`；人工：暂存后再改一行，两组 diff 相加等于 HEAD→工作区 |
| P-06 | 已完成 | `fb4f37855` | 失败转 `failure("failed", stderr)`；前端 `change-list.tsx` 错误分支显示 `stderr` 首行或「未安装 git」，不再退化成空列表 |
| P-07 | 已完成 | `6f2083f0e` | `repository-locate.test.ts` 5 例；人工：F12 跳转后只一个标签且树选中 |
| P-08 | 已完成 | `1f8ec4568` | `session.test.ts` 2 例（error 事件不抛、分帧/排空） |
| P-09 | 已完成 | `ae62b1ec2` | 人工：3 个标签按一次 `Ctrl+Shift+O` 只弹 1 个 |
| P-10 | 已完成 | `c0c74ff10` | 人工：300 行 Go 文件有折叠/当前行/同词/缩进线/minimap/sticky |
| P-11 | 已完成 | `9ed4b9005` | 人工：并排→内联→并排三个来回，左侧行号仍在 |

### G 组

| 层 | 已完成 | 剩余 |
|---|---|---|
| L1 编辑器渲染 | G-01 ~ G-10 | 无 |
| L1 标签与导航 | G-11 ~ G-16 | 无 |
| L3 语言与诊断 | G-17 ~ G-21（G-18~G-20 观感待人工核对） | 无 |
| L4 搜索 | G-22 ~ G-27 | 无（`rg` 内置打包已随 B19 落地，见下方取证说明） |
| L2 树与文件操作 | G-28 ~ G-34 | 无 |
| L5 Git 深化 | G-35 ~ G-39 | 无 |

### 下一步（按顺序）

1. 人工核对 P 组与 L1 的观感项，回填"未通过"的条目。
2. 人工核对写入类能力的活体表现（测试只覆盖逻辑，不覆盖浏览器与桌面外壳）：G-29 ~ G-32（新建/重命名/删除进回收站/拖拽）、G-21（`F2` 改名是否真的改动全仓库引用）、G-23（替换的预览行与写盘结果一致）、G-39（提交后图与变更列表同步刷新）。
3. 收尾全量验证（typecheck 双端 + explorer/stores/main/lsp vitest + eslint），回填所有提交号。
4. 发布侧：`@vscode/ripgrep` 已加为依赖并配 `asarUnpack`（B19）；**Electron 版本已与依赖统一到 44.9.3 并按产物自证**（第八轮）。
   **打包验证【实测】**：electron-builder 默认要下 158 MB 的 `electron-v44.9.3-win32-x64.zip`，本机到 GitHub 与 npmmirror 的 TLS 都不通。绕法是 `--config.electronDist=<apps/desktop/node_modules/electron/dist>`——pnpm 装的本来就是同一份 44.9.3，零网络。产物 `temp/dist-e44/win-unpacked`：`resources/version` = 44.9.3；`icudtl.dat`、`v8_context_snapshot.bin`、`snapshot_blob.bin`、`chrome_100_percent.pak` 与依赖目录同名文件 SHA256 **逐一相同**（`electron.exe` 被改写资源与签名并改名为 `Multica.exe`，不参与比较）；`app.asar.unpacked` 14 个文件，`rg.exe` 5,429,760 字节，执行打出 `ripgrep 15.0.0 (rev 3a612f88b8)` / `+pcre2`；asar 内 `out/main/index.js` 含 `unpackedBinaryPath` 与 6 处 `app.asar.unpacked`，entry `ripgrep-win32-x64/bin/rg.exe` 标记 `unpacked=true`。
   **命令行坑**：`-c.directories.output=…` 在 PowerShell 下被拆成 `-c` + `.directories.output=…`，electron-builder 把后者当**配置文件路径**去读，报 `ENOENT …\.directories.output=…`；必须写 `--config.directories.output=…`。
   **机制结论【实测，44.9.3 与 40.2.1 双版本一致】**：`fs.existsSync("…app.asar\…\rg.exe")` = true（asar 层对 `fs` 透明），但 `spawn` 同一路径 = `ENOENT`；把首段改写为 `app.asar.unpacked` 后 `status=0`。所以 `asarUnpack` 与 `unpackedBinaryPath` 是**配套的正确性修复**——上一轮"归档内可执行、67 vs 70 ms"已作废（探针没留脚本、没校验 `spawn` 结果），详见 `日志_2026-12-04.md` 第八轮。
   **跨架构残留**：optional 依赖只装宿主平台的，所以 arm64 Mac 上出的 x64 包不会带 x64 `rg`（解析时包装包直接抛错 → 落到 PATH 或内置扫描器）。要覆盖需在 `pnpm.supportedArchitectures` 里显式列 `cpu/os`，那会让安装体积翻数倍——本轮不做，作为已知边界记在这里。
