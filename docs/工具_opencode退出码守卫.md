# 工具：opencode 退出码守卫（opencode-guard）

> **⚠️ 已废弃并删除（2026-10-30 14:45）。本文件仅作历史分析保留，不要按其中的安装/构建步骤操作。**
>
> 删除原因（两条实测硬证据）：
> 1. **包装器打不中目标**：即便修正退出码，Multica 侧 `case "error"` → `handleErrorEvent` 仍无条件
>    `finalStatus="failed"`（双重闸门）；且 2.x 的 `run` 只是后台 service 的瘦客户端，
>    Job Object 只能杀瘦客户端，停不掉后台工作。
> 2. **改错了落点**：agent 执行与判定在**客户端 daemon**（`multica.exe`），不在服务端。
>
> 已删除内容：源码 `tools/opencode-guard/`、PATH 上的 `D:\JavaSofewares\npm-cache\opencode.exe`
> 及其 `.bak`（备份于 `temp/removed-wrapper-20261030/`，含 SHA256）。`opencode` 已解析回
> npm 原生 `opencode.cmd` → `node_modules/@opencode/cli/bin/opencode.exe`（v2.2.2）。
> 现行结论见 `memory.md` 第四节。

> 更新时间：2026-10-30 ｜ 源码：~~`tools/opencode-guard/`~~（已删除）｜ 部署：~~`D:\JavaSofewares\npm-cache\opencode.exe`~~（已删除）

## 一、要解决的问题

Multica 用 `opencode run --format json --dangerously-skip-permissions <prompt>` 以非交互方式驱动智能体。
opencode v2 存在上游缺陷（[anomalyco/opencode#50062](https://github.com/anomalyco/opencode/issues/50062)）：

```
packages/cli/src/run/noninteractive.ts
  session.step.failed        → emittedError = true; process.exitCode = 1
  session.execution.succeeded → return（不清零）
```

任何一步遇到**瞬时故障**（provider 断流、输出不完整）被自动重试并最终完成，退出码仍是 1。
Multica 在 `server/pkg/agent/opencode.go:227` 判 `exitErr != nil && status == "completed"` → 强制改判 `failed`，
于是**已完成的任务被记成失败**。

上游状态（2026-10-30 实测）：修复 PR #50068 已关闭未合并，#52885 仍 open；官方 bot 于 2026-10-28 在最新 `dev` 复现。

## 二、为什么不用其他三种做法

| 候选 | 结论 | 依据 |
|---|---|---|
| 改 Multica 的 `multica.exe` | 不满足"抗更新" | 客户端二进制，桌面端自动更新会覆盖 |
| 改 opencode 本体 | 不可行 | 是 bun 编译的单文件可执行（`@opencode/cli/bin/opencode.exe`，253 MB），无源码可改；二进制 patch 每次升级即失效 |
| opencode 插件（`~/.config/opencode/plugins/`） | **实测不可行** | 插件只被加载进 `opencode serve --service` 后台服务进程（探针日志 `argv=["B:/~BUN/root/opencode","serve","--service"]`），而退出码由 `run` 客户端进程决定；且 `event` 钩子只能读事件，改写后的对象仅用于插件自身逻辑（见现有插件 `orca-opencode-status.js:886`），不回写事件总线 |
| 降级 opencode 到 v1.18.31 | **不可行** | v1 CLI 读不了 v2 schema 的 `opencode.db`，任何命令直接 exit 1（[#55731](https://github.com/anomalyco/opencode/issues/55731)），会把"偶发假失败"变成"必然全失败" |

## 三、采用方案：PATH 前置的原生 exe 包装器

```
D:\JavaSofewares\npm-cache\opencode.exe                                    ← 本包装器（新增，不受 npm 管理）
D:\JavaSofewares\npm-cache\node_modules\@opencode\cli\bin\opencode.exe     ← 真实 opencode v2.2.1
```

生效原理（已实测）：

1. Multica 的 `exec.LookPath("opencode")` 按 `PATHEXT`（`.COM;.EXE;.BAT;.CMD…`）在**同一目录内**尝试扩展名，
   `.exe` 先于 `.cmd` → 命中包装器。实测 `LookPath("opencode")` = `D:\JavaSofewares\npm-cache\opencode.exe`。
2. Multica 的 `resolveOpenCodeNativeFromShim` 只对 `.cmd` 生效（`if ext != ".cmd" return ""`），
   因此包装器**不会**被进一步解析回真实二进制。
3. npm 更新 opencode 只重写 `opencode` / `opencode.cmd` / `opencode.ps1` 与 `node_modules`，
   不删除顶层 `opencode.exe` → 升级后包装器仍在原位。
4. Multica 更新后重新探测，`LookPath` 仍命中同一个 `.exe` → 行为不变。

**这就是"两侧更新都不改变行为"的全部依据。**

## 四、判定规则（与 Multica 完全同源）

复刻 `opencode.go:processEvents` 的 step 括号状态机，EOF 后当且仅当以下三条全部成立，才把非 0 退出码归一为 0：

1. 未见到 `error` 事件（Multica 的 `handleErrorEvent` 无条件判 failed）
2. `openStep == false`（不存在未闭合的 `step_start`）
3. `awaitingContinuation == false`（最后一个 `step_finish` 的 `reason` 不是 `tool-calls`，且当前 step 无待回灌的本地工具结果）

否则原样透传真实退出码。归一化时在 stderr 打一行：

```
[opencode-guard] normalized exit 1 -> 0: run completed cleanly (no error event, all steps closed) after 3m40s; see anomalyco/opencode#50062
```

### 4.1 诊断摘要（方案 E，2026-10-30 追加）

每次 `run` 收尾**额外**打一行事件流形态，**纯诊断、不参与判定、不影响退出码**：

```
[opencode-guard] stream events=2 steps=1 finish=0 open=1 void=1 awaiting=0 err=0 exit=0 dur=2.4s
```

| 字段 | 含义 | 用途 |
|---|---|---|
| `events` | 成功解析的 JSON 事件数 | 判断 stdout 是否根本不是 JSON 流 |
| `steps` / `finish` | `step_start` / `step_finish` 计数 | 上游流结构变化的第一指标 |
| `open` | EOF 时仍有未闭合的 step | `noTerminalSignal` 的直接触发条件 |
| `void` | 缺 `step_finish` 的步数（`steps - finish`） | **上游 #59652 的签名**，单步 run 恒为 1 |
| `awaiting` | 最后一步仍待续 | `awaitingContinuation` |
| `err` | 是否出现 `error` 事件 | `handleErrorEvent` |
| `exit` | 最终对外退出码（归一化后） | 与 `normalized=1` 标记配合区分"救过"与"本来就 0" |

设 `OPENCODE_GUARD_QUIET=1` 可关闭该行。设计意图：以后若上游又改流、或 Multica 侧误判，
**先看这一行就能分清"是流变了 / 真失败 / 探测失败"**，不用再回头翻源码猜。

### 4.2 重要更正：本守卫**拦不住** #50062 的原始场景（2026-10-30 实测）

前面"归一化非 0 退出码"这条能力，对 #50062 的**真实触发路径无效**。原因是双重闸门：

| 闸门 | 位置 | #50062 场景下的行为 |
|---|---|---|
| ① `error` 事件 | Multica `opencode.go:case "error"` → `handleErrorEvent` 无条件 `finalStatus="failed"` | 该场景**必然**伴随 `error(provider.transport)` 事件 → Multica 直接判 failed |
| ② 非 0 退出码 | Multica `opencode.go:360` `exitErr != nil && status=="completed"` | 仅当闸门①未触发时才起作用 |

而本守卫的 `completed()` 同样把 `sawError` 视为失败（这是刻意与 Multica 对齐），
因此**守卫在 #50062 场景下不会归一化**，实测 `err=1 exit=1` 原样透传。

> 换句话说：守卫能兜住的是"退出码非 0、但事件流里没有 error 事件"的少数形态；
> 而 #50062 的定义就是"发生过 error 事件"。**要真正消除误判，必须改 Multica 侧的 error 判定**，
> 或让守卫在"error 后出现新 step 且有产出"时翻盘 —— 但后者单独做是白工，因为闸门①仍在 Multica 那边。

## 五、其他设计要点

- **只在 `opencode run …` 时接管 stdout**（行级透传 + 解析）。其他子命令（TUI / `models` / `serve`）
  让子进程**直接继承** `os.Stdout`，保留 TTY 属性 —— 否则 TUI 会因 stdout 变成管道而降级。
- **Job Object 绑定**：Windows 上 Multica 取消任务时只 `Kill()` 直接子进程（`proc_windows.go:52`），
  不加 Job 会残留真实 opencode 继续跑。包装器用 `CreateJobObjectW` + `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`
  把子进程纳入 Job，包装器死亡时子进程随之结束。
- **逻辑验证**通过 5 条等价事件流（`testdata/fake`）覆盖：完整完成+exit1（归一 0）、完整完成+exit0、
  带 error 事件（保持 1）、step 未闭合（保持 1）、待续未开始（保持 1）。

## 六、生效条件

包装器已部署，但 **Multica daemon 需重启一次**：
daemon 在 `LoadConfig`（启动时）探测并缓存 `entry.Path`，当前缓存仍是 `...opencode.cmd`。
重启后重新探测即命中 `opencode.exe`，此后无需再管。

命令行直接使用（含用户交互式 TUI）**已即时生效**，无需重启。

## 七、维护

| 场景 | 动作 |
|---|---|
| 改了 `main.go` | `go build -trimpath -ldflags "-s -w" -o build/opencode.exe .`，再复制到 `D:\JavaSofewares\npm-cache\opencode.exe` |
| 回归测试 | `FAKE_MODE=<mode> build/opencode.exe run --format json x`，对照 `testdata/fake` 的 5 个模式（须先 `export OPENCODE_GUARD_REAL=$PWD/testdata/fake.exe`，5/5 才是通过） |
| 关闭诊断摘要 | 设环境变量 `OPENCODE_GUARD_QUIET=1`（只静音那行 stream 日志，不影响归一化） |
| 回退 | 删除 `D:\JavaSofewares\npm-cache\opencode.exe`；`LookPath` 自动回落到 `opencode.cmd` |
| 换机器 | 打包 `main.go` 重新编译；或设 `OPENCODE_GUARD_REAL` 指向真实二进制做临时验证 |
| 上游修复后 | 直接删掉包装器即可；包装器无副作用，不修复也不会出错 |

## 八、已知边界

### 8.1 单步 run 不吐 `step_finish`（上游 #59652）—— 已被服务端 v2 合同豁免

本机实测（v2.2.1，`run --format json "只回复两个字：好的"`）：

```
[opencode-guard] stream events=2 steps=1 finish=0 open=1 void=1 awaiting=0 err=0 exit=0 dur=2.4s
```

即单步（纯文本）run 的事件流只有 `step_start, text`，**最后一步固定不输出 `step_finish`**。
但**不会**导致 Multica 误判失败 —— 服务端 commit `aec9b0b16` 的 `processEvents` 已实现 v2 合同：

```go
exitIsTerminal := opencodeUsesV2Contract(b.cfg)   // BuiltinRuntime && CLIVersion.Major >= 2
case openStep && !exitIsTerminal:             → failed
case awaitingContinuation && !exitIsTerminal: → failed
case lastStepVoid:                            → failed
```

v2 下前两条被短路，只剩 `lastStepVoid`。三种真实流（纯文本 / 单工具 / 两工具）已逐条实测，
在 v2 合同下**全部判 completed**。

> 注：包装器自身的状态机仍是 1.x 语义（`open=1` 时不归一化）。这在单步场景下是"少救"而非"错杀"：
> 退出码为 0 时原样透传，退出码非 0 时不救，而 Multica 在 v2 下不看退出码翻转 completed → 两侧结论一致。

### 8.2 残余风险

| 编号 | 风险 | 触发条件 | 后果 | 处理 |
|---|---|---|---|---|
| R1 | `lastStepVoid` | `step_start` 后既无 `step_finish` 也无任何 part | 判 failed | **有意设计**（防真挂死），不改 |
| R2 | `step_start` 后直接 EOF | 进程在首个 step 开头被外部杀掉 | 假成功 | 概率极低，靠 `open=1` 摘要事后可辨 |
| R3 | CLIVersion 探测失败 | `opencode --version` 解析不出 `Major` → 回落 1.x 合同 | **单步任务静默全灭**（最现实） | 摘要 `void=1` 是唯一线索；已确保 `--version` 走守卫透传实测正常（`opencode v2.2.1`） |

### 8.3 其他

- 归一化分支在本机**无法真实触发**（需 provider 断流），因此用等价事件流验证逻辑；真实触发概率约 3/7（历史统计）。
- 包装器多一层进程，`run` 模式下 stdout 延迟增加约一行（亚毫秒级），不影响 Multica 的流式展示。

### 8.4 opencode 2.2.2 实测（2026-10-30，升级后复核）

**结论：#50062 与 #59652 在 v2.2.2 均未修复，包装器不能撤。**

| 项 | 证据 |
|---|---|
| 官方 changelog | v2.2.2 共 34 条改动、v2.2.1 共 47 条，**无一条**涉及退出码 / noninteractive run |
| 上游 issue | [#50062](https://github.com/anomalyco/opencode/issues/50062) **仍 open**；官方 bot 2026-10-28 在最新 `dev`（`62ae125`）仍复现 |
| 二进制取证 | v2.2.2 的 `run` 逻辑中 `session.step.failed` 分支依旧 `process.exitCode=1` 后 `continue` |
| **本地端到端复现** | 用 OpenAI 兼容 mock（首次 agent step 发半截 SSE 后断 socket）驱动 v2.2.2：事件流 `step_start, text(Partial answ), error(provider.transport), step_start, text(Hello, world.)`，进程 **exit 1** |
| #59652 | 单步 run 实测 `steps=1 finish=0 void=1`，最后一步仍无 `step_finish`；v2 合同已豁免，无实际影响 |

**升级未破坏既有机制**：npm 重写了 `opencode` / `.cmd` / `.ps1` 与 `node_modules`，
顶层 `opencode.exe`（包装器）hash 不变、仍在原位 —— "抗更新"结论继续成立。
新增的 `opencode2` / `opencode2.cmd` / `opencode2.ps1` 是 2.2.2 起的 bin 别名（指向同一二进制）
不影响 `LookPath("opencode")`。

**2.x 架构注意**：`opencode run` 已是后台常驻 service 的瘦客户端
（`opencode_v2.go` 注释：signalling the client's process group no longer stops the work that run started）。
本机 service 常驻 `127.0.0.1:28894`。因此**本包装器的 Job Object 只能杀掉瘦客户端，杀不掉后台执行的工作**；
取消任务须走 Multica 的 session interrupt（服务端已实现 `b.session.set(sessionID)`）。
Job Object 保留仅用于防止瘦客户端残留，不再是"停止工作"的手段。
