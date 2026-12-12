// geospark-ai-lesson —— Host 半边入口（package root row）
//
// 本文件不注册模型工具或路由：课程控制器在 geo-lesson-planner 预设内按 scope 注册，
// 此处只让 dsh-client-modules 能按 Loader entry 名发现本包的 dsh.client 声明，
// 从而把 client.js（课程蓝图卡片）送入浏览器启动图。
export function apply() {}
