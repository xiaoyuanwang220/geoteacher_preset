// geospark-ai-lesson · 课程控制器（geo-lesson-planner 预设插件）
//
// T0 职责（docs/proposals/地理教师工作台开发实施规格.md §T0）：
//   1. 接收教师课程请求（模型工具 geo_lesson_draft，或 UI 直接 POST /geo/lesson/start）；
//   2. 通过 caller 交付启动「构思子会话」（agentPreset=geo-lesson-drafter-internal，零工具）；
//   3. 校验子会话返回的结构化蓝图，落盘课程任务记录（<DSH_HOME>/geo-teacher/lesson-tasks）；
//   4. 由结构化结果生成工作台卡片（GET /geo/lesson/task），教师动作走 POST /geo/lesson/action；
//   5. 模型侧提交蓝图后用 exec.concludeTurn() 硬停本回合，父模型不再有机会输出整课。
//
// 边界：本插件不渲染教案、不写产物；RAG 依据（T1）与渲染（T2）另行接入。

import { createHash } from 'node:crypto';
import { join } from 'node:path';
import {
  applyBriefUpdate,
  buildBlueprintSeed,
  createTaskRecord,
  isExplicitDirectAuthorization,
  normalizeBrief,
  readSessionPointer,
  readTask,
  resolveDshHome,
  scanTaskIds,
  taskCard,
  taskForSession,
  tasksRoot,
  toLosslessJson,
  validateBlueprint,
  writeSessionPointer,
  writeTask,
  applyDraft,
  applyTeacherAction
} from '../lesson-task-store.js';
import { persistBasisSnapshot, resolveLessonBasis } from '../lesson-basis/index.js';
import { runLessonResearch } from '../lesson-research/index.js';
import { runLessonBuild } from '../lesson-build/index.js';
import { applyTargetedRevision } from '../lesson-revise/index.js';

export const DRAFTER_PRESET_ID = 'geo-solver-internal';
export const PLANNER_PRESET_ID = 'geo-teacher';
export const BLUEPRINT_BLOCKED_WRITE_TOOLS = new Set(['write', 'edit', 'apply_patch', 'present', 'write_file', 'edit_file']);

/**
 * 统一入口动态工具护栏（借鉴 LobsterAI 作用域门控）：
 * 当当前会话存在处于 awaiting_confirmation（待教师卡片确认）的课程任务时，
 * 拒绝模型绕过蓝图直接写文件或交付成品；其他场景（讲题、已确认、已取消）一律放行。
 */
export function createAwaitingBlueprintGuard(root) {
  return function awaitingBlueprintGuard(execution) {
    const toolName = execution && typeof execution.name === 'string' ? execution.name : '';
    if (!toolName || !BLUEPRINT_BLOCKED_WRITE_TOOLS.has(toolName)) return undefined;
    const agent = execution && execution.agent;
    const sessionId = (agent && agent.session && agent.session.id)
      || (agent && agent.id)
      || (execution && typeof execution.sessionId === 'string' ? execution.sessionId : '');
    if (!sessionId) return undefined;
    const record = taskForSession(root, sessionId);
    if (record && record.phase === 'awaiting_confirmation') {
      return '当前会话存在待教师确认的课程蓝图（任务 ' + record.taskId + '）：请等待教师在蓝图卡片上点击「按此蓝图继续」或「修改蓝图」，未确认前不得直接写入或交付成品文件。';
    }
    if (record && record.phase === 'awaiting_evidence_decision') {
      return '当前会话存在未解决的关键证据缺口（任务 ' + record.taskId + '）：请等待教师在卡片上决策（补充材料 / 继续查找 / 调整主线），决策前不得直接写入或交付成品文件。';
    }
    return undefined;
  };
}

const MAX_BODY_BYTES = 64 * 1024;
const MAX_CHILD_TEXT = 20000;
const ACTION_PATH = '/geo/lesson/action';
const TASK_PATH = '/geo/lesson/task';
const START_PATH = '/geo/lesson/start';
const HEALTH_PATH = '/geo/lesson/health';

function sendJson(res, status, payload) {
  const body = JSON.stringify(toLosslessJson(payload));
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(body)
  });
  res.end(body);
}

function isSameOriginRequest(req) {
  const origin = req && req.headers && req.headers.origin;
  if (!origin) return true;
  const host = req && req.headers && req.headers.host;
  if (!host) return false;
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

function readJsonBody(req, maxBytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let settled = false;
    req.on('data', (chunk) => {
      if (settled) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += buf.byteLength;
      if (total > maxBytes) {
        settled = true;
        reject(Object.assign(new Error('payload too large'), { statusCode: 413 }));
        return;
      }
      chunks.push(buf);
    });
    req.on('end', () => {
      if (settled) return;
      settled = true;
      try {
        const raw = Buffer.concat(chunks).toString('utf8').trim();
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        reject(Object.assign(new Error('invalid json'), { statusCode: 400 }));
      }
    });
    req.on('error', (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    });
  });
}

export function textOfBlocks(blocks) {
  return (Array.isArray(blocks) ? blocks : [])
    .filter((block) => block && block.type === 'text')
    .map((block) => block.text || '')
    .join('\n')
    .trim();
}

/** 从模型回复中抽取第一个平衡的 JSON 对象；容忍代码围栏与前后说明。 */
export function extractJsonObject(text) {
  const source = String(text || '');
  const start = source.indexOf('{');
  if (start < 0) return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let index = start; index < source.length; index += 1) {
    const ch = source[index];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') { inString = true; continue; }
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) {
        try {
          return JSON.parse(source.slice(start, index + 1));
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}

export function buildDrafterPrompt(brief, seed, { basis, repairIssues } = {}) {
  const schema = {
    version: 1,
    seedVersion: 1,
    source: 'drafter',
    lessonBoundary: { grade: '高一', duration: '45分钟', scope: '本课时主干' },
    mainCase: '主案例一句话',
    coreMechanism: '核心机理一句话',
    rows: [
      {
        stepId: 'situation-entry',
        stage: '明线情境脉络（真实地方时空/尺度/探究推进）',
        questions: '自然生发的真地理问题',
        content: '规范凝练的教材核心知识',
        competencies: '核心素养与关键地理能力',
        artifacts: '图件、活动形态与预期学生产出',
        designIntent: '这一环节最值得保留或改掉的设计决策（教师可审议）',
        openQuestions: ['仍须查证的具体问题']
      }
    ],
    openQuestions: ['整课仍需查证的问题']
  };
  const lines = [];
  lines.push('你是地理课程构思子会话：只依据给定简报、本地真依据切片与固定骨架，返回一份教师可审议的结构化蓝图。');
  lines.push('输出规则：');
  lines.push('1. 只输出一个 JSON 对象，不要 Markdown 围栏、不要解释、不要写教案正文/逐字稿/学案。');
  lines.push('2. 保留骨架中每一行的 stepId 与顺序，不新增、不删除、不改名；只允许修订 stage/questions/content/competencies/artifacts 的文字。');
  lines.push('3. 每行必须填写 designIntent（≤180 字，说明这一环节为什么这样设计、教师最该审议什么），不得复述任务指令。');
  lines.push('4. 每行最多 2 条 openQuestions；整课 openQuestions 2–4 条，只写仍须查证或由教师决定的事项，不写通用建议。');
  lines.push('5. lessonBoundary、mainCase、coreMechanism 必须与简报和本地真依据一致，优先引用真依据里的真实教材节段与图号，不得引入依据之外的虚构数据。');
  lines.push('6. 若简报的 caseDirection 为空（教师没有思路或要求“深化课本情境”），主案例紧扣真依据给出的教材本节主线情境（无真依据时写“教材本节主线情境”），并在 openQuestions 写明待教师确认事项，不得虚构具体年份或数据。');
  lines.push('7. 不要写活动步骤、预设作答、检测答案；这些属于创作阶段。');
  lines.push('8. 不得在 JSON 中出现 ## 教学过程 / 学案 / 逐字稿 等成品结构。');
  if (repairIssues && repairIssues.length) {
    lines.push('');
    lines.push('上一次输出未通过结构校验，请定点修正以下问题后重新输出完整 JSON：');
    for (const issue of repairIssues.slice(0, 12)) lines.push('- ' + issue);
  }
  lines.push('');
  lines.push('【教师简报】');
  lines.push(JSON.stringify(brief, null, 2));
  if (basis && typeof basis === 'object') {
    lines.push('');
    lines.push('【本地课程真依据切片（课标 + 教材节段与图号 + 逆向解读）】');
    lines.push(JSON.stringify({
      module: basis.module,
      textbookVersion: basis.textbookVersion,
      standard: basis.standard,
      textbook: basis.textbook,
      interpretation: basis.interpretation ? { heading: basis.interpretation.heading, excerpt: basis.interpretation.excerpt } : null
    }, null, 2));
  }
  lines.push('');
  lines.push('【固定骨架（基版）】');
  lines.push(JSON.stringify(seed, null, 2));
  lines.push('');
  lines.push('【输出结构（字段说明与示例，rows 以骨架为准）】');
  lines.push(JSON.stringify(schema, null, 2));
  return lines.join('\n');
}

export function newTaskId(now = Date.now()) {
  const rand = Math.random().toString(36).slice(2, 10);
  return 'lesson-' + now.toString(36) + '-' + rand;
}

function failure(code, message, details) {
  return toLosslessJson({ ok: false, code, message, details });
}

export default {
  name: 'geo-lesson-controller',
  inject: ['webServer', 'tools'],
  apply(ctx) {
    const root = tasksRoot();
    const webServer = ctx.webServer;
    const tools = ctx.tools;
    const registerEffect = typeof ctx.effect === 'function' ? (fn) => ctx.effect(fn) : (fn) => fn();

    function resolveAgentPresets() {
      return ctx.get ? ctx.get('agentPresets') : undefined;
    }
    function resolveSubagents() {
      return ctx.get ? ctx.get('subagents') : undefined;
    }
    function liveAgent(sessionId) {
      const agents = ctx.get ? ctx.get('agents') : undefined;
      if (!agents || typeof agents.get !== 'function') return undefined;
      try { return agents.get(sessionId); } catch { return undefined; }
    }
    /** 当前回合号（卡片据此定位到对应回合的对话末尾渲染）；缺失时返回 null。 */
    function currentTurn(agent) {
      const agents = ctx.get ? ctx.get('agents') : undefined;
      if (!agents || typeof agents.turnBoundaryOf !== 'function' || !agent) return null;
      try {
        const boundary = agents.turnBoundaryOf(agent.session);
        return Number.isInteger(boundary && boundary.lastTurn) ? boundary.lastTurn : null;
      } catch { return null; }
    }

    async function ensureDrafterPreset() {
      const presets = resolveAgentPresets();
      if (!presets || typeof presets.resolve !== 'function') return { ok: false, message: '缺少 agentPresets 服务' };
      let info = null;
      try { info = await presets.resolve(DRAFTER_PRESET_ID); } catch (error) {
        return { ok: false, message: '内部构思预设未声明或不可用：' + ((error && error.message) || String(error)) };
      }
      if (!info) return { ok: false, message: '内部构思预设未声明' };
      if (info.broken) return { ok: false, message: '内部构思预设挂载失败：' + info.broken };
      return { ok: true, presetId: DRAFTER_PRESET_ID };
    }

    /** 用 caller 交付启动构思子会话；零工具、无 shell/网络/委派/交付能力由子预设保证。 */
    async function runDrafter({ brief, seed, basis, parentAgent, signal, repairIssues }) {
      const subagents = resolveSubagents();
      if (!subagents || typeof subagents.startActivation !== 'function') {
        return { ok: false, code: 'LESSON_DRAFTER_UNAVAILABLE', message: '宿主缺少 subagents 服务' };
      }
      if (!parentAgent) return { ok: false, code: 'LESSON_DRAFTER_UNAVAILABLE', message: '缺少调用方 Agent，无法启动构思子会话' };
      const preset = await ensureDrafterPreset();
      if (!preset.ok) return { ok: false, code: 'LESSON_DRAFTER_UNAVAILABLE', message: preset.message + '；本次不回落主会话构思。' };
      const prompt = buildDrafterPrompt(brief, seed, { basis, repairIssues });
      // UI 直接调用控制器时没有模型回合的 exec.signal，但 startActivation 需要可取消的 signal。
      const fallbackAbort = signal ? null : new AbortController();
      const effectiveSignal = signal || (fallbackAbort ? fallbackAbort.signal : undefined);
      let activation = null;
      try {
        activation = await subagents.startActivation({
          provider: 'spawn',
          label: '课程构思',
          prompt: [{ type: 'text', text: prompt }],
          parent: parentAgent,
          agentPreset: preset.presetId,
          signal: effectiveSignal,
          delivery: 'caller'
        });
      } catch (error) {
        return { ok: false, code: 'LESSON_DRAFTER_FAILED', message: '构思子会话启动失败：' + ((error && error.message) || String(error)) };
      }
      let result = null;
      let runError = null;
      try {
        result = await activation.result;
      } catch (error) {
        runError = error;
      } finally {
        try { await activation.dispose(); } catch { /* ignore */ }
      }
      if (runError || !result || result.stopReason !== 'completed') {
        return {
          ok: false,
          code: 'LESSON_DRAFTER_FAILED',
          message: '构思子会话未完成（未取得可用结构化结果）',
          details: toLosslessJson({
            stopReason: (result && result.stopReason) || (runError ? 'error' : 'unknown'),
            diagnostic: String((result && result.diagnostic) || (runError && runError.message) || '').slice(0, 300)
          })
        };
      }
      const text = textOfBlocks(result.output).slice(0, MAX_CHILD_TEXT);
      if (!text) return { ok: false, code: 'LESSON_DRAFTER_FAILED', message: '构思子会话返回空文本' };
      const parsed = extractJsonObject(text);
      if (!parsed) return { ok: false, code: 'LESSON_BLUEPRINT_INVALID', message: '构思结果不是合法 JSON 对象', details: { excerpt: text.slice(0, 600) } };
      const validation = validateBlueprint(parsed);
      if (!validation.ok) return { ok: false, code: 'LESSON_BLUEPRINT_INVALID', message: '结构化蓝图校验失败', details: { issues: validation.issues } };
      return { ok: true, blueprint: validation.blueprint, childSessionId: activation.childId || '', childSession: result.sessionId || '' };
    }

    function workspaceRootOf(agent) {
      return (agent && agent.session && agent.session.cwd)
        || (agent && agent.cwd)
        || process.cwd();
    }

    /** 一次完整的“构思 → 落盘蓝图”步骤；含一次带校验问题反馈的重试。 */
    async function draftOnce({ taskId, sessionId, parentAgent, signal, basisData, basisRef, directGenerateAuthorized = false, authorizationQuote = '' }) {
      const record = readTask(root, taskId);
      if (!record) return failure('LESSON_TASK_NOT_FOUND', '任务不存在');
      const seed = buildBlueprintSeed(record.brief);
      let attempt = await runDrafter({ brief: record.brief, seed, basis: basisData || null, parentAgent, signal });
      if (!attempt.ok && attempt.code === 'LESSON_BLUEPRINT_INVALID' && attempt.details && Array.isArray(attempt.details.issues)) {
        attempt = await runDrafter({ brief: record.brief, seed, basis: basisData || null, parentAgent, signal, repairIssues: attempt.details.issues });
      }
      if (!attempt.ok) return attempt;
      const applied = await applyDraft(root, taskId, {
        blueprint: attempt.blueprint,
        expectedRevision: record.revision,
        requestId: 'draft-' + taskId + '-v' + (record.blueprintVersion + 1),
        basisRef: basisRef !== undefined ? basisRef : record.basisRef,
        directGenerateAuthorized,
        authorizationQuote
      });
      if (!applied.ok) return applied;
      const card = taskCard(applied.data);
      return toLosslessJson({
        ok: true,
        data: card,
        isolation: { presetId: DRAFTER_PRESET_ID, childSessionId: attempt.childSessionId },
        card: { taskId: card.taskId, phase: card.phase, blueprintVersion: card.blueprintVersion }
      });
    }

    function findActiveTask(sessionId) {
      const direct = taskForSession(root, sessionId);
      if (direct && !['cancelled', 'delivered'].includes(direct.phase)) return direct;
      return null;
    }

    function briefChangedForRedraft(prev, next) {
      if (!prev || !next) return false;
      return prev.topic !== next.topic
        || (prev.caseDirection || '') !== (next.caseDirection || '')
        || prev.grade !== next.grade
        || prev.duration !== next.duration
        || (prev.scope || '') !== (next.scope || '');
    }

    async function startTask({ sessionId, brief, parentAgent, signal, turn = null, module = '', standardCode = '', directGenerateAuthorized = false, authorizationQuote = '' }) {
      const normalized = normalizeBrief(brief);
      if (normalized.issues.length) return toLosslessJson({ ok: false, code: 'LESSON_BRIEF_INVALID', message: '课程简报不完整', details: { issues: normalized.issues } });

      // T1：构思前先读取本地课标/教材/逆向解读真依据切片；多义或缺失时明确返回，不编造。
      const basisResult = resolveLessonBasis(
        { topic: normalized.brief.topic, module, standardCode },
        { workspaceRoot: workspaceRootOf(parentAgent) }
      );
      if (!basisResult.ok) {
        return basisResult;
      }

      const existing = findActiveTask(sessionId);
      if (existing) {
        const changed = briefChangedForRedraft(existing.brief, normalized.brief);
        if (!changed) {
          return toLosslessJson({ ok: true, reused: true, data: taskCard(existing), card: { taskId: existing.taskId, phase: existing.phase, blueprintVersion: existing.blueprintVersion } });
        }
        const basisRef = persistBasisSnapshot(join(root, existing.taskId), basisResult.data);
        await applyBriefUpdate(root, existing.taskId, {
          brief: normalized.brief,
          basisRef,
          sourceTurn: turn,
          requestId: 'brief-' + existing.taskId + '-' + Date.now()
        });
        return await draftOnce({
          taskId: existing.taskId,
          sessionId,
          parentAgent,
          signal,
          basisData: basisResult.data,
          basisRef,
          directGenerateAuthorized,
          authorizationQuote
        });
      }

      const taskId = newTaskId();
      const record = createTaskRecord({ taskId, sessionId, brief: normalized.brief, sourceTurn: turn });
      record.history.push({ revision: 1, phase: 'planning', at: Date.now(), event: 'brief-recorded' });
      writeTask(root, record);
      writeSessionPointer(root, sessionId, taskId);
      const basisRef = persistBasisSnapshot(join(root, taskId), basisResult.data);
      const drafted = await draftOnce({
        taskId,
        sessionId,
        parentAgent,
        signal,
        basisData: basisResult.data,
        basisRef,
        directGenerateAuthorized,
        authorizationQuote
      });
      if (!drafted.ok) {
        return toLosslessJson({ ...drafted, taskId });
      }
      return drafted;
    }

    function renderCard(data) {
      const d = data && data.data ? data.data : data;
      if (!d) return [{ type: 'text', text: '（无课程任务）' }];
      const lines = [];
      const brief = d.brief || {};
      lines.push('# 课程蓝图（' + (d.phase === 'researching' ? '已获直接生成授权' : '待教师确认') + '）');
      lines.push('- 课题：' + brief.topic + '｜' + (brief.grade || '') + '｜' + (brief.duration || '') + '｜输出：' + (brief.outputFormat || ''));
      if (d.basisRef) {
        lines.push('- 真依据：' + d.basisRef.module + (d.basisRef.standardCode ? ' · 课标 ' + d.basisRef.standardCode : '') + ' · ' + d.basisRef.sectionTitle + '（图件 ' + (d.basisRef.figureCount || 0) + ' 幅' + (d.basisRef.hasInterpretation ? ' · 含逆向解读' : '') + '）');
      }
      lines.push('- 任务：' + d.taskId + '｜阶段：' + d.phase + '｜蓝图版本：v' + d.blueprintVersion + '｜revision：' + d.revision);
      const blueprint = d.blueprint;
      if (blueprint) {
        lines.push('- 课时边界：' + blueprint.lessonBoundary.scope + '｜主案例：' + blueprint.mainCase + (brief.caseDirection ? '' : '（教师未指定案例，按教材主线待确认）'));
        lines.push('- 核心机理：' + blueprint.coreMechanism);
        lines.push('');
        lines.push('| 环节 | 情境脉络 | 真地理问题 | 教材核心知识 | 素养/能力 | 图件·活动·产出 |');
        lines.push('| --- | --- | --- | --- | --- | --- |');
        for (const row of blueprint.rows) {
          lines.push('| ' + row.stepId + ' | ' + row.stage + ' | ' + row.questions + ' | ' + row.content + ' | ' + row.competencies + ' | ' + row.artifacts + ' |');
        }
        lines.push('');
        lines.push('## 每行设计意图（教师审议点）');
        for (const row of blueprint.rows) lines.push('- ' + row.stepId + '：' + row.designIntent);
        if ((blueprint.openQuestions || []).length) {
          lines.push('');
          lines.push('## 仍须查证 / 由教师决定');
          for (const item of blueprint.openQuestions) lines.push('- ' + item);
        }
      }
      lines.push('');
      lines.push('> 本回合到此为止：请在下方课程卡片选择“按此蓝图继续”或“修改蓝图”。未确认前不会生成任何教案、学案或逐字稿文件。');
      return [{ type: 'text', text: lines.join('\n') }];
    }

    // ── 模型工具：真依据按需切片（T1：只读，不推进阶段） ──────────
    tools.register({
      name: 'geo_lesson_basis',
      description: '读取本课本地课标四层、原始教材对应节段与图号、结构化教材及逆向解读切片。只读确定性工具，缺教材返回 MISSING_BASIS，跨分册多义返回 AMBIGUOUS_BASIS。',
      parameters: {
        type: 'object',
        properties: {
          topic: { type: 'string', description: '课题名称（如“生态脆弱区的综合治理”）' },
          module: { type: 'string', description: '可选分册/模块名（如“选必二”“必修一”），用于消除多义' },
          standardCode: { type: 'string', description: '可选课标条目号（如“2.6”）' },
          textbookVersion: { type: 'string', description: '可选教材版本（默认“人教版”）' },
          includeTextbookExcerpt: { type: 'boolean', description: '是否返回教材本节精炼正文切片（默认 true）' }
        },
        required: ['topic'],
        additionalProperties: false
      },
      output: {
        schema: { type: 'object', additionalProperties: true },
        render: (_args, value) => {
          if (!value || value.ok !== true) {
            return [{ type: 'text', text: JSON.stringify(value || { ok: false, code: 'UNKNOWN_ERROR' }, null, 2) }];
          }
          const d = value.data || {};
          const lines = [
            `# 课程真依据：${d.topic || ''}（${d.module || ''} · ${d.textbookVersion || '人教版'}）`,
            `- 课标条目：${(d.standard && d.standard.contentRequirement) || '未匹配到具体条目'}`,
            `- 教材节段：${(d.textbook && d.textbook.sectionTitle) || ''}（行 ${(d.textbook && d.textbook.lineRange) || '?'}）`,
            `- 教材图件（${((d.textbook && d.textbook.figures) || []).length} 幅）：${((d.textbook && d.textbook.figures) || []).slice(0, 10).join('；') || '无'}`,
            `- 逆向解读：${d.interpretation ? d.interpretation.heading : '未命中'}`,
            `- 结构化依据 JSON：\n${JSON.stringify(d, null, 2)}`
          ];
          return [{ type: 'text', text: lines.join('\n') }];
        }
      },
      async execute(args, exec) {
        const agent = exec && exec.agent;
        return resolveLessonBasis(args || {}, { workspaceRoot: workspaceRootOf(agent) });
      }
    });

    // ── 模型工具：课程构思（模型入口） ────────────────────────────
    tools.register({
      name: 'geo_lesson_draft',
      description: '开始或更新一节课的课程任务：先读取本地真依据（课标/教材/逆向解读）落盘，再在隔离构思子会话中生成结构化蓝图并落盘，返回教师可审议的五列蓝图卡。提交后本回合结束（不生成教案）。换案例或改需求会自动生成新版蓝图并清除旧确认。',
      parameters: {
        type: 'object',
        properties: {
          topic: { type: 'string', description: '课题（如“生态脆弱区的综合治理”）' },
          grade: { type: 'string', description: '学段年级：高一 / 高二 / 高三' },
          duration: { type: 'string', description: '课时：45分钟 / 10分钟' },
          caseDirection: { type: 'string', description: '案例方向（可省略）：教师已指定区域/主案例/取向时填写；未指定或要求深化课本情境时留空，由构思按教材本节主线生成并在待查问题中请教师确认' },
          outputFormat: { type: 'string', description: '交付格式：docx（Word）/ html / both，默认 docx' },
          scope: { type: 'string', description: '本课范围与明确不展开项，可省略' },
          module: { type: 'string', description: '可选分册/模块名（如“选必二”），用于消除多义' },
          standardCode: { type: 'string', description: '可选课标条目号（如“2.6”）' },
          directGenerateAuthorized: { type: 'boolean', description: '仅当教师明确说出“跳过确认直接生成”等显式授权语时设为 true（“给我 Word”“深化课本情境”均不是授权）' },
          authorizationQuote: { type: 'string', description: '若 directGenerateAuthorized 为 true，原样摘录教师明确授权跳过确认的原话' }
        },
        required: ['topic', 'grade', 'duration'],
        additionalProperties: false
      },
      output: {
        schema: { type: 'object', additionalProperties: true },
        render: (args, value) => renderCard(value)
      },
      async execute(args, exec) {
        const agent = exec && exec.agent;
        const sessionId = agent && agent.session ? agent.session.id : '';
        if (!sessionId) return failure('LESSON_SESSION_MISSING', '缺少调用方会话');
        const result = await startTask({
          sessionId,
          brief: {
            topic: args && args.topic,
            grade: args && args.grade,
            duration: args && args.duration,
            caseDirection: args && args.caseDirection,
            outputFormat: (args && args.outputFormat) || 'docx',
            scope: args && args.scope
          },
          parentAgent: agent,
          signal: exec && exec.signal,
          turn: currentTurn(agent),
          module: (args && args.module) || '',
          standardCode: (args && args.standardCode) || '',
          directGenerateAuthorized: Boolean(args && args.directGenerateAuthorized),
          authorizationQuote: (args && args.authorizationQuote) || ''
        });
        if (result && result.ok === true && result.data && result.data.phase === 'awaiting_confirmation' && typeof exec.concludeTurn === 'function') {
          exec.concludeTurn();
        }
        return result;
      }
    });

    // ── 模型工具：任务状态 ────────────────────────────────────────
    tools.register({
      name: 'geo_lesson_task',
      description: '读取当前会话的课程任务：阶段、蓝图版本、教师确认状态。只读，不触发构思或生成。',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
      output: {
        schema: { type: 'object', additionalProperties: true },
        render: (args, value) => renderCard(value)
      },
      async execute(args, exec) {
        const agent = exec && exec.agent;
        const sessionId = agent && agent.session ? agent.session.id : '';
        if (!sessionId) return failure('LESSON_SESSION_MISSING', '缺少调用方会话');
        const record = taskForSession(root, sessionId);
        if (!record) return toLosslessJson({ ok: true, data: null, message: '当前会话还没有课程任务' });
        return toLosslessJson({ ok: true, data: taskCard(record) });
      }
    });

    // ── 模型工具：缺口隔离调研与证据账本（T2） ────────────────────
    tools.register({
      name: 'geo_lesson_research',
      description: '按已确认蓝图的待证缺口执行确定性取证并归档 依据-<课标编号>.md：已有依据充足（gaps 为空）时零搜索直接进入 drafting；关键缺口无可用来源时进入 awaiting_evidence_decision 等待教师决策。',
      parameters: {
        type: 'object',
        properties: {
          taskId: { type: 'string', description: '课程任务 ID（可省略，默认取当前会话任务）' },
          blueprintVersion: { type: 'integer', description: '当前已确认的蓝图版本号' },
          gaps: {
            type: 'array',
            description: '待证缺口列表（为空表示已有本地依据充足、零搜索直接进入创作）',
            items: {
              type: 'object',
              properties: {
                gapId: { type: 'string' },
                question: { type: 'string' },
                affectedStepId: { type: 'string' },
                urls: { type: 'array', items: { type: 'string' } },
                manualExcerpt: { type: 'string' },
                required: { type: 'boolean' }
              }
            }
          },
          outputDir: { type: 'string', description: '可选依据文件落盘目录' }
        },
        additionalProperties: false
      },
      output: {
        schema: { type: 'object', additionalProperties: true },
        render: (_args, value) => {
          if (!value || value.ok !== true) {
            return [{ type: 'text', text: JSON.stringify(value || { ok: false }, null, 2) }];
          }
          const d = value.data || {};
          const lines = [
            `# 课程调研结果（${d.taskId || ''} · 阶段：${d.phase || ''}）`,
            `- 零搜索：${d.zeroSearch ? '是' : '否'}｜归档证据数：${d.evidenceCount || 0}｜未解决缺口：${(d.unresolvedGaps || []).length}`,
            `- 依据账本：${d.ledgerPath || '无'}`,
            ...(d.unresolvedGaps || []).map((g) => `- [待教师决策 ${g.gapId}] ${g.question}（${g.reason}）`)
          ];
          return [{ type: 'text', text: lines.join('\n') }];
        }
      },
      async execute(args, exec) {
        const agent = exec && exec.agent;
        const sessionId = agent && agent.session ? agent.session.id : '';
        const current = sessionId ? taskForSession(root, sessionId) : null;
        const taskId = (args && args.taskId) || (current && current.taskId) || '';
        if (!taskId) return failure('LESSON_TASK_NOT_FOUND', '当前会话未找到课程任务');
        const result = await runLessonResearch({
          root,
          taskId,
          blueprintVersion: args && args.blueprintVersion,
          gaps: (args && args.gaps) || [],
          outputDir: (args && args.outputDir) || '',
          signal: exec && exec.signal
        });
        if (result && result.ok === true && result.data && result.data.phase === 'awaiting_evidence_decision' && typeof exec.concludeTurn === 'function') {
          exec.concludeTurn();
        }
        return result;
      }
    });

    // ── 模型工具：一步预检、渲染与终检（T2 + T3 留白一致性） ──────
    tools.register({
      name: 'geo_lesson_build',
      description: '依据已确认课程任务的 lesson.json，一步执行结构留白交叉检查、Python precheck、HTML/DOCX 渲染与终检，原子更新交付清单；失败时保留旧成品并返回修复指针。',
      parameters: {
        type: 'object',
        properties: {
          taskId: { type: 'string', description: '课程任务 ID（可省略，默认取当前会话任务）' },
          lessonJsonPath: { type: 'string', description: 'lesson.json 绝对路径' },
          format: { type: 'string', description: '输出格式：html / docx / both（默认 both）' },
          only: { type: 'string', description: '可选仅渲染指定文档 ID' },
          outdir: { type: 'string', description: '可选交付根目录' },
          precheckOnly: { type: 'boolean', description: '仅做 precheck 不渲染（默认 false）' }
        },
        required: ['lessonJsonPath'],
        additionalProperties: false
      },
      output: {
        schema: { type: 'object', additionalProperties: true },
        render: (_args, value) => {
          if (!value || value.ok !== true) {
            return [{ type: 'text', text: JSON.stringify(value || { ok: false }, null, 2) }];
          }
          const d = value.data || {};
          if (d.precheckOnly) {
            return [{ type: 'text', text: `# precheck 通过（${d.taskId}）\n${d.stdout || ''}` }];
          }
          const files = (d.delivery && d.delivery.files) || [];
          const lines = [
            `# 课程成品交付完成（${d.taskId} · 阶段：${d.phase}）`,
            `- 输出目录：${(d.delivery && d.delivery.outdir) || ''}`,
            ...files.map((f) => `- ${f.relativePath}（${f.bytes} B）`)
          ];
          return [{ type: 'text', text: lines.join('\n') }];
        }
      },
      async execute(args, exec) {
        const agent = exec && exec.agent;
        const sessionId = agent && agent.session ? agent.session.id : '';
        const current = sessionId ? taskForSession(root, sessionId) : null;
        const taskId = (args && args.taskId) || (current && current.taskId) || '';
        if (!taskId) return failure('LESSON_TASK_NOT_FOUND', '当前会话未找到课程任务');
        return runLessonBuild({
          root,
          taskId,
          lessonJsonPath: args && args.lessonJsonPath,
          format: (args && args.format) || 'both',
          only: (args && args.only) || '',
          outdir: (args && args.outdir) || '',
          precheckOnly: Boolean(args && args.precheckOnly),
          signal: exec && exec.signal
        });
      }
    });

    // ── 模型工具：定点局部修订（T3） ──────────────────────────────
    tools.register({
      name: 'geo_lesson_revise',
      description: '按 baseVersion 与稳定环节 ID（stepId）或图件 ID（diagramId）定点修订 lesson.json 对应块，不触碰其他环节；基版过期返回 STALE_BLUEPRINT_VERSION。',
      parameters: {
        type: 'object',
        properties: {
          taskId: { type: 'string', description: '课程任务 ID（可省略，默认取当前会话任务）' },
          baseVersion: { type: 'integer', description: '待修订的蓝图版本号' },
          stepId: { type: 'string', description: '目标环节 ID' },
          diagramId: { type: 'string', description: '可选目标图件 ID' },
          feedback: { type: 'string', description: '教师修订意见' },
          patch: { type: 'object', description: '可选直接写入目标块的局部字段补丁', additionalProperties: true },
          lessonJsonPath: { type: 'string', description: '可选 lesson.json 路径（默认沿用任务 draftRef）' }
        },
        required: ['baseVersion'],
        additionalProperties: false
      },
      output: {
        schema: { type: 'object', additionalProperties: true },
        render: (_args, value) => [{ type: 'text', text: JSON.stringify(value || { ok: false }, null, 2) }]
      },
      async execute(args, exec) {
        const agent = exec && exec.agent;
        const sessionId = agent && agent.session ? agent.session.id : '';
        const current = sessionId ? taskForSession(root, sessionId) : null;
        const taskId = (args && args.taskId) || (current && current.taskId) || '';
        if (!taskId) return failure('LESSON_TASK_NOT_FOUND', '当前会话未找到课程任务');
        return applyTargetedRevision({
          root,
          taskId,
          baseVersion: args && args.baseVersion,
          stepId: (args && args.stepId) || '',
          diagramId: (args && args.diagramId) || '',
          feedback: (args && args.feedback) || '',
          patch: (args && args.patch) || null,
          lessonJsonPath: (args && args.lessonJsonPath) || ''
        });
      }
    });

    // ── 动态工具护栏：蓝图未确认前拦截绕过卡片直接写成品 ──────────
    if (typeof tools.guard === 'function') {
      registerEffect(() => tools.guard(createAwaitingBlueprintGuard(root)));
    }

    // ── UI 路由：读取任务 / 开始备课（直接调用控制器）/ 教师动作 ──────────
    registerEffect(() => webServer.register({
      kind: 'prefix',
      path: '/geo/lesson',
      handler: async (req, res) => {
        const method = String(req.method || 'GET').toUpperCase();
        let pathname = '/';
        try { pathname = new URL(req.url || '/', 'http://localhost').pathname; } catch { /* ignore */ }
        try {
          if (pathname === HEALTH_PATH && method === 'GET') {
            const drafter = await ensureDrafterPreset();
            return sendJson(res, 200, {
              ok: true,
              data: {
                plannerPreset: PLANNER_PRESET_ID,
                drafterPreset: DRAFTER_PRESET_ID,
                drafterAvailable: drafter.ok,
                drafterDetail: drafter.ok ? 'ready' : drafter.message,
                tasksRoot: root,
                taskCount: scanTaskIds(root).length
              }
            });
          }
          if (pathname === TASK_PATH && method === 'GET') {
            const url = new URL(req.url || '/', 'http://localhost');
            const sessionId = (url.searchParams.get('sessionId') || '').trim();
            const taskId = (url.searchParams.get('taskId') || '').trim();
            if (taskId) {
              const record = readTask(root, taskId);
              return sendJson(res, record ? 200 : 404, record ? { ok: true, data: taskCard(record) } : { ok: false, code: 'TASK_NOT_FOUND', message: '任务不存在' });
            }
            if (!sessionId) return sendJson(res, 400, { ok: false, code: 'LESSON_SESSION_MISSING', message: '缺少 sessionId' });
            const record = taskForSession(root, sessionId);
            return sendJson(res, 200, { ok: true, data: record ? taskCard(record) : null });
          }
          if (method !== 'POST') return sendJson(res, 405, { ok: false, code: 'METHOD_NOT_ALLOWED', message: 'method not allowed' });
          if (!isSameOriginRequest(req)) return sendJson(res, 403, { ok: false, code: 'CROSS_ORIGIN', message: 'cross-origin forbidden' });
          const body = await readJsonBody(req, MAX_BODY_BYTES);

          if (pathname === START_PATH) {
            const sessionId = typeof body.sessionId === 'string' ? body.sessionId.trim() : '';
            if (!sessionId) return sendJson(res, 400, { ok: false, code: 'LESSON_SESSION_MISSING', message: '缺少 sessionId' });
            const agent = liveAgent(sessionId);
            if (!agent) return sendJson(res, 409, { ok: false, code: 'LESSON_SESSION_NOT_LIVE', message: '会话不在线，请在该课程会话内开始备课' });
            const brief = body.brief && typeof body.brief === 'object' ? body.brief : body;
            const result = await startTask({ sessionId, brief, parentAgent: agent, signal: undefined });
            if (!result.ok) return sendJson(res, result.code === 'LESSON_BRIEF_INVALID' ? 400 : 502, result);
            return sendJson(res, 200, { ok: true, data: result.data });
          }

          if (pathname === ACTION_PATH) {
            const taskId = typeof body.taskId === 'string' ? body.taskId.trim() : '';
            const sessionId = typeof body.sessionId === 'string' ? body.sessionId.trim() : '';
            const requestId = typeof body.requestId === 'string' ? body.requestId.trim() : '';
            const action = typeof body.action === 'string' ? body.action.trim() : '';
            if (!taskId || !sessionId || !requestId || !action) {
              return sendJson(res, 400, { ok: false, code: 'LESSON_ACTION_INVALID', message: 'taskId/sessionId/requestId/action 均为必填' });
            }
            const result = await applyTeacherAction(root, {
              taskId,
              sessionId,
              requestId,
              action,
              expectedRevision: Number.isInteger(body.expectedRevision) ? body.expectedRevision : Number(body.expectedRevision),
              blueprintVersion: Number.isInteger(body.blueprintVersion) ? body.blueprintVersion : undefined,
              feedback: body.feedback
            });
            if (!result.ok) {
              const status = result.code === 'STALE_REVISION' ? 409 : result.code === 'SESSION_MISMATCH' ? 403 : 400;
              return sendJson(res, status, result);
            }
            let card = readTask(root, taskId);
            if (result.data && result.data.redraft === true) {
              const agent = liveAgent(sessionId);
              if (agent) {
                const redraft = await draftOnce({ taskId, sessionId, parentAgent: agent, signal: undefined });
                if (redraft.ok) card = readTask(root, taskId);
                else return sendJson(res, 502, redraft);
              }
            }
            return sendJson(res, 200, { ok: true, data: taskCard(card), action: result.data, replayed: result.replayed === true });
          }

          return sendJson(res, 404, { ok: false, code: 'LESSON_ROUTE_UNKNOWN', message: 'unknown action' });
        } catch (error) {
          const status = (error && error.statusCode) || 500;
          return sendJson(res, status, { ok: false, code: 'LESSON_INTERNAL_ERROR', message: String((error && error.message) || error).slice(0, 500) });
        }
      }
    }));

    // 诊断字段：便于运行时核对任务根与构思预设在位（不进入模型工具目录）。
    console.log('geo-lesson-controller: 课程任务根=' + root + '；构思预设=' + DRAFTER_PRESET_ID + '；' +
      'HTTP 路由 ' + TASK_PATH + ' / ' + START_PATH + ' / ' + ACTION_PATH + ' / ' + HEALTH_PATH);
  }
};

export function hashBrief(brief) {
  return createHash('sha256').update(JSON.stringify(normalizeBrief(brief).brief)).digest('hex').slice(0, 16);
}

export { resolveDshHome };
