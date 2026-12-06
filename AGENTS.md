# GeoSparkAI Agent Guide

基于 DeepSeek Harness（DSH Desktop `0.2.2-rc.5`）的高中地理教师辅助 Agent 仓库。

## 必跑验证命令

```bash
npm run verify:geo -- --source     # 插件语法/导入/apply、inject、cordis.patch.yml、isolate、路由、技能、文档完整性、讲题流水线
node --test "test/*.test.mjs"      # 行为与契约单元测试
npm run verify:geo -- --runtime    # 完整重启 DSH Desktop 后执行（需设置 DSH_WEB_URL）
```

## 工程不变量

- 本地插件经 `.agent-presets/geo-teacher/package.json` `exports` 导出 `./plugins/<name>`，并在 `cordis.patch.yml` 引用 `geospark-ai-preset/plugins/<name>`（禁相对路径）。
- `ctx.provide('X')` 必须列入 `cordis.patch.yml` 的 `isolate` 白名单；调用 `ctx.tools.register` 必须声明 `inject: ['tools']`；可选服务用 `ctx.get()` 判空；工具返回值严禁含 `undefined` 键（无损 JSON）。
- `geo_solve` 只能在 `geo-solver-internal` 隔离子会话运行，prompt 仅含题面与题面图，严禁在作答前暴露答案/解析。
- 术语唯一权威：`docs/术语表.md`；验收进度：`docs/engineering/验收待办.md`；架构决策：`docs/engineering/决策记录.md`；桌面会话轨迹排障：`docs/engineering/会话轨迹审查指南.md`。
- 改插件或 `cordis.patch.yml` 后必须完整重启 DSH Desktop 才可声称运行时生效。
- 代码审查默认只报告不改代码，findings-first 输出，按 `P0`（安全/答案泄漏）> `P1`（契约/隔离/无损 JSON/运行时崩溃）> `P2`（文档/过程残留）> `P3`（非阻断建议）分级。
- 教材结构化与学科思想逆向任务按需使用 `.agents/skills/geo-textbook-reverse/SKILL.md`。
