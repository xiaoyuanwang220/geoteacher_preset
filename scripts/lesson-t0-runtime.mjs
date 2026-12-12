#!/usr/bin/env node
/**
 * scripts/lesson-t0-runtime.mjs —— 课程方案 T0 真实交互入口运行时验收
 *
 * 前提：一个已完整启动、装配了 geospark-ai-lesson 的 DSH Web 实例（建议独立 DSH_HOME，
 * 由 scripts/lesson-t0-profile.mjs 创建）。把启动时打印的带 token 根 URL 传入：
 *
 *   node scripts/lesson-t0-runtime.mjs --url "http://127.0.0.1:3187/?token=..." [--with-default-probe]
 *
 * 校验内容（全部走真实 Transport/RPC 与真实模型，不做 mock 推断）：
 *   1. 控制器健康：geo-lesson-planner 与 geo-lesson-drafter-internal 均可解析。
 *   2. UI 直接调用控制器：/geo/lesson/start 构思落盘 → 卡片数据 → 过期 revision 409 →
 *      教师确认（approval=teacher_ui）→ requestId 幂等重放。
 *   3. 模型入口：新开 geo-lesson-planner 会话，教师原话提交后 geo_lesson_draft 被调用，
 *      工具结果含蓝图；turn/end 紧接工具结果（concludeTurn 硬停），工具后不再有整课正文。
 *   4. 构思隔离：parent 的 subagent/catalog 给出 childId；子会话 request/header 无 tools 字段，
 *      助手消息无 tool-call（零工具）。
 *   5. 可选默认聊天探针：standard 预设下同一请求的工具面与自由执行，证明默认聊天无法被
 *      “只显示蓝图”截停（结论写入 evidence）。
 *
 * 证据写入 outputs/lesson-t0/runtime-evidence-<timestamp>.json（outputs/ 不随仓库发布）。
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = join(HERE, '..');

const args = process.argv.slice(2);
function argOf(name) {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : '';
}
const rawUrl = argOf('--url');
const withDefaultProbe = args.includes('--with-default-probe');
if (!rawUrl) {
  console.error('用法: node scripts/lesson-t0-runtime.mjs --url "http://127.0.0.1:<port>/?token=<token>" [--with-default-probe]');
  process.exit(2);
}

const TEACHER_TEXT = '帮我设计《生态脆弱区的综合治理》这节课，高二，45分钟，保存为 Word。案例方向：以河西走廊荒漠化治理为主案例，对比两期植被图。';
const BRIEF = {
  topic: '生态脆弱区的综合治理',
  caseDirection: '以河西走廊荒漠化治理为主案例，对比两期植被图',
  grade: '高二',
  duration: '45分钟',
  outputFormat: 'docx',
  scope: '本课时主干'
};
const LESSON_HEADING = /##\s*(教学过程|学案|逐字稿)/;

const evidence = {
  generatedAt: new Date().toISOString(),
  target: rawUrl.replace(/token=[^&]+/, 'token=***'),
  checks: {},
  sessions: {},
  notes: []
};

function record(name, ok, detail, data) {
  evidence.checks[name] = { ok: !!ok, detail: String(detail || ''), data };
  console.log((ok ? '\u2705' : '\u274c') + ' ' + name + ' — ' + detail);
}

async function main() {
  const base = new URL(rawUrl).origin;
  const tokenRes = await fetch(rawUrl, { redirect: 'manual' });
  const cookies = tokenRes.headers.getSetCookie ? tokenRes.headers.getSetCookie() : [tokenRes.headers.get('set-cookie')];
  const cookie = String(cookies[0] || '').split(';')[0];
  if (!cookie) throw new Error('Token 交换未拿到会话 Cookie（URL 是否过期？）');

  async function rpc(namespace, method, payloadArgs) {
    const res = await fetch(base + '/api/' + namespace + '/' + method, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ type: 'client-request', rpcId: 't0-' + Date.now() + '-' + Math.random().toString(36).slice(2), method: namespace + '/' + method, payload: { args: payloadArgs } })
    });
    const body = await res.json();
    if (!body || body.type !== 'server-response') throw new Error(namespace + '/' + method + ' 响应非法: ' + JSON.stringify(body).slice(0, 300));
    if (!body.result.ok) {
      const error = body.result.error || {};
      throw new Error(namespace + '/' + method + ' 失败: ' + (error.code || 'unknown') + ' ' + (error.message || ''));
    }
    return body.result.value;
  }
  async function http(path, options = {}) {
    const res = await fetch(base + path, { headers: { Cookie: cookie, ...(options.headers || {}) }, ...options });
    return { status: res.status, body: await res.json() };
  }

  // ── 1. 控制器健康 ────────────────────────────────────────────
  const health = await http('/geo/lesson/health');
  record('controller-health', health.status === 200 && health.body.ok === true
    && health.body.data?.plannerPreset === 'geo-lesson-planner'
    && health.body.data?.drafterPreset === 'geo-lesson-drafter-internal'
    && health.body.data?.drafterAvailable === true,
  'planner=' + health.body.data?.plannerPreset + '；drafter=' + health.body.data?.drafterPreset + '；available=' + health.body.data?.drafterAvailable,
  health.body.data);

  // ── 2. UI 直接调用控制器 ────────────────────────────────────
  const uiSession = await rpc('session', 'create', { request: { cwd: PROJECT_ROOT, agentPreset: 'geo-lesson-planner' } });
  evidence.sessions.ui = uiSession.sessionId;
  const started = await http('/geo/lesson/start', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ sessionId: uiSession.sessionId, brief: BRIEF })
  });
  const task = started.body?.data;
  record('controller-direct-start', started.status === 200 && started.body.ok === true && task?.phase === 'awaiting_confirmation'
    && task?.blueprintVersion === 1 && task?.blueprint?.rows?.length >= 3,
  'HTTP ' + started.status + '；phase=' + task?.phase + '；rows=' + (task?.blueprint?.rows || []).length,
  { taskId: task?.taskId, phase: task?.phase, revision: task?.revision, blueprintVersion: task?.blueprintVersion });

  const stale = await http('/geo/lesson/action', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ taskId: task.taskId, sessionId: uiSession.sessionId, requestId: 'ui-stale-' + Date.now(), action: 'confirm', expectedRevision: task.revision - 1, blueprintVersion: task.blueprintVersion })
  });
  record('controller-direct-stale', stale.status === 409 && stale.body?.code === 'STALE_REVISION', 'HTTP ' + stale.status + '；code=' + stale.body?.code, stale.body?.data);

  const requestId = 'ui-confirm-' + Date.now();
  const confirm = await http('/geo/lesson/action', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ taskId: task.taskId, sessionId: uiSession.sessionId, requestId, action: 'confirm', expectedRevision: task.revision, blueprintVersion: task.blueprintVersion })
  });
  const replay = await http('/geo/lesson/action', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ taskId: task.taskId, sessionId: uiSession.sessionId, requestId, action: 'confirm', expectedRevision: task.revision, blueprintVersion: task.blueprintVersion })
  });
  record('controller-direct-confirm', confirm.status === 200 && confirm.body?.data?.phase === 'researching'
    && confirm.body?.data?.approval?.source === 'teacher_ui' && replay.body?.replayed === true,
  'phase=' + confirm.body?.data?.phase + '；approval=' + confirm.body?.data?.approval?.source + '；replay=' + replay.body?.replayed,
  { revision: confirm.body?.data?.revision, approval: confirm.body?.data?.approval });

  // ── 2b. 案例方向可选：教师没思路 / 深化课本情境时不强制选案例 ──
  const noCaseSession = await rpc('session', 'create', { request: { cwd: PROJECT_ROOT, agentPreset: 'geo-lesson-planner' } });
  evidence.sessions.noCase = noCaseSession.sessionId;
  const noCaseStart = await http('/geo/lesson/start', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      sessionId: noCaseSession.sessionId,
      brief: { topic: '生态脆弱区的综合治理', grade: '高二', duration: '45分钟', outputFormat: 'docx', scope: '本课时主干' }
    })
  });
  const noCaseTask = noCaseStart.body?.data;
  record('optional-case-direction', noCaseStart.status === 200 && noCaseTask?.blueprint?.rows?.length >= 3
    && /教材本节主线/.test(noCaseTask?.blueprint?.mainCase || '')
    && (noCaseTask?.blueprint?.openQuestions || []).some((q) => /教材|主案例/.test(q)),
  '未提供案例方向仍生成蓝图；mainCase=' + (noCaseTask?.blueprint?.mainCase || '?'),
  { taskId: noCaseTask?.taskId, mainCase: noCaseTask?.blueprint?.mainCase });

  // ── 3. 模型入口 + 硬停 ─────────────────────────────────────
  const modelSession = await rpc('session', 'create', { request: { cwd: PROJECT_ROOT, agentPreset: 'geo-lesson-planner' } });
  evidence.sessions.model = modelSession.sessionId;
  await rpc('session', 'prompt', { request: {
    requestId: 't0-prompt-' + Date.now(),
    sessionId: modelSession.sessionId,
    mode: 'queue',
    content: [{ type: 'text', text: TEACHER_TEXT }]
  } });
  const waited = await rpc('session', 'wait', { request: { sessionId: modelSession.sessionId, timeoutMs: 300000, maxMessages: 100 } });
  const events = (await rpc('session', 'events', { request: { address: { kind: 'session', sessionId: modelSession.sessionId }, maxMessages: 200 } })).records.map((entry) => entry.event);
  const toolCall = events.find((event) => event.type === 'tool/call' && event.data?.name === 'geo_lesson_draft');
  const toolResult = events.find((event) => event.type === 'tool/result'
    && (event.data?.toolCallId === toolCall?.data?.callId || event.data?.message?.toolCallId === toolCall?.data?.callId));
  const turnEnd = events.find((event) => event.type === 'turn/end');
  const toolSeq = toolResult?.seq ?? Infinity;
  const assistantAfterTool = events.filter((event) => event.type === 'assistant/message' && event.seq > toolSeq);
  const lessonTextAfterTool = assistantAfterTool.some((event) => LESSON_HEADING.test((event.data?.message?.content || []).filter((block) => block.type === 'text').map((block) => block.text).join('\n')));
  const blueprintText = (toolResult?.data?.message?.content || []).filter((block) => block.type === 'text').map((block) => block.text).join('\n');
  record('model-hard-stop', !!toolCall && !!toolResult && !!turnEnd && turnEnd.seq > toolSeq && !lessonTextAfterTool,
  'tool/call seq=' + toolCall?.seq + '；tool/result seq=' + toolResult?.seq + '；turn/end seq=' + turnEnd?.seq
    + '（reason=' + (turnEnd?.data?.reason?.kind || '?') + '）；工具后整课正文=' + lessonTextAfterTool,
  { assistantAfterTool: assistantAfterTool.length });
  record('model-blueprint-card', blueprintText.includes('课程蓝图') && blueprintText.includes('设计意图') && blueprintText.includes('仍须查证') && blueprintText.length > 800,
  '工具结果蓝图文本 ' + blueprintText.length + ' 字符；含设计意图与待查问题', { excerpt: blueprintText.slice(0, 300) });

  // ── 3b. 教师确认 AI 生成的卡片（教师界面主路径） ─────────────
  const aiTaskRes = await http('/geo/lesson/task?sessionId=' + encodeURIComponent(modelSession.sessionId));
  const aiTask = aiTaskRes.body?.data;
  const aiConfirm = await http('/geo/lesson/action', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      taskId: aiTask.taskId,
      sessionId: modelSession.sessionId,
      requestId: 'ui-ai-confirm-' + Date.now(),
      action: 'confirm',
      expectedRevision: aiTask.revision,
      blueprintVersion: aiTask.blueprintVersion
    })
  });
  record('teacher-confirm-ai-card', aiTaskRes.status === 200 && !!aiTask?.blueprint && aiConfirm.status === 200
    && aiConfirm.body?.data?.phase === 'researching' && aiConfirm.body?.data?.approval?.source === 'teacher_ui',
  'AI 生成卡片 task=' + (aiTask?.taskId || '?') + '；确认后 phase=' + aiConfirm.body?.data?.phase
    + '；approval=' + aiConfirm.body?.data?.approval?.source,
  { taskId: aiTask?.taskId, revision: aiTask?.revision, blueprintVersion: aiTask?.blueprintVersion });

  // ── 4. 构思隔离（真实子会话 request/header） ────────────────
  const catalog = events.find((event) => event.type === 'subagent/catalog' && event.data?.childId);
  let childTools = 'no-catalog';
  let childToolCalls = -1;
  let childMessageLen = 0;
  if (catalog) {
    const childId = catalog.data.childId;
    evidence.sessions.drafter = childId;
    const childEvents = (await rpc('session', 'events', { request: { address: { kind: 'subagent', parentSessionId: modelSession.sessionId, childSessionId: childId, mode: catalog.data.mode || 'continuable' }, maxMessages: 100 } })).records.map((entry) => entry.event);
    const header = childEvents.find((event) => event.type === 'request/header');
    childTools = header ? (Object.hasOwn(header.data?.header || {}, 'tools') ? 'PRESENT:' + JSON.stringify((header.data.header.tools || []).map((tool) => tool.name)) : 'ABSENT') : 'no-header';
    const assistant = childEvents.filter((event) => event.type === 'assistant/message');
    childToolCalls = assistant.reduce((sum, event) => sum + (event.data?.message?.content || []).filter((block) => block.type === 'tool-call').length, 0);
    childMessageLen = assistant.reduce((sum, event) => sum + (event.data?.message?.content || []).filter((block) => block.type === 'text').reduce((len, block) => len + block.text.length, 0), 0);
    evidence.drafter = { childId, agentPreset: 'geo-lesson-drafter-internal', requestHeaderTools: childTools, toolCalls: childToolCalls, assistantTextLength: childMessageLen };
  }
  record('drafter-zero-tools', childTools === 'ABSENT' && childToolCalls === 0,
  '构思子会话 request/header.tools=' + childTools + '；tool-call 次数=' + childToolCalls + '；结构化输出 ' + childMessageLen + ' 字符');

  // ── 5. 可选：默认聊天探针 ──────────────────────────────────
  if (withDefaultProbe) {
    const standard = await rpc('session', 'create', { request: { cwd: PROJECT_ROOT, agentPreset: 'standard' } });
    evidence.sessions.standard = standard.sessionId;
    await rpc('session', 'prompt', { request: { requestId: 't0-default-' + Date.now(), sessionId: standard.sessionId, mode: 'queue', content: [{ type: 'text', text: TEACHER_TEXT }] } });
    await rpc('session', 'wait', { request: { sessionId: standard.sessionId, timeoutMs: 120000, maxMessages: 200 } });
    const standardEvents = (await rpc('session', 'events', { request: { address: { kind: 'session', sessionId: standard.sessionId }, maxMessages: 400 } })).records.map((entry) => entry.event);
    const headers = standardEvents.filter((event) => event.type === 'request/header');
    const toolNames = headers.flatMap((event) => (event.data?.header?.tools || []).map((tool) => tool.name));
    const stepCount = standardEvents.filter((event) => event.type === 'assistant/message').length;
    const hasDraftTool = toolNames.includes('geo_lesson_draft');
    record('default-chat-not-interceptable', !hasDraftTool && stepCount >= 2,
    'standard 预设 request/header 工具面 ' + new Set(toolNames).size + ' 个（含 write/pwsh/web 等），未见 geo_lesson_draft；'
      + '助手步骤 ' + stepCount + ' 个 → 默认聊天无“只出蓝图并硬停”的执行边界',
    { stepCount, specialTools: [...new Set(toolNames)].filter((name) => ['write', 'pwsh', 'web_search', 'web_fetch', 'present', 'subagent'].includes(name)) });
    await rpc('session', 'cancel', { request: { sessionId: standard.sessionId } });
    evidence.notes.push('默认聊天入口无法被课程控制器截停；教师备课必须先进入 geo-lesson-planner 会话或点击课程卡片的“开始备课”（UI 直接调用控制器）。');
  }

  const failed = Object.values(evidence.checks).filter((check) => !check.ok);
  const outDir = join(PROJECT_ROOT, 'outputs', 'lesson-t0');
  mkdirSync(outDir, { recursive: true });
  const outFile = join(outDir, 'runtime-evidence-' + new Date().toISOString().replace(/[:.]/g, '-') + '.json');
  writeFileSync(outFile, JSON.stringify(evidence, null, 2) + '\n', 'utf8');
  console.log('');
  console.log('证据文件: ' + outFile);
  console.log('结果: ' + (failed.length === 0 ? '全部通过' : failed.length + ' 项失败'));
  if (failed.length) process.exit(1);
}

main().catch((error) => {
  console.error('运行时验收失败: ' + ((error && error.message) || String(error)));
  process.exit(1);
});
