# 地理教学设计评测与 RSI 资产库（`evals/lesson-planning`）

本目录专门存放课程设计（`cn-high-school-geography-lesson-planning`）的**评测标准、高质量人类标杆教案、数据集索引、冻结课题判据、改前/改后样本快照与 RSI 机读迭代轨迹**，使 `outputs/` 保持为可随时覆盖的临时工作区，而历史评测与进化数据永久可追溯、可复算。

---

## 目录结构

```text
evals/lesson-planning/
├── README.md                  # 本说明文档
├── standards/                 # 评测标尺（人类可读 + RSI 机读双视图规范）
│   ├── screen-card.md         # 外部教案初筛卡（兼容 45 分钟整课与 10–15 分钟比赛片段）
│   └── rubric-standard.md     # 高中地理教学设计通用评测标准（Pointwise + Pairwise）
├── scenario-bank/             # 高质量人类标杆库（直接放入 10–15 分钟比赛教案或优质公开课）
│   ├── physical/              # 自然地理
│   ├── human/                 # 人文地理
│   ├── regional/              # 区域发展
│   └── skill/                 # 地理工具与技能
├── datasets/                  # 物理隔离的数据集清单
│   └── manifest.json          # calibration（校准集）/ regression（回归集）/ holdout（留出集）
├── frozen-rubrics/            # 按课题预先冻结的判据（正反序盲测共用）
│   └── rubric-2.6-v1.json
├── iterations/                # 迭代记录与 RSI 机读轨迹
│   ├── iter-01-生态脆弱区的综合治理.md
│   └── trajectories.jsonl     # 每行一条结构化评测/迭代 JSON，供后续 RSI Agent 批量聚合
└── snapshots/                 # 不可变的历史对照快照（改前基线 vs 改后候选）
    └── iter-01-生态脆弱区的综合治理/
        ├── baseline/
        └── candidate/
```

---

## 使用与维护规则

1. **放高质量比赛教案**：直接把收集到的 10–15 分钟比赛教案或优质公开课放进 `scenario-bank/<对应分类>/`，在 `datasets/manifest.json` 中登记为标杆样本（`calibration` 或 `holdout`）。
2. **严格执行样本流转防污染**：
   - `calibration`：专用于调优裁判与校验人机一致性；
   - `regression`：凡已用于定位问题、指导修改的课题自动转入此组，用于防回退；
   - `holdout`：严禁参与本轮修改或调参，仅用于验证跨课题迁移；用完后若用于下一轮定位，须转入 `regression` 并另选新留出课题。
3. **每轮迭代必留双份记录**：
   - 人类复核看 `iterations/iter-XX-<课题>.md` 与 `snapshots/iter-XX-<课题>/`；
   - 后续 RSI Agent 批量聚合失败根因（`failure_modes`）、归属层（`evolution_target`）与偏好对直接读取 `iterations/trajectories.jsonl`。
