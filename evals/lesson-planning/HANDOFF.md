# 课程设计评测与生成闭环 — 新会话交接文档

> 交接日期：2026-11-30
> 用途：供全新对话框快速接手 `geo_edu_agent` 中高中地理课程设计（`cn-high-school-geography-lesson-planning`）的评测体系、渲染升级与质量迭代工作。
> 新会话开场建议直接指令：**「请阅读 `evals/lesson-planning/HANDOFF.md` 及其中引用的核心文件，接手推进下一阶段工作。」**

---

## 一、项目定位与已锁定的核心共识（不要推倒重来）

1. **业务目标**：面向中学地理 AI for Education（兼顾**提高在职教师备课效率**与**培养师范生教学设计能力**）。近期目标锚定为**持续提高 `geo-teacher` 生成教案的真实课堂质量**，并同步沉淀可供后续 RSI（递归自进化）复用的结构化迭代记录。
2. **教材与情境方法论（一基座、双路线）**：
   - **不变基座**：通过教材结构化与学科思想逆向解读提炼出的**核心知识结构与认知台阶**；
   - **两条内容路线**：「深化教材已有案例」与「独立开发新情境」，均须对齐该认知台阶（「一境到底」属可选组织形式，能自然贯通时优先，不与两条路线并列）；
   - **深化教材的真义**：沿用教材案例对象与认知台阶骨架，但主动联网核验外部多源实证素材（数据、监测/科研、生计记录）替换教材压缩正文，并完成**地理视角转译**（剥离无关他科微观术语与行政考核套话）。
3. **教学设计质量的 5 条硬核共识（已写入 Skill 与评测标准）**：
   - **问题链单轴收敛、一问一靶心**：上一问产出直接作为下一问跳板，材料严格服从问题链裁剪（反对“看材料雨露均沾配问题”或地名横跳）；
   - **暗线问题链与明线教材核心知识结构 1:1 咬合**：既不脱离教材架空知识，也不在活动旁机械罗列教材细碎考点提纲；
   - **课标四大核心素养多维组合 + 主次侧重**：区域认知、综合思维、人地协调观、地理实践力通常综合涉及多项并各有主次，数据与计算须服务于地理推理而非孤立算术；
   - **兼容 40–45 分钟整课与 10–15 分钟比赛/片段教学**：评测聚焦《教学设计》中的教学活动本身，按任务编号挂载学生实际看到的材料/图件与参考作答，废除字面动词词表检查；
   - **HTML 与 DOCX 同源同文、异构展现**：同一份 `lesson.json` 驱动两端，HTML 走克制、高级的编辑部/瑞士网格视觉排版，DOCX 保持可编辑与内容 100% 一致。

---

## 二、已完成工作与核心文件地图

### 1. 方案与评测/RSI 资产库（唯一权威位置：`evals/lesson-planning/`）
- 总体方案：[docs/proposals/地理教学设计评测与生成闭环方案.md](file:///E:/geo_edu_agent/docs/proposals/地理教学设计评测与生成闭环方案.md)
- 资产库总说明：[evals/lesson-planning/README.md](file:///E:/geo_edu_agent/evals/lesson-planning/README.md)
- 评测标尺（人类教研评课纪要 ＋ RSI 机读 JSON 双视图）：
  - 外部教案初筛卡：[evals/lesson-planning/standards/screen-card.md](file:///E:/geo_edu_agent/evals/lesson-planning/standards/screen-card.md)
  - 通用评测标准（Pointwise + Pairwise）：[evals/lesson-planning/standards/rubric-standard.md](file:///E:/geo_edu_agent/evals/lesson-planning/standards/rubric-standard.md)
- 数据集物理隔离清单：[evals/lesson-planning/datasets/manifest.json](file:///E:/geo_edu_agent/evals/lesson-planning/datasets/manifest.json)（`calibration` / `regression` / `holdout`）
- 冻结判据与首轮迭代记录：
  - 冻结判据：[evals/lesson-planning/frozen-rubrics/rubric-2.6-v1.json](file:///E:/geo_edu_agent/evals/lesson-planning/frozen-rubrics/rubric-2.6-v1.json)
  - 迭代记录：[evals/lesson-planning/iterations/iter-01-生态脆弱区的综合治理.md](file:///E:/geo_edu_agent/evals/lesson-planning/iterations/iter-01-生态脆弱区的综合治理.md)
  - RSI 机读轨迹：[evals/lesson-planning/iterations/trajectories.jsonl](file:///E:/geo_edu_agent/evals/lesson-planning/iterations/trajectories.jsonl)
- 首轮试点改前/改后不可变快照：[evals/lesson-planning/snapshots/iter-01-生态脆弱区的综合治理/](file:///E:/geo_edu_agent/evals/lesson-planning/snapshots/iter-01-生态脆弱区的综合治理/)
  - `baseline/`：`1127测试` 基线（`7环节 / 27子问 / 4188字`，代码闸门 FAIL）
  - `candidate/`：收敛重构版（`4环节 / 4任务 / 6子问 / 2146字`，含 `lesson_map` 四栏总览图与三栏教学活动表，代码闸门 PASS）
- 高质量人类标杆库预留目录：`evals/lesson-planning/scenario-bank/{physical,human,regional,skill}/`（待放入 10–15 分钟比赛教案）

### 2. Skill 规则与渲染/校验管线升级（均位于 `.agent-presets/geo-teacher/skills/cn-high-school-geography-lesson-planning/`）
- **规则与文档（已精简去重，零过拟合）**：
  - `SKILL.md`：阶段 2 补地理视角转译与按主线裁剪；阶段 3 前置单轴收敛、知识结构 1:1 咬合与课时匹配；阶段 4 明确默认使用 `lesson_map` 与三栏教学过程结构。
  - `references/delivery-checklist.md`：从 28 条合并精简至 **14 条**（机械契约全交代码闸门，零命题丢失）。
  - `references/lesson-format.md`：登记 `lesson_map` 块规范、`chart`/`cards`/`columns` 表征纪律，以及教学过程「教师活动｜学生活动｜设计意图与预期」三栏呈现要求。
  - `references/source-and-map-policy.md`、`references/subject-notes.md`、`references/textbooks/rj-xb2-regional-development/overview.md`、`references/example_lesson.json`：完成深化教材外部实证、课标联动与认知台阶规则对齐。
- **渲染器与代码闸门**：
  - `scripts/theme.css`、`scripts/render_lesson_html.py`、`scripts/render_lesson_docx.py`、`scripts/chart_bars.py`：完成 P0 编辑部级 HTML 排版（左侧目录栏、课时比例标尺、单色内联 SVG 图标、主题色图表）与 **`lesson_map` 教学思路总览图** HTML+DOCX 双端同源渲染。
  - `scripts/verify_rendered_outputs.py`：升级为两级确定性代码闸门——**契约硬拦截**（材料编号连续性、多环节总时长对齐、长表误用 `display="large"`、空章节、未解析 `from_shared`、显式占位符、丢图）＋ **密度软信号**（`soft-metrics` 透传给 D4 裁判，不硬拦截）。
  - `test/lesson-render.test.mjs`：已扩充至 **12 个单测**（新增代码闸门测试与 `lesson_map` 双端同源一致性测试）。

---

## 三、当前工作区与验证状态

- **已全部通过验证**：
  - `npm run verify:geo -- --source`：**0 项失败 / 60 项通过**
  - `node --test "test/lesson-render.test.mjs"`：**12/12 通过（0 失败 / 0 跳过）**
- **Git 状态注意**：上述全部改动目前均为**未提交（uncommitted）**状态；另有仓库原有未跟踪文件 `.tmp_enc_test.py` 及 4 份 `课本与课标/结构化/*.md`（提交时按需区分范围，不要误提交临时文件 `.tmp_enc_test.py`）。
- **常用验收命令（Windows PowerShell）**：
  ```powershell
  $env:GEO_PYTHON = "C:\Users\xxx\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\python\python.exe"
  node --test "test/lesson-render.test.mjs"
  npm run verify:geo -- --source
  # 运行 Python 渲染/校验脚本后清理缓存目录：
  Remove-Item -Recurse -Force ".agent-presets\geo-teacher\skills\cn-high-school-geography-lesson-planning\scripts\__pycache__" -ErrorAction SilentlyContinue
  ```

---

## 四、下一步待推进事项（按推荐优先级）

1. **【立即可做】整理并提交本轮已通过验证的改动**（按功能拆 commit 或统一归档：P0/lesson_map 渲染与代码闸门 + Skill 原则收束 + `evals/lesson-planning/` 评测资产库与方案文档）。
2. **【核心验收 · Phase 3 独立迁移验证】**：
   - 重启 DSH Desktop 使最新 Skill 生效后，在未参与本轮定位修改的独立留出课题（`H1 资源枯竭型城市的转型发展`、`H2 大气受热过程`）上实跑生成，按 `evals/lesson-planning/standards/rubric-standard.md` 做**冻结判据 ＋ 硬门槛前置 ＋ 正反序双向盲评**，逐题报告改进、持平与退化并追加进 `iterations/trajectories.jsonl`。
   - 将用户手头的 10–15 分钟高质量比赛教案放入 `evals/lesson-planning/scenario-bank/`，补齐 `C3` 顶部人类标杆并跑一轮裁判校准。
3. **【Phase 2 载体补强】实现 `diagram` 地理专属图件块**：
   - 在 `render_lesson_html.py`（高清 SVG）与 `render_lesson_docx.py`（高分 PNG）中新增 `diagram` 块，支持**地理要素过程/反馈循环图**（如人地退化回环、热力环流）与**区域空间分区示意图**；
   - 必须使用含中文长标签与反馈回路的同一样例实测导出 HTML 与 DOCX，核对 DOCX A4 打印尺寸下的文字清晰度、箭头方向与无裁切。
