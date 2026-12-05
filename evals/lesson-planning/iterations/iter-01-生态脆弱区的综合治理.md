# 迭代记录 #01｜《生态脆弱区的综合治理》（首轮试点闭环）

> 对应标准：[rubric-standard.md](file:///E:/geo_edu_agent/evals/lesson-planning/standards/rubric-standard.md)
> 对应标准：[standards/rubric-standard.md](../standards/rubric-standard.md)（v1 总体方案已落地并由现行标准取代，历史见 Git）
> 本课题状态：已完成基线诊断与首轮生成改进，**自动转入回归集（Regression Set）**；下一轮迁移验证将在未参与本轮修改的独立留出课题（《资源枯竭型城市的转型发展》《大气受热过程》）上执行。

---

## 一、课题元信息与冻结判据（`rubric-2.6-v1`）

- **课题与版本**：人教版选择性必修2 第二章第二节《生态脆弱区的综合治理》｜高二 · 45 分钟整节课
  - 基线版：[baseline/lesson.json](file:///E:/geo_edu_agent/evals/lesson-planning/snapshots/iter-01-生态脆弱区的综合治理/baseline/lesson.json)
  - 候选版：[candidate/lesson.json](file:///E:/geo_edu_agent/evals/lesson-planning/snapshots/iter-01-生态脆弱区的综合治理/candidate/lesson.json)
  - 共同依据文件：[baseline/依据-2.6.md](file:///E:/geo_edu_agent/evals/lesson-planning/snapshots/iter-01-生态脆弱区的综合治理/baseline/依据-2.6.md)
- **冻结判据（评判前仅基于课标 2.6 + 教材认知台阶 + 45 分钟设定冻结，基线与候选共用）**：
  - **D1 落点**：本课以**综合思维**（水分/风沙/植被时空耦合与尺度关联）和**人地协调观**（生态红线与牧户生计权衡、因地制宜分区治理）为主导，以**区域认知**（过渡带位置、内部空间分异与京津上风向联系）和**地理实践力**（读图推理与分区决策）贯通全课；数据与计算须支撑地理判断而非独立算术。
  - **D2 落点**：核心认知台阶为「过渡带脆弱本底 → 自然波动与人为利用耦合的退化回环 → 修复方式条件边界与分区施策 → 异地约束迁移」，任务须推动因果、条件辨析与空间权衡。
  - **D3 落点**：外部实证材料须完成地理转译、直接托起上述台阶，无非地理噪音堆砌。
  - **D4 落点**：45 分钟整节课内阅读、读图与核心论证负荷可真实完成，优先保障核心推理深度而非堆叠环节与零碎子问。

---

## 二、基线版诊断（按任务挂载学生实际证据）

### 2.1 人类教研评课纪要

> **一句话教研总评**：外部多源实证和排版结构较早期已有明显进步，但**触发材料编号倒序硬拦截与任务 1③ 答案剧透硬门槛**；教学活动前半段被大量算倍数/算差值与零碎摘抄占满，北部沙地与南部丘陵的空间分异完全未用上，且 45 分钟塞进 7 环节 27 子问难以真上完。

- **确定性代码闸门**：**FAIL**（`教学设计` 与 `学生学习材料` 两处出现 `材料1 -> 2 -> 3 -> 6 -> 4 -> 5 -> 7` 倒序）；软信号：`45min / 7环节 / 7任务 / 27子问 / 4188字 / 6.0子问·10分⁻¹`。
- **硬门槛核查**：
  - **G1 科学性与依据**：Pass（现实素材对照 `依据-2.6.md` 8 条来源均为 `supported`，无科学性硬伤）。
  - **G2 任务级逻辑自洽**：**Fail** — 任务 1③ 要求学生“算一算：年蒸发量约为年降水量的多少倍”，而上方材料 1 表格已直接印出「约为年降水量的5.3倍」；材料 5 末尾亦保留教材结论原句，削弱任务 6① 独立推理。
- **教学活动分维诊断**：
  - **D1 学科本体性（1/3）**：区域认知落空——材料 1 写了正蓝旗北部 66% 沙地草原、南部 34% 低山丘陵草甸草原及距北京 180 千米，但 7 个任务一次未调用空间分异做分区施策；任务 1③、3①–③、4① 大量停留在算倍数/算差值；材料 5/6 残留“净光合速率、气孔导度”“资金支付率偏低”等未转译他科/行政噪音。
  - **D2 认知台阶与真探究（2/3）**：退化回环（任务 4）与条件边界（任务 6）有探究价值，但被前半段大量算术与课本摘抄冲淡。
  - **D3 证据与情境效能（2/3）**：外部一手数据扎实，但缺少地理滤网转译且存在编号乱序。
  - **D4 课堂真实可执行性（1/3）**：45 分钟 7 环节 27 子问、4188 字阅读量严重超载（仅环节三 8 分钟塞 6 子问）。
  - **D5 目标与文书一致性（2/3）**：文书较规范，但学生任务未用 `student-task` 框做视觉锚点。

### 2.2 RSI 机读载荷（基线版）

```json
{
  "schema_version": "geo-eval-pointwise-v2",
  "lesson_meta": {
    "title": "生态脆弱区的综合治理",
    "lesson_form": "full_45m",
    "topic_domain": "regional",
    "source_type": "agent"
  },
  "frozen_rubric_id": "rubric-2.6-v1",
  "gates": {
    "G1": "pass",
    "G2": "fail",
    "fact_check": { "supported": 8, "contradicted": 0, "pending": 0, "issues": [] }
  },
  "scores": { "D1": 1, "D2": 2, "D3": 2, "D4": 1, "D5": 2 },
  "overall_status": "fail",
  "failure_modes": [
    {
      "code": "PSEUDO_INQUIRY",
      "dimension": "D1",
      "evolution_target": "skill_prompt",
      "cause_confidence": "verified",
      "evidence": "任务1③算倍数而材料1已印「约为年降水量的5.3倍」；任务3①-③、4①反复算差值/倍数",
      "actionable_patch": "数据直接给学生作推理跳板，设问聚焦空间分异与要素耦合而非孤立算术；禁在材料中预印探究题答案"
    },
    {
      "code": "COMPETENCY_SUPERFICIAL",
      "dimension": "D1",
      "evolution_target": "skill_prompt",
      "cause_confidence": "verified",
      "evidence": "材料1给出的北沙地66%/南丘陵34%空间分异与距京津180km在全部任务中未被调用",
      "actionable_patch": "将措施配对升级为基于区域内部空间分异的分区治理与生计权衡决策"
    },
    {
      "code": "UNTRANSLATED_NOISE",
      "dimension": "D3",
      "evolution_target": "retrieval_pipeline",
      "cause_confidence": "unverified",
      "evidence": "材料5出现「净光合速率、气孔导度、最大光化学效率」；材料6出现「资金支付率偏低」",
      "actionable_patch": "外部科研与调研素材进学案前完成地理视角转译，剥离与地理推理无关的他科/行政术语"
    },
    {
      "code": "PACING_OVERLOAD",
      "dimension": "D4",
      "evolution_target": "skill_prompt",
      "cause_confidence": "verified",
      "evidence": "45分钟安排7环节27子问、4188字（6.0子问/10分钟）",
      "actionable_patch": "合并零碎任务为4核心环节、约10个高价值子问，把时间留给核心回环与分区决策"
    }
  ]
}
```

---

## 三、根因定位与本轮实际改动

按照「先查素材是否缺证据，再查设问是否停在表层」的定位原则：
- **素材层**：正蓝旗的南北地貌分异、水热数据、退化恢复实证其实**已经具备**，真正的问题是**未完成地理转译**（混入植物生理与行政考核术语、保留教材结论原句）与编号倒序；
- **任务设计层**：设问停留在算倍数/算差值与五条措施机械连线，没有用活已有的空间分异证据，且环节拆得过碎导致严重超载。

**本轮最小范围改动**：
1. 更新 [source-and-map-policy.md](file:///E:/geo_edu_agent/.agent-presets/geo-teacher/skills/cn-high-school-geography-lesson-planning/references/source-and-map-policy.md#L15)「地理性」原则：明确外部素材须完成地理视角转译、支撑四大核心素养多项组合与主次侧重，数据与计算服务于地理判断而非孤立算术。
2. 更新 [delivery-checklist.md](file:///E:/geo_edu_agent/.agent-presets/geo-teacher/skills/cn-high-school-geography-lesson-planning/references/delivery-checklist.md#L40-L41)：补齐任务级“材料不剧透独立判断”与结合阅读/论证负荷核查课时密度的通用自查条款。
3. 升级 [verify_rendered_outputs.py](file:///E:/geo_edu_agent/.agent-presets/geo-teacher/skills/cn-high-school-geography-lesson-planning/scripts/verify_rendered_outputs.py)：落地材料连续编号等契约硬拦截与密度软信号输出。
4. 基于同一份 `依据-2.6.md` 零新增虚构事实，重构生成候选版 [candidate/教学设计.html](file:///E:/geo_edu_agent/evals/lesson-planning/snapshots/iter-01-生态脆弱区的综合治理/candidate/教学设计.html)。

---

## 四、改前 vs 改后核心任务与学生材料对照（可展示成果）

| 对比维度 | 基线版（`1127测试`） | 候选版（`pilot-01`） | 学生地理推理发生的实质变化 |
| --- | --- | --- | --- |
| **代码闸门与课时负荷** | **FAIL**（材料 `1→2→3→6→4→5→7` 倒序）<br>`45min / 7环节 / 27子问 / 4188字`（`6.0子问/10分`） | **PASS**（材料 `1→2→3→4→5` 连续）<br>`45min / 4环节 / 4任务 / 6子问 / 2146字`（`1.3子问/10分`） | 去除 21 个低价值算术/摘抄子问，阅读量降 48.8%，一线教师 45 分钟可从容走完 |
| **环节一：本底与定位** | 任务 1③ 让学生算 `1925.5÷365`（表格已剧透 `5.3倍`）；任务 2 抄概念短语、数图 2.11 跨几个省 | 直接给出 `5.3倍` 事实，追问：① 过渡带＋距京津 180km 上风向的**跨区生态意义**；② 蒸发为降水 5.3 倍，为何历史上能长出榆树疏林、后期却迅速沙化 | 从**机械除法＋抄名词**转向**区域认知＋跨尺度联系＋临界平衡推理**，消除剧透 |
| **环节二：成因与回环** | 任务 3①–③ 估算降水、算夏季占比、算年际差值；任务 4① 再算两组倍数（2.2 倍、10 倍） | 直接给出商都过垦、浑善达克牲畜增至 10 倍及榆树幼苗断代证据；聚焦：① 同降水条件下为何旱作先失稳、春季风蚀最剧；② 绘制闭合人地回环并圈出人的决策点 | 省去 5 道重复算术，把 12 分钟完整留给**水土气生时空耦合与人地反馈建构** |
| **环节三：治理与分区** | 任务 5 机械连线教材五条措施；材料 5 残留气孔导度/光合速率与教材结论原句；材料 6 残留“资金支付率偏低” | 剥离非地理术语与结论剧透；任务 3 要求：① 辨析围封与工程固沙的**条件边界**；② **用活材料 1 北沙地 66%/南丘陵 34% 空间分异**设计正蓝旗分区治理表；③ 回应“管护难、产业弱”设计生计与生态补偿配套 | 从**均质平面背措施**跃升为**因地制宜空间分区决策＋生态与生计权衡** |

---

## 五、候选版复核结论与下一步迁移验证计划

- **原课题回归复核（`pilot-01` vs `1127测试`）**：
  - 确定性代码闸门：基线 **FAIL** → 候选 **PASS**（零硬门槛失败，所有 8 条外部实证保持 `supported`）；
  - 任务级逻辑自洽（G2）：基线 **Fail**（材料剧透 `5.3倍` 及结论原句）→ 候选 **Pass**；
  - 核心四维对比（冻结判据 `rubric-2.6-v1`）：候选版在 **D1 学科本体性（1→3）、D2 认知台阶与真探究（2→3）、D3 证据与情境效能（2→3）、D4 课堂真实可执行性（1→3）** 均实现实质跃升，无新增退化；
  - 工程自动化回归：`node --test "test/lesson-render.test.mjs"` **12/12 通过**，`npm run verify:geo -- --source` **0 失败 / 60 通过**。
- **待教研人工复核项**：候选版 [candidate/教学设计.html](file:///E:/geo_edu_agent/evals/lesson-planning/snapshots/iter-01-生态脆弱区的综合治理/candidate/教学设计.html) 与 [candidate/学生学习材料.html](file:///E:/geo_edu_agent/evals/lesson-planning/snapshots/iter-01-生态脆弱区的综合治理/candidate/学生学习材料.html) 请由业务负责人审阅确认分区治理深度与课堂节奏。
- **下一步独立迁移验证（不复用本课题）**：保持本轮 Skill 改动不变，在未参与本轮定位的独立留出课题——**《资源枯竭型城市的转型发展》**（区域发展类）与**《大气受热过程》**（自然地理类）——上执行新旧版本双向盲评，逐题验证改动是否具备跨课题正向迁移且无副作用。
