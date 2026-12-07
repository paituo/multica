# 方案：禅道缺陷 ↔ AI造价工作台 待办任务定时同步（Autopilot）

> 状态：**已实施并实跑验证**（2026-11-19 18:00 正向；2026-12-03 12:24 反向回写联调通过）
> 工作区：`AI造价工作台` = `bowei-agent-work`，`c41eaa55-8ffc-49a0-aee9-f2a46c74353e`
> 代码：`D:\GoProjects\bowei-work-agent\scripts\zentao-sync\`（业务源码仓库内，随仓库版本管理；目录 2026-12-03 由 `bowei-agent-work` 改名为 `bowei-work-agent`，与远端仓库同名）
> 回写口径：2026-12-03 14:15 用户确认 —— 注入人按缺陷指派人填、缺陷原因常量 `coding` 不改；回写只做到「已解决」，验证/关闭仍走禅道

---

## 一、要解决的问题

禅道（`bug.jxbw.com/zentao`，产品 1048「电力技经工作通 Ework」）里的缺陷，目前只能人工上禅道看。
需要：**缺陷自动变成工作台里的待办任务；缺陷被别人解决后，任务自动进「已解决」**；**在工作台把任务标记完成后，禅道缺陷自动置为「已解决」**，两头都不用手工搬。

约束与前提（都是实测过的）：

- 禅道 12.5.3，未登录一律跳登录页，**没有匿名接口**；老式「应用」API 需要超管配置 code+key，当前不可用。
- 但本机 **gotray 托盘**（`127.0.0.1:57321`）能拿到网关 token，配合 `gateway.jxbw.com/getUserPassword` 可换出账号密码并程序化登录禅道——这条链路 2026-11-19 已验证（见 `docs\接口_网关token与门户SSO.md`）。
- Multica 业务 API 必须带 `?workspace_id=`；`done` 状态的 handler 是 `none`，推进去不会触发智能体运行。

---

## 二、总体结构

```
Windows 计划/Autopilot 定时
        │
        ▼
Multica Autopilot「禅道缺陷同步」(run_only, */30 * * * *, Asia/Shanghai)
        │  起一次智能体运行，只给它一句话：跑脚本、贴结果
        ▼
智能体「禅道缺陷同步器」(runtime=Opencode local, c91153ef)
        │
        ▼
zentao_sync.ps1（全部业务逻辑在这里，纯 HTTP，不依赖大模型判断）
        ├─ 禅道：hook → 网关 token → getUserPassword → DES 解密 → 登录 → 抓 all / unresolved 列表 (+ 详情)
        └─ Multica：GET /api/issues 建映射，POST 建任务，PUT 改状态 / 写元数据
```

**设计要点：大模型只做"执行器"，不做"判断器"。** 建任务、改状态全部由脚本确定性完成，
智能体只负责跑命令和回报，避免每次运行的行为漂移。

---

## 三、字段映射

| 禅道 | Multica 任务 | 说明 |
|---|---|---|
| Bug ID | 标题前缀 `[禅道#999769]` + issue 元数据 `zentao_bug_id` | 元数据是唯一映射真源；标题前缀是兜底 |
| Bug 标题 | issue title | 超 200 字截断 |
| 状态（激活/已解决/关闭） | 元数据 `zentao_status` → 驱动 issue status | 见下表 |
| 优先级（紧急/高/中/低） | `urgent` / `high` / `medium` / `low` | 未知值落 `medium` |
| 级别（严重/一般/建议…）、类型、创建者、创建时间、当前指派 | issue description 头部字段块 | 纯文本展示 |
| 指派给（员工姓名） | 任务负责人 + 元数据 `zentao_assignee` | 姓名在 Multica 成员里存在才设，见三之三 |
| 重现步骤（详情页正文，截到「历史记录」前，≤1500 字） | description「### 缺陷内容」 | 抓 `bug-view-<id>.html?onlybody=yes` |
| Bug 链接 | description 里的 `禅道链接` + 元数据 `zentao_url` | |

**不建任务的情形**：只同步「未解决（unresolved）」缺陷。历史已解决/已关闭缺陷不会补建，避免一次性灌几百条。

**反向（工作台 → 禅道）字段映射**：任务被人工标记 `done`、而禅道缺陷仍是「激活」时，按下列规则把缺陷置为「已解决」。

| 禅道字段 | 取值 | 来源 / 理由 |
|---|---|---|
| 提交地址 | `POST bug-resolve-<id>.html` | 表单 `action` 为空即提交到自身，`enctype=multipart/form-data` |
| `uid`（CSRF） | 页面内联脚本 `kuid = "..."` | 每次渲染不同，必须现抓，不能复用 |
| `resolution`（解决方案，下拉） | `fixed`（已解决） | 其余选项是「重复/设计如此/不做处理/延期」等，与「完成了」语义不符 |
| `resolvedBuild`（解决版本） | `trunk`（主干） | 该产品没有按版本管理构建，trunk 是唯一常规选项 |
| `defectReason`（缺陷原因，下拉） | `coding`（编码缺陷） | **禅道侧必填**；2026-12-03 裁决：固定取此值，不做按类型的动态映射，常量 `$ResolveDefectReason` 不改 |
| `responsible`（注入人，下拉） | 缺陷当前指派人，为空时取创建者 | **禅道侧必填**；2026-12-03 裁决：固定按指派人填写（`$bug.assignedTo`），为空回退 `openedBy`；候选列表里找不到该显示名时保持表单默认并 `[resolve][warn]` |
| `resolvedDate` | 提交时刻 | 表单默认值 |
| `assignedTo`（指派给） | 表单默认（产品默认测试人） | 照抄页面默认值，等于人点开表单直接提交 |
| `comment`（备注） | Multica 任务内容 | 见下条优先级 |

备注内容（`-CommentMode`，默认 `auto`）：① 任务描述里模板尾之后的人工补充 → ② 最近的 5 条任务评论（`作者：内容`）→ ③ 兜底 `任务 EWORK-xxx 已在 Multica「AI造价工作台」标记完成。`，末尾统一追加 `[Multica EWORK-xxx 自动回写]`，上限 2000 字。

## 三之二、截图 / 附件：只给链接，不复制文件（2026-12-03 定稿）

**口径**：任务描述里给出禅道原文件链接，要看图点链接进禅道看。不下载、不上传、不占工作区存储。

**为什么不做上传**（此前试过，已回退）：Multica 的 CSP 是 `img-src 'self' https: data:`
（`server/internal/middleware/csp.go:11`），禅道是 `http://bug.jxbw.com`（实测 https 握手失败），
http 外链必被浏览器拦成裂图。要在任务页里看图，只能把字节搬进 Multica 附件域——多一跳存储、
多一份副本、还要处理体积上限与鉴权。收益只是"少点一次链接"，不值得。

| 环节 | 实现 | 说明 |
|---|---|---|
| 抓取 | `Get-BugSnapshot`：一次抓详情页同时产出正文 / 图片清单 / 附件清单 | 正文里 `<img src="/zentao/file-read-N.ext">` 原位替换成 `[图N]` 标记，不取字节 |
| 描述 | `### 截图与附件（禅道原图）` 小节：`- [图N](禅道原图URL)` / `- [文件名](下载URL)` | 编号与正文 `[图N]` 一一对应；链接需禅道账号，未登录会跳登录页 |
| 建任务 | 不再带 `attachment_ids` | 少一次上传调用，建任务更快 |

**保留的逃生口**：`-WithAssets` 才下载并上传到 Multica 附件库、描述内嵌 `![图N](markdown_url)`；
此时 `-MaxAssetMB`（默认 8）与 `-MaxAssetsPerBug`（默认 10）生效，超限降级为原链接。
`-NoAssets` 保留为兼容旧调用，等价于默认行为。

**回填**：`-BackfillAssets` 对「已映射且禅道仍未解决」的任务补写链接小节。幂等判据是描述里
已有 `### 截图与附件（禅道原图）`；仍是旧版内嵌图片小节（`### 缺陷截图与附件`）的任务会被
截断旧段后改写成链接版，不叠加。已关闭缺陷的任务不回填。

## 三之三、负责人：按指派给姓名匹配 Multica 成员（2026-12-04 落地）

**口径**：禅道「指派给」是**员工姓名**（realname）。Multica 成员**按姓名全等**匹配；
姓名对不上时，再用 `assignee_aliases.json`（姓名 → 企业邮箱）**按成员邮箱全等**匹配一次。
两路都没命中才留空。

**为什么要有邮箱这一路**：受邀新注册的同事，Multica 的显示名可能是拼音、昵称或由邮箱前缀
自动生成，不一定是中文姓名；只按姓名匹配会长期匹配不上。邮箱是唯一稳定的标识。

**取值形态**（实测 149 条缺陷）：`王海民×11`、`刘岳×8`、`万可×5`、`张洪堃×5`、
`朱卫华×3`、`胡立凡×2`、`未指派×1`、`Closed×114`（已关闭缺陷列表的展示值，不是人名）。

| 环节 | 实现 | 说明 |
|---|---|---|
| 成员名单 | `GET /api/workspaces/{id}/members` | 取 `name` + `email` + `user_id`，一次调用，全轮复用 |
| 匹配 1 | `ConvertTo-NameKey`：去空白 + `FormKC` 归一化 + 小写后全等 | 不做包含/模糊匹配，避免张冠李戴；`未指派`/`Closed`/空值显式排除 |
| 匹配 2 | 姓名查 `assignee_aliases.json` → 企业邮箱 → 成员 `email` 全等 | 表缺失/格式错只降级为按姓名匹配；新同事在这里加一行即可，不用改代码 |
| 建任务 | `assignee_type=member` + `assignee_id=<成员 user_id>` | 源码约束：`issue.go:4621` 对 `member` 按 **user_id** 查工作区成员 |
| 存量 | 3.5 步补设：已映射 + 禅道未解决 + 任务无负责人 | 人工已指派的（含派给智能体）**不动**；`-ForceAssignee` 才覆盖 |
| 盘点 | 3.6 步：有姓名但还不是成员的缺陷按人汇总告警 | 只统计不写数据，`assignPending` 进完成行；成员到位后下一轮自动补设 |
| 留档 | 元数据 `zentao_assignee` = 禅道指派人姓名 | 便于追溯"为什么派给他"，也便于日后做改派比对 |
| 降级 | 成员名单拉取失败 → 用 `logs/members_cache.json`（7 天内） | 仍失败则本轮跳过指派并 WARN，不影响建任务与状态同步 |

**邀请不是加人**（源码事实）：`POST /api/workspaces/{id}/members` 现在执行的是
`CreateInvitation`（旧的 instant-add 已被替换），落库是一条 `status=pending` 的邀请，
7 天过期；成员关系只在被邀请人**用自己的账号登录并 `POST /api/invitations/{id}/accept`**
后才创建（`invitation.go:510` 校验 `user.email == invitee_email`）。管理员无法代接受。

**邀请链接**：`https://multica.ai/invite/{invitation_id}`。邮件由云端发出，但
`booway.com.cn` **没有公网 MX**（公共 DNS 223.5.5.5 / 8.8.8.8 均查不到，A 记录是内网
`192.168.0.3/0.5`），所以这个域的信箱收不到云端邀请信，链接要人工转达。

**边界**：① 人在 Multica 不存在（或受邀未接受）时无法设负责人，只会进 3.6 的告警清单；
② 禅道改派不会自动跟随，除非显式 `-ForceAssignee`；③ `-NoAssignee` 可整体关闭。

**实测（2026-12-04）**：24 条未解决缺陷中 8 条指派「刘岳」，全部补设为负责人（含 1 条因瞬时网络
失败下轮收敛）；35 条原有负责人任务 **0 条被改动**；任务状态 **0 变化**；8 条均写入 `zentao_assignee`。
同日 dry-run 覆盖率盘点：**16 条指派未落地** → 王海民 10、胡立凡 2、张洪堃 2、朱卫华 1、万可 1。

## 四、状态机

| 禅道侧 | Multica 任务当前 | 动作 |
|---|---|---|
| 激活，且无对应任务 | — | **新建**（`todo`；负责人按三之三匹配成员，匹配不上则不指派） |
| 已解决 / 关闭 | `todo`、`in_progress`、`in_review`、`blocked` | **转 `done`（已解决）** |
| 已解决 / 关闭 | 已是 `done` | 跳过 |
| 激活（禅道侧被重新激活：元数据上次为已解决/已关闭） | `done` 且未指派智能体 | **退回 `todo`**（禅道是真源） |
| 激活（人工在工作台点了完成：元数据上次仍是激活） | `done` 且未指派智能体 | **反向回写禅道为「已解决」**，任务保持 `done` |
| 激活 | `done` 但已指派智能体 | 跳过并 WARN（避免误启动智能体运行） |
| 任意 | `cancelled` | **一律不动**（人已决定不做） |
| 缺陷在禅道已删除 | 有任务 | 跳过并 WARN，任务保留 |

> 「已解决」在 Multica 侧就是系统状态 `done`（category=done，handler=none）。
> 没有另建自定义列——原生列在筛选/看板里语义最清楚，也不会挂 handler 误触发运行。

## 五、幂等与去重

- 映射全部从 Multica 侧重建：读 `GET /api/issues?limit=200`，取每条 `metadata.zentao_bug_id`。**脚本不存本地状态文件**，删了重装也不会重复建。
- 兜底二通道：元数据写入曾失败的条目，按标题 `^\[禅道#(\d+)\]` 识别，下一轮不会重复建（实测触发过这条：EWORK-47 元数据只写进去一半）。
- 单轮新建上限 `-MaxCreate`（默认 50），超出留到下一轮。
- HTTP 写操作带重试：2026-12-04 起 6 次、退避 `min(8, 2×n)` 秒。起因是本机 .NET 对 `api.multica.ai`
  的 TLS 握手偶发 EOF（同批次实测 2/8 成功，curl 同端点 8/8），且失败文案不稳定（有时是
  `SSL connection could not be established`，有时直接抛内层 `Received an unexpected EOF...` 或
  `An error occurred while sending the request`），旧判定只认第一种，第二次尝试就判死。

## 六、调度配置

| 项 | 值 |
|---|---|
| Autopilot | `禅道缺陷同步` `d7e8508b-0139-403a-aeeb-a9dee922cdb0`，`run_only`，`active` |
| 智能体 | `禅道缺陷同步器` `d00502e6-22b6-47ca-952b-f94fd93889c9`，runtime `Opencode (TST-liuyue)` `c91153ef` |
| 触发器 | `7d8aa27e-a86d-4870-aca4-239390240016`，cron `*/30 * * * *`，`Asia/Shanghai` |

改频率：重跑 `setup_autopilot.ps1 -Cron '0 * * * *'`（幂等，只更新触发器）。
暂停：Multica 界面把 autopilot 置 paused，或 `PATCH /api/autopilots/{id}` 传 `{"status":"paused"}`。
立即跑一次：界面「运行」，或 `POST /api/autopilots/{id}/trigger`。

> 手工 `PATCH .../triggers/{id}` 时偶发 `workspace_id or workspace_slug is required`（query 被吞），重发一次即可；脚本里的 `setup_autopilot.ps1` 不受影响。

## 七、验证记录（2026-11-19，均为实跑）

| # | 验证项 | 结果 |
|---|---|---|
| 1 | 禅道抓取 | `all` 61 条、`unresolved` 28 条（状态分布：激活 28 / 已解决 33） |
| 2 | dry-run | 首轮计划新建 28 条，0 条已映射 |
| 3 | 单条实建 | EWORK-32：`status=todo`、`priority=urgent`、4 个元数据齐全、description 含字段块与重现步骤 |
| 4 | 全量实建 | 27 条成功 + 1 条瞬时 SSL 失败（`failed=1`，退出码 1），重跑补齐第 28 条（EWORK-60） |
| 5 | 幂等 | 再跑一次：`created=0`，`skipped=28` |
| 6 | **已解决回写** | 临时任务挂已解决缺陷 1001253 → 同步后 `todo -> done`（resolved=1） |
| 7 | **重新激活回退** | EWORK-60 手工置 `done`（缺陷仍激活）→ 同步后 `done -> todo`（reopened=1） |
| 8 | Autopilot 端到端（手动） | 18:00:06 触发 → 脚本执行 → 18:00:17 完成，回报 `created=0 skipped=28`，`issue_id=null`（确认 run_only 不建流水任务） |
| 9 | **cron 真触发** | 18:00:54 由 `*/30` 自动触发（`source=schedule`、`trigger_id` 非空），18:00:57 脚本跑完、退出码 0，结论与手动轮一致 |

当前工作台状态：58 个任务 = 29 个历史 cancelled + 28 个禅道缺陷待办 + 1 个原有 todo。

## 七之二、反向回写联调记录（2026-12-03，均为实跑）

| # | 验证项 | 结果 |
|---|---|---|
| 1 | 解决表单契约 | `bug-resolve-990234` 抓取到 15 个字段，`uid` 来自页面 `kuid`，`status` 隐藏域固定 `resolved` |
| 2 | **真实回写** | bug 990234 提交 `resolution=fixed` → 列表状态变「已解决」 |
| 3 | **还原** | 立刻 `bug-activate` → 状态回「激活」、指派人回「万可」，`RESTORE OK` |
| 4 | 分支联调（人工完成） | 临时把 EWORK-128 置 `done`，dry-run 输出 `[dry][resolve] 禅道#1004750 激活 -> 已解决（备注 65 字）`，`zentaoResolved=1`；禅道未被写 |
| 5 | 分支联调（禅道重新激活） | 元数据置「已解决」+ 任务 `done` → 输出 `[reopen] … → 任务退回 todo`，`reopened=1`，未触发第二次回写 |
| 6 | 首轮真实同步 | `created=0 resolved=1 reopened=0 zentaoResolved=0 failed=0`（仅正向纠正 EWORK-127） |
| 7 | 必填项踩坑 | 首版 POST 被拒：`『缺陷原因』『注入人』『新版本名称』『所属项目』不能为空`。根因两条：复选框 `createBuild` 未勾选却被按 `value=1` 提交（触发“新建版本”分支）、`defectReason` 由页面 JS 动态插入不在 form 范围内 |

## 七之三、资产同步联调记录（2026-12-03，均为实跑）

> **结论已变更**：本节 1–7 行是「把图片搬进附件域」方案的实测记录，该方案当天晚些时候按业务
> 决定回退为「只给禅道链接」（见三之二）。记录保留，用于说明为什么改方向、以及 `-WithAssets`
> 逃生口确实可用。

| # | 项 | 结果 |
|---|---|---|
| 1 | 图片形态 | 22 条未解决缺陷共 28 张 png、9.28 MB；URL 形如 `/zentao/file-read-<id>.png`，匿名访问实测 200 且内容与带会话一致 |
| 2 | CSP 判据 | `img-src 'self' https: data:`；禅道 https 握手失败 → 外链必裂图，只能上传到附件域 |
| 3 | 上传契约 | `POST /api/upload-file`（multipart `file`）→ `{id, markdown_url}`；markdown_url 形如 `https://multica.ai/api/attachments/<id>/download` |
| 4 | 单条真实上传 | bug 992061 → 1 张 129,125 B，上传成功；浏览器访问 markdown_url 302 到 `static.multica.ai` 的 CloudFront 签名地址并加载成 1709×937 图片 |
| 5 | 单条真实回填 | EWORK-57 描述追加截图小节，回读 `descLen 348 → 505`、含小节与图链接；**浏览器打开任务页图片正常显示**；原描述备份在 `temp\desc_backup_EWORK-57_20261203_150451.md` |
| 6 | 全量 dry-run | `-DryRun -BackfillAssets`：候选 22 条，18 条有图共 28 张、4 条无图无附件，`assets=18 failed=0`，无新建无状态变更 |
| 7 | 门禁 | `ci.ps1 -Level L1` 全 PASS；提交 `fdd46ebe` 已推送 `origin/master` |

**回退后（链接版）的实跑**，提交 `823170b2`：

| # | 项 | 结果 |
|---|---|---|
| 8 | 首轮回填 | 17 条写入（16 新增 + EWORK-57 改写旧小节），`assets=17 failed=0`；发现小节被 append 到模板尾之后 |
| 9 | 位置修正后重跑 | 17 条 `重排到正文之后` 全部成功，`failed=0` |
| 10 | 全库口径 | 124 条任务：旧标题 0 / 内嵌图 0 / 新标题 18 / 小节错位 0 |
| 11 | 链接可达 | `file-read-2499697.png` 实测 200、`image/png`、129,125 B |
| 12 | 幂等 | 再跑 `-DryRun -BackfillAssets` → `assets=0`（余 4 条为无图无附件） |

## 八、失败模式与处置

| 现象 | 原因 | 处置 |
|---|---|---|
| `本机 hook 接收器不可用（127.0.0.1:57321）` | gotray 托盘没起 | 启动托盘；脚本不写 Multica，退出码 2 |
| `getUserPassword 失败` / `缺少 code` | 网关 token 失效 | 重开托盘登录；或改用禅道「应用」凭据（需超管） |
| `抓取 xx 列表失败（响应过短）` | 会话没建立（登录被拦） | 检查网关账号是否被改密；脚本已内置 3 次重试 |
| 单条 `[new][fail]` + 退出码 1 | Multica 侧瞬时网络错误 | 下一轮自动补；或手动 `POST trigger` |
| 任务重复 | 元数据与标题都缺失（极少） | 手工删重复项；标题兜底已覆盖绝大多数场景 |

日志：`D:\GoProjects\bowei-work-agent\scripts\zentao-sync\logs\sync_YYYYMMDD.log`（每次运行追加，含每条的 `[new]/[move]/[skip]` 明细）。

## 九、已知限制

1. **依赖本机托盘**：gotray 不跑就同步不了。这是禅道没有可用 API 凭据的现实约束。
2. **凭据不落盘**：每次运行现取现用，因此每轮会走一次 `getUserPassword`（4 次 HTTP）。安全上更稳，代价是托盘挂了就断。
3. **只覆盖产品 1048**：换产品改脚本 `-ProductId`，并另建 autopilot（不同产品映射键会冲突在同一元数据上，需按产品分工作区或加前缀）。
4. **描述不回流**：任务建好后，禅道侧的修改（如补充备注）不会更新 description，只更新 `zentao_status`；要看全量信息点「禅道链接」。
5. **完成态判定**：`已解决` 和 `关闭` 都算「已解决」；如果团队要求「已验证关闭才算完成」，改脚本 `$doneKeys` 只留 `关闭`。
6. **回写必填项的取值口径（2026-12-03 已裁决，不再是待确认项）**：`缺陷原因` 固定 `coding`（常量 `$ResolveDefectReason` 不改）；`注入人` 固定取缺陷当前指派人，为空回退创建者（脚本第 696 行 `$injectBy`）。两条都是单一路径、无动态映射。需知悉：这两个值会进入禅道的缺陷分析统计，若日后要按类型或按人区分，改的仍是这两处。
7. **回写只做到「已解决」，不触碰「关闭」（2026-12-03 裁决）**：脚本内无任何 `bug-close` 调用（实测 grep 计数 0），`resolution` 固定 `fixed`。验证与关闭仍由测试在禅道完成，不进自动化范围。
8. **回写失败不静默**：POST 返回 200 也可能是业务拒绝（页面 `alert('...不能为空')`），脚本会解析 alert 报 `[resolve][reject]`；提交后还会重拉一次 `all` 列表核验真实状态，未变则计 `failed` 并回退计数。
9. **负责人只在姓名能对上时设置**：禅道给的是姓名、Multica 成员 `name` 也是姓名，二者全等才命中；成员没加入工作区、或姓名写法不同（同名/别名）都会留空。当前工作区仅 1 名成员（刘岳），其余 6 个禅道指派人名无法映射。禅道改派不自动跟随，需 `-ForceAssignee` 显式覆盖。
10. **本机 .NET TLS 握手不稳**：对 `api.multica.ai` 的单次成功率实测可低到 2/8（curl 8/8），靠 6 次重试收敛；若日后频繁出现整轮 `exit=2`，应考虑把传输层换成 `curl`（`--ssl-no-revoke`）而不是继续加重试。
