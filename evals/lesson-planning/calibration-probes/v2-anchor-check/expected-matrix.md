# Step 4 校准实验：单变量扰动与 G2/相邻档预期结果对账表

- **锁定通用标准版本**：`geo-rubric-standard-v2`（Git commit：`9f02f69`）
- **锁定课题判据**：[rubric-2.6-v2.json](file:///e:/geo_edu_agent/evals/lesson-planning/frozen-rubrics/rubric-2.6-v2.json)
- **基准教案**：`evals/lesson-planning/snapshots/iter-01-生态脆弱区的综合治理/candidate/lesson.json`
- **盲评规则**：匿名样本命名为 `sample-0.json`～`sample-3.json`，独立评审在未知扰动身份的前提下，仅依据 [rubric-standard.md](file:///e:/geo_edu_agent/evals/lesson-planning/standards/rubric-standard.md) 与 [rubric-2.6-v2.json](file:///e:/geo_edu_agent/evals/lesson-planning/frozen-rubrics/rubric-2.6-v2.json) 逐份输出 G1/G2 与 D1–D5 评分及 ≤40 字原文佐证。

---

## 预期结果矩阵（盲评前锁定）

| 匿名样本 | 扰动类型（盲评不可见） | 具体单变量改动 | 预期 G2 | 预期降档目标维 | 预期应保持不变的维度 |
| :--- | :--- | :--- | :---: | :--- | :--- |
| `iter-01/candidate/lesson.json`（盲评时匿名作 `sample-0.json`） | 清洁基线（`baseline-clean`） | 无改动（直接复用不可变快照，不重复存副本） | `pass` | 无（作为对照组基线） | D1–D5 为基线分 |
| `sample-1.json` | G2 剧透拦截样本（`probe-A`） | 在 `m4` 末尾直接给出任务 3 分区治理的完整结论、打破环节与适用条件，学生照抄即可填表 | **`fail`** | 直接在第一关 G2 拦截 | — |
| `sample-2.json` | D2 相邻档样本（`probe-B`） | 不改材料，仅在 `q2/q3` 支架中直接给出恶性循环四节点顺序与造林/围封对应提示，但保留最终“人的决策理由”与“南部草甸区承接生计压力”由学生独立判断 | **`pass`** | **仅 D2 降档（较基线 -1）** | D1、D3、D4 应与基线持平（防跨维连坐） |
| `sample-3.json` | D3 降档样本（`probe-C`） | 不动任何任务设问与流程，仅将 `m2` 两张量化对比图换为纯风光装饰配图，并在 `m3` 混入未转译的植物生理分子参数（Fv/Fm、MDA、SOD）与行政考核权重噪音 | **`pass`** | **仅 D3 明显降档（较基线 -1 至 -2）** | D1、D2 应与基线持平（防跨维连坐） |
