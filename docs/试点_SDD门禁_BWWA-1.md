# 试点报告：SDD 门禁首轮实跑（BWWA-1）

> 时间：2026-11-13 18:27–19:10（32 分钟有效跑动）
> 对象：云端 `bowei-work-admin`（`086033f2`），项目 `bowei-work-admin SDD 试点`（`61838b2c`），工作流 `SDD SpecKit`（`12823cec`，13 列）
> 结论：**门禁链路全部生效，但分析回路不收敛**。已按用户裁决冻结样本、收紧审核边界。

---

## 一、试点需求（真实，非演练）

`BWWA-1`：交付 `scripts/check_sdd_workflow.py`——输入 `workflow get --output json` 的文件，校验 G1 门禁挂人、
G2 门禁交接指向、G3 阶段序列、G4 分析与验收流向、G5 指令一致性，输出三态 + 退出码 0/1，支持 `--json`。
规模约定 1 人日以内。

---

## 二、跑动数据

| 指标 | 值 |
|---|---|
| 运行次数 | 10 次（方案架构师 5、方案审核官 4、开发/测试/队长 0） |
| 状态变更 | 15 次 |
| 人工门禁拦截 | 2 道（`sdd_gatespec`、`sdd_gate_plan`）全部生效，**0 次**出现 agent 自行推进 |
| 一致性校验 | **4 轮全部非 clean**，0 次进入 `sdd_build` |
| 产出文件 | `spec.md` 20,568 B；`plan.md` 25,173 B；`data-model.md` 6,650 B；`contracts` 3,740 B；`quickstart.md` 7,105 B；`tasks.md` 8,841 B（13 任务）；质量清单 4,888 B（27 条） |

### 状态轨迹

```
backlog → sdd_spec → sdd_gatespec〔人放行〕→ sdd_plan → sdd_gate_plan〔人放行〕
  → sdd_analyze（非 clean）→ sdd_plan → sdd_gate_plan〔人放行〕
  → sdd_analyze（非 clean）→ sdd_plan → sdd_gate_plan〔人放行〕
  → sdd_analyze（非 clean）→ sdd_plan → sdd_gate_plan〔人放行〕
  → sdd_analyze（非 clean）→ sdd_plan〔人工冻结〕
```

---

## 三、验证到的机制（PASS）

| 项 | 结果 |
|---|---|
| 规格阶段完成即停门禁，不自行进 plan | ✅ assignee 自动转人类成员 |
| 门禁 handler 是人，放行才走 | ✅ 4 次放行全部由人触发 |
| `sdd_analyze` 非 clean 必须回退，不硬闯 `sdd_build` | ✅ 4 次全部退回 |
| `back` 生效、`next` 生效 | ✅ 逐次核对 |
| 驳回/退回不产生死循环盲区（有评论留痕） | ✅ 每条裁决可追溯到评论 id |
| 智能体能识别并复用门禁裁决 | ✅ 第三轮起审核官在报告里列全 3–5 条 member 评论 id |

---

## 四、发现的真缺陷（7 个）

### 4.1 平台行为（2 个，已写进 `memory.md` §五）

1. **`handler=none` 的列 instructions 会被丢弃**：`workflow update --steps-file` 写入后回读为 0 字；需 `handoff set --instructions-file` 补写。本次由 agent 独立复现，与我们的实测一致。
2. **`--handler` 只认 `user_id`**：传成员记录 id 报 `no member, agent, or squad found`；且 `creator` 平台不可设（`Invalid request: hand off to an agent, a squad, a member or the project lead`），`project_lead` 可设。

### 4.2 工作流设计（1 个，**阻断性**）

3. **分析回路不收敛**：`sdd_analyze` 的 `back` 只有 `sdd_plan`，没有回 `sdd_spec` 的路；架构师又受门禁约束不得改 spec，
   于是 spec 缺陷只能在 plan 里贴补丁，下一轮审核官再读 spec 又发现下一处表述问题。4 轮实证 blocker 持续漂移：
   plan 层 3 个 → plan 文本 1 个 → **spec 表述 2 个**。

### 4.3 智能体指令（2 个，已修）

4. **门禁裁决取证范围不足**：审核官与架构师都只读「最新一条门禁评论」，导致 Q3（早已在上一道门禁裁决）被误判为
   「未裁决」，产生 1 个假 blocker + 1 轮无效返工。→ 已给两位各追加 523 字硬约束「门禁裁决的取证纪律」，第二轮审核官主动认错并改正。
5. **审核边界过宽**：见 4.2，已给审核官追加 812 字「审核边界」规则（只判三方矛盾/覆盖缺口/语义冲突；spec 表述类写非阻断清单）。

### 4.4 自部署残留（1 个，已修）

6. `sdd_verify` 指令里 fan-out 的四个协作智能体 ID 全是自部署旧值（`1fe032f5`/`9579c527`/`bf27da35`/`39be0727`），
   云端不存在——若真跑到验收阶段必然失败。已改为云端 `43b68e41`/`4cc6d887`/`f89394e2`/`a1e22a61`。

### 4.5 状态目录（1 个，已清）

7. 13 列重构后 `sdd_gate`、`sdd_converge` 成为孤儿状态，已 `issue-status archive`（归档，可恢复）。

---

## 五、被门禁真拦下的问题（analyze 的价值证明）

| 轮次 | 问题 | 性质 |
|---|---|---|
| 1 | AC-002「路径前后带空格」缺 `strip()` 硬约定，两种实现给相反结论 | 真缺陷（可测性缺口） |
| 1 | AC-019「与开发环境一致」无可比基准，不可判定 | 真缺陷 |
| 3 | AC-005 判定方法绑定「平台可写」，而 `creator` 平台设不出来 | 真缺陷（可执行性缺口） |
| 4 | AC-019 通过条件依赖未定义的「最小运行环境 / 开发环境」 | 真缺陷（表述层） |

前 3 条在实现前就被拦住；若不拦，全部会在验收阶段以「返工」形式暴露。

---

## 六、用户裁决记录

| 时点 | 裁决 |
|---|---|
| 规格门禁 | 放行；Q3 维持 WARN、不加白名单 |
| 方案门禁（1） | 放行；AC-019 按部分覆盖（不得写通过）；退出码 2 接受 |
| 方案门禁（2/3/4） | 授权代记放行 |
| 收敛失败后 | 采 **B 收紧审核边界**；BWWA-1 **冻结为缺陷样本**，机制修好后另开新 issue 重跑 |

---

## 七、遗留与下一步

| 编号 | 事项 | 状态 |
|---|---|---|
| 后续-1 | 机制修好后，**新开 issue** 重跑同一需求，验证能否进入 `sdd_build` | 🟡 进行中：`BWWA-3`（2026-11-13 19:12 起跑，同一需求原文） |
| 后续-2 | `sdd_build` 与 `sdd_verify`（三方 fan-out）本轮完全未触达 | ⬜ 待 `BWWA-3` 跑到 |
| 后续-3 | BWWA-1 的 `specs/` 在 agent workdir（`E:\Multica\workspaces\bowei-work-0e62c371631f\bwwa-1-8ad2ed39676e\workdir\bowei-work-admin`），未提交 git | 保持现状 |
| 后续-4 | 是否给 `sdd_analyze` 增加回 `sdd_spec` 的边 | ✅ 已处置 2026-11-13 19:10：实测越列可达（探针 `BWWA-2`），无需改 `back`；改为三列 instructions 消矛盾 + 授权 `issue status <id> sdd_spec` 回退。详见 `docs\规范_SpecKit官方工具链.md` §8.5 |

