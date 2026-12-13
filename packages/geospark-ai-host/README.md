# geospark-ai-host

GeoSparkAI 地理教师工作台宿主诊断 Bundle（DeepSeek Harness profile 级挂载）。

## 职责

- 通过 `dsh.bundle.patch`（`./cordis.patch.yml`）在 profile 层挂载 `geospark-ai-host/plugins/health`。
- 提供 `GET /geo/health` 宿主诊断接口，返回 `{ status, package, version }`，在未激活任何业务会话时也可访问。
- 路由经 `ctx.effect` 注册回收，支持插件卸载与重挂载。
- 不依赖任何业务包，可单独与 DSH 内置 Bundle（`@deepseek-ai/dsh-base`、`@deepseek-ai/dsh-web-app`）一起加载。
