// geospark-ai-lesson · 课程任务持久层（T0 原型，纯函数 + 原子写）
//
// 契约来源：docs/proposals/地理教师工作台开发实施规格.md「课程任务契约」。
// T0 只落地最小可验证子集：brief / blueprint / approval / revision / phase / request 回执。
// T1 再接入 basisRef、evidenceRefs、currentDelivery、draftRef 与调研/构建阶段。
//
// 关键约束（不可由外部输入决定）：
//   · 任务根目录固定为 <DSH_HOME>/geo-teacher/lesson-tasks；教师提供的课题、文件名、
//     案例方向都不参与路径拼接。
//   · taskId / sessionId / requestId 先按白名单正则消毒，非法直接拒绝，不做路径归一化兜底。
//   · 同一 taskId 的写入按进程内锁串行：锁内重读 revision → 写同目录临时文件 → 原子替换。
//   · 工具/路由返回值必须满足无损 JSON（无 undefined 键、无 NaN/Infinity）。

import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync, unlinkSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export const SCHEMA_VERSION = 1;

export const PHASES = Object.freeze([
  'basis',
  'planning',
  'awaiting_confirmation',
  'researching',
  'drafting',
  'building',
  'delivered',
  'cancelled'
]);

const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,120}$/;
const STEP_ID_RE = /^[a-z][a-z0-9-]{1,31}$/;

export const BRIEF_LIMITS = Object.freeze({
  topic: 120,
  caseDirection: 240,
  outputFormat: 24,
  scope: 200
});

export const BLUEPRINT_LIMITS = Object.freeze({
  rows: { min: 3, max: 8 },
  mainCase: 200,
  coreMechanism: 240,
  cell: 400,
  designIntent: 240,
  openQuestion: 200
});

export const BLUEPRINT_ROW_KEYS = Object.freeze([
  'stepId',
  'stage',
  'questions',
  'content',
  'competencies',
  'artifacts',
  'designIntent',
  'openQuestions'
]);

export const GRADES = Object.freeze(['高一', '高二', '高三']);
export const DURATIONS = Object.freeze(['45分钟', '10分钟']);
export const OUTPUT_FORMATS = Object.freeze(['docx', 'html', 'both']);

export function resolveDshHome(env = process.env) {
  return env.DSH_HOME || join(homedir(), '.dsh');
}

export function tasksRoot(env = process.env) {
  return join(resolveDshHome(env), 'geo-teacher', 'lesson-tasks');
}

export function assertTaskId(value) {
  const id = typeof value === 'string' ? value.trim() : '';
  if (!ID_RE.test(id)) throw taskError('TASK_ID_INVALID', 'taskId 非法（只允许字母、数字、点、下划线、连字符）');
  return id;
}

function taskError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

export function isLossless(value, seen = new Set()) {
  if (value === undefined) return false;
  if (typeof value === 'number' && !Number.isFinite(value)) return false;
  if (typeof value === 'function' || typeof value === 'bigint' || typeof value === 'symbol') return false;
  if (Array.isArray(value)) return value.every((item) => isLossless(item, seen));
  if (value && typeof value === 'object') {
    if (seen.has(value)) return false;
    seen.add(value);
    const ok = Object.values(value).every((item) => isLossless(item, seen));
    seen.delete(value);
    return ok;
  }
  return true;
}

/** 递归去掉 undefined 键并拒绝非有限数字，返回可安全跨越 DSH 工具边界的对象。 */
export function toLosslessJson(value) {
  if (value === undefined) return null;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error('非法数字：' + String(value));
    return value;
  }
  if (Array.isArray(value)) return value.map((item) => toLosslessJson(item));
  if (value && typeof value === 'object') {
    const out = {};
    for (const [key, item] of Object.entries(value)) {
      if (item === undefined) continue;
      out[key] = toLosslessJson(item);
    }
    return out;
  }
  return value;
}

function text(value, max) {
  if (typeof value !== 'string') return '';
  return value.trim().slice(0, max);
}

export function normalizeBrief(raw) {
  const input = raw && typeof raw === 'object' ? raw : {};
  const brief = {
    topic: text(input.topic, BRIEF_LIMITS.topic),
    caseDirection: text(input.caseDirection, BRIEF_LIMITS.caseDirection),
    grade: text(input.grade, 8),
    duration: text(input.duration, 12),
    outputFormat: text(input.outputFormat, BRIEF_LIMITS.outputFormat).toLowerCase() || 'docx',
    scope: text(input.scope, BRIEF_LIMITS.scope)
  };
  const issues = [];
  if (brief.topic.length < 2) issues.push('topic 至少 2 个字符');
  // caseDirection 可省略：教师没有思路或要求“深化课本情境”时，按教材本节主线生成，
  // 由卡片把“教材版本/章节/主案例待确认”列为开放问题，绝不强迫教师先选案例。
  if (!GRADES.includes(brief.grade)) issues.push('grade 必须为 ' + GRADES.join(' / '));
  if (!DURATIONS.includes(brief.duration)) issues.push('duration 必须为 ' + DURATIONS.join(' / '));
  if (!OUTPUT_FORMATS.includes(brief.outputFormat)) issues.push('outputFormat 必须为 ' + OUTPUT_FORMATS.join(' / '));
  return { brief, issues };
}

/**
 * T0 的“固定蓝图”种子：只给五列骨架与课时边界，内容不在模型侧自由发挥。
 * 子构思调用只能在种子上补 designIntent / openQuestions（教师可审议的设计意图与待查问题）。
 */
export function buildBlueprintSeed(brief) {
  const b = normalizeBrief(brief).brief;
  const short = b.topic.slice(0, 24);
  const base = [
    {
      stepId: 'situation-entry',
      stage: '真实情境入场·' + short,
      questions: '这段材料里最反常的一处地理现象是什么？',
      content: '本课核心区域的位置、范围与主导地理过程',
      competencies: '区域认知（位置与范围定位）',
      artifacts: '案例主图（教师补配）+ 学生口头指认'
    },
    {
      stepId: 'evidence-compare',
      stage: '取两期证据对照',
      questions: '两期材料相互对照，变化最大的是哪一个地理要素？',
      content: '要素变化的证据读取与差异归因',
      competencies: '综合思维、地理实践力（读图取证）',
      artifacts: '两期对照图表/图件 + 学生填写差异表'
    },
    {
      stepId: 'mechanism-build',
      stage: '补全机理链',
      questions: '这一要素变化通过哪条路径传导到人地关系结论？',
      content: b.caseDirection || '主案例的核心机理与作用路径',
      competencies: '综合思维（要素耦合推理）',
      artifacts: '过程链/循环图留白 + 学生补箭头（教师版给答案）'
    },
    {
      stepId: 'transfer-decision',
      stage: '迁移到新情境作决策',
      questions: '如果换一个条件，这条结论还成立吗？治理措施该落在哪一环？',
      content: '结论的适用边界与干预点选择',
      competencies: '人地协调观、地理实践力（决策表达）',
      artifacts: '学生方案卡 + 教师点评要点'
    }
  ];
  return {
    seedVersion: 1,
    lessonBoundary: { grade: b.grade, duration: b.duration, scope: b.scope || '本课时主干' },
    mainCase: b.caseDirection || '教材本节主线情境（版本与主案例待教师确认）',
    coreMechanism: '在“' + short + '”本节课主线上，围绕核心地理要素正反演推其作用路径，并落到可迁移的干预判据。',
    rows: base.map((row) => ({ ...row, designIntent: '', openQuestions: [] })),
    openQuestions: []
  };
}

function validateRow(row, index, issues) {
  const where = 'rows[' + index + ']';
  if (!row || typeof row !== 'object' || Array.isArray(row)) {
    issues.push(where + ' 必须是对象');
    return null;
  }
  const extra = Object.keys(row).filter((key) => !BLUEPRINT_ROW_KEYS.includes(key));
  if (extra.length) issues.push(where + ' 含未知字段: ' + extra.join(', '));
  if (!STEP_ID_RE.test(String(row.stepId || ''))) issues.push(where + '.stepId 必须为小写连字符 ID');
  const out = { stepId: String(row.stepId || '') };
  for (const key of ['stage', 'questions', 'content', 'competencies', 'artifacts', 'designIntent']) {
    const value = text(row[key], BLUEPRINT_LIMITS.cell);
    if (!value) issues.push(where + '.' + key + ' 不能为空');
    out[key] = value;
  }
  if ([...out.designIntent].length > BLUEPRINT_LIMITS.designIntent) {
    issues.push(where + '.designIntent 超过 ' + BLUEPRINT_LIMITS.designIntent + ' 字符');
  }
  const questions = Array.isArray(row.openQuestions) ? row.openQuestions : [];
  out.openQuestions = questions
    .map((q) => text(q, BLUEPRINT_LIMITS.openQuestion))
    .filter(Boolean);
  if (out.openQuestions.length > 5) issues.push(where + '.openQuestions 最多 5 条');
  return out;
}

export function validateBlueprint(raw) {
  const issues = [];
  const input = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : null;
  if (!input) return { ok: false, issues: ['blueprint 必须是对象'], blueprint: null };
  const allowed = ['version', 'seedVersion', 'lessonBoundary', 'mainCase', 'coreMechanism', 'rows', 'openQuestions', 'source'];
  const extra = Object.keys(input).filter((key) => !allowed.includes(key));
  if (extra.length) issues.push('含未知字段: ' + extra.join(', '));

  const boundaryInput = input.lessonBoundary && typeof input.lessonBoundary === 'object' ? input.lessonBoundary : {};
  const lessonBoundary = {
    grade: text(boundaryInput.grade, 8),
    duration: text(boundaryInput.duration, 12),
    scope: text(boundaryInput.scope, 200)
  };
  if (!GRADES.includes(lessonBoundary.grade)) issues.push('lessonBoundary.grade 非法');
  if (!DURATIONS.includes(lessonBoundary.duration)) issues.push('lessonBoundary.duration 非法');
  if (!lessonBoundary.scope) issues.push('lessonBoundary.scope 不能为空');

  const mainCase = text(input.mainCase, BLUEPRINT_LIMITS.mainCase);
  if (!mainCase) issues.push('mainCase 不能为空');
  const coreMechanism = text(input.coreMechanism, BLUEPRINT_LIMITS.coreMechanism);
  if (!coreMechanism) issues.push('coreMechanism 不能为空');

  const rowsInput = Array.isArray(input.rows) ? input.rows : [];
  if (rowsInput.length < BLUEPRINT_LIMITS.rows.min || rowsInput.length > BLUEPRINT_LIMITS.rows.max) {
    issues.push('rows 数量必须为 ' + BLUEPRINT_LIMITS.rows.min + '–' + BLUEPRINT_LIMITS.rows.max);
  }
  const rows = rowsInput.map((row, index) => validateRow(row, index, issues)).filter(Boolean);
  const seen = new Set();
  for (const row of rows) {
    if (seen.has(row.stepId)) issues.push('stepId 重复: ' + row.stepId);
    seen.add(row.stepId);
  }
  const openQuestions = (Array.isArray(input.openQuestions) ? input.openQuestions : [])
    .map((q) => text(q, BLUEPRINT_LIMITS.openQuestion))
    .filter(Boolean);
  if (openQuestions.length > 8) issues.push('openQuestions 最多 8 条');

  const blueprint = {
    version: Number.isInteger(input.version) && input.version > 0 ? input.version : 1,
    seedVersion: Number.isInteger(input.seedVersion) && input.seedVersion > 0 ? input.seedVersion : 1,
    source: text(input.source, 32) || 'drafter',
    lessonBoundary,
    mainCase,
    coreMechanism,
    rows,
    openQuestions
  };
  if (!issues.length) {
    // 无嵌入完整成品的结构：本层只允许五列 + 设计意图 + 待查问题。
    const json = JSON.stringify(blueprint);
    if (/##\s*(教学过程|学案|逐字稿)/.test(json)) issues.push('blueprint 嵌入完整成品结构');
    if (json.length > 12000) issues.push('blueprint 篇幅超出 T0 上限');
  }
  return { ok: issues.length === 0, issues, blueprint: issues.length === 0 ? blueprint : null };
}

export function taskDir(root, taskId) {
  return join(root, assertTaskId(taskId));
}

export function readTask(root, taskId) {
  const file = join(taskDir(root, taskId), 'task.json');
  if (!existsSync(file)) return null;
  return JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
}

export function writeFileAtomic(file, value) {
  const tmp = file + '.' + process.pid + '.' + Math.random().toString(16).slice(2) + '.tmp';
  writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n', 'utf8');
  try {
    renameSync(tmp, file);
  } catch (error) {
    try { unlinkSync(tmp); } catch { /* ignore */ }
    throw error;
  }
}

export function writeTask(root, record) {
  const dir = taskDir(root, record.taskId);
  mkdirSync(dir, { recursive: true });
  writeFileAtomic(join(dir, 'task.json'), record);
  return record;
}

function sessionPointerFile(root, sessionId) {
  if (!ID_RE.test(sessionId)) throw taskError('SESSION_ID_INVALID', 'sessionId 非法');
  return join(root, 'sessions', sessionId + '.json');
}

export function writeSessionPointer(root, sessionId, taskId) {
  const dir = join(root, 'sessions');
  mkdirSync(dir, { recursive: true });
  writeFileAtomic(sessionPointerFile(root, sessionId), { sessionId, taskId, updatedAt: Date.now() });
}

export function readSessionPointer(root, sessionId) {
  try {
    const file = sessionPointerFile(root, sessionId);
    if (!existsSync(file)) return null;
    return JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  } catch {
    return null;
  }
}

export function taskForSession(root, sessionId) {
  const pointer = readSessionPointer(root, sessionId);
  if (!pointer || !pointer.taskId) return null;
  return readTask(root, pointer.taskId);
}

export function createTaskRecord({ taskId, sessionId, brief, sourceTurn = null, now = Date.now() }) {
  assertTaskId(taskId);
  if (!ID_RE.test(sessionId)) throw taskError('SESSION_ID_INVALID', 'sessionId 非法');
  return {
    schemaVersion: SCHEMA_VERSION,
    taskId,
    sessionId,
    sourceTurn: Number.isInteger(sourceTurn) ? sourceTurn : null,
    revision: 1,
    phase: 'planning',
    brief: normalizeBrief(brief).brief,
    basisRef: null,
    blueprintVersion: 0,
    blueprint: null,
    approval: null,
    evidenceRefs: [],
    currentDelivery: null,
    draftRef: null,
    revisionNotes: [],
    createdAt: now,
    updatedAt: now,
    history: [{ revision: 1, phase: 'planning', at: now, event: 'task-created' }]
  };
}

const LOCKS = new Map();

/** 同一宿主内按 taskId 串行执行；返回回调结果。 */
export async function withTaskLock(taskId, fn) {
  const previous = LOCKS.get(taskId) || Promise.resolve();
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const tail = previous.then(() => gate);
  LOCKS.set(taskId, tail);
  try {
    await previous;
    return await fn();
  } finally {
    release();
    // 只有队尾持有者清理表项；后续持锁者已替换 LOCKS，由它负责最终清理。
    if (LOCKS.get(taskId) === tail) LOCKS.delete(taskId);
  }
}

function pointerRecord(record, event, at) {
  return { revision: record.revision, phase: record.phase, at, event };
}

const EXPLICIT_DIRECT_AUTH_RE = /(?:跳过(?:蓝图)?确认|无需(?:蓝图)?确认|不用(?:等我)?确认|直接生成(?:整课|全套|教案|学案)|免确认直接)/;

/**
 * 判断教师原话是否构成“当次显式直接生成授权”。
 * 严格约束：“给我 Word”“保存为 Word”“深化课本情境”等普通交付或情境表达均不构成授权。
 */
export function isExplicitDirectAuthorization(text) {
  const s = typeof text === 'string' ? text.trim() : '';
  if (!s) return false;
  return EXPLICIT_DIRECT_AUTH_RE.test(s);
}

export function applyBriefUpdate(root, taskId, { brief, basisRef, sourceTurn, requestId }) {
  return withTaskLock(assertTaskId(taskId), async () => {
    const record = readTask(root, taskId);
    if (!record) throw taskError('TASK_NOT_FOUND', '任务不存在: ' + taskId);
    const now = Date.now();
    const nextRevision = record.revision + 1;
    const next = {
      ...record,
      revision: nextRevision,
      phase: 'planning',
      brief: brief ? { ...record.brief, ...brief } : record.brief,
      basisRef: basisRef !== undefined ? basisRef : record.basisRef,
      sourceTurn: sourceTurn !== undefined && sourceTurn !== null ? sourceTurn : record.sourceTurn,
      approval: null,
      updatedAt: now,
      lastRequestId: requestId || null,
      history: [...record.history, pointerRecord({ revision: nextRevision, phase: 'planning' }, 'brief-updated', now)]
    };
    writeTask(root, next);
    return { ok: true, data: next };
  });
}

export function applyDraft(root, taskId, { blueprint, expectedRevision, requestId, basisRef, directGenerateAuthorized = false, authorizationQuote = '' }) {
  return withTaskLock(taskId, async () => {
    const record = readTask(root, taskId);
    if (!record) throw taskError('TASK_NOT_FOUND', '任务不存在: ' + taskId);
    if (Number.isInteger(expectedRevision) && expectedRevision !== record.revision) {
      return staleConflict(record);
    }
    if (!blueprint) throw taskError('BLUEPRINT_REQUIRED', '缺少结构化蓝图');
    const now = Date.now();
    const nextRevision = record.revision + 1;
    const nextVersion = record.blueprintVersion + 1;
    const authorized = directGenerateAuthorized === true && isExplicitDirectAuthorization(authorizationQuote);
    const nextPhase = authorized ? 'researching' : 'awaiting_confirmation';
    const nextApproval = authorized
      ? {
          blueprintVersion: nextVersion,
          source: 'explicit_direct_authorization',
          quote: String(authorizationQuote).trim().slice(0, 200),
          at: now
        }
      : null;
    const next = {
      ...record,
      revision: nextRevision,
      phase: nextPhase,
      blueprintVersion: nextVersion,
      blueprint: { ...blueprint, version: nextVersion },
      basisRef: basisRef !== undefined ? basisRef : record.basisRef,
      approval: nextApproval,
      updatedAt: now,
      lastRequestId: requestId || null,
      history: [...record.history, pointerRecord({ revision: nextRevision, phase: nextPhase }, authorized ? 'blueprint-auto-authorized' : 'blueprint-submitted', now)]
    };
    writeTask(root, next);
    return { ok: true, data: next };
  });
}

export function staleConflict(record) {
  return {
    ok: false,
    code: 'STALE_REVISION',
    message: '版本已过期，请按当前版本重新操作',
    data: {
      taskId: record.taskId,
      revision: record.revision,
      phase: record.phase,
      blueprintVersion: record.blueprintVersion
    }
  };
}

function requestReceiptFile(root, taskId, requestId) {
  if (!ID_RE.test(requestId)) throw taskError('REQUEST_ID_INVALID', 'requestId 非法');
  return join(taskDir(root, taskId), 'requests', requestId + '.json');
}

function payloadHash(payload) {
  return JSON.stringify(payload);
}

function readReceipt(root, taskId, requestId) {
  try {
    const file = requestReceiptFile(root, taskId, requestId);
    if (!existsSync(file)) return null;
    return JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  } catch {
    return null;
  }
}

function writeReceipt(root, taskId, requestId, receipt) {
  const file = requestReceiptFile(root, taskId, requestId);
  mkdirSync(join(taskDir(root, taskId), 'requests'), { recursive: true });
  writeFileAtomic(file, receipt);
}

const CONFIRMABLE = Object.freeze(['awaiting_confirmation']);

/**
 * 教师动作：confirm / revise / cancel / resume。
 * 幂等：同一 requestId 同内容返回首次结果；同 requestId 不同内容返回冲突。
 * 版本：expectedRevision 不匹配返回 STALE_REVISION。
 */
export function applyTeacherAction(root, { taskId, requestId, expectedRevision, action, blueprintVersion, feedback, sessionId }) {
  return withTaskLock(assertTaskId(taskId), async () => {
    const record = readTask(root, taskId);
    if (!record) return { ok: false, code: 'TASK_NOT_FOUND', message: '任务不存在: ' + taskId };
    if (sessionId && record.sessionId !== sessionId) {
      return { ok: false, code: 'SESSION_MISMATCH', message: '任务不属于当前会话' };
    }
    const payload = { action, blueprintVersion: blueprintVersion ?? null, feedback: feedback || null, expectedRevision };
    const existing = readReceipt(root, taskId, requestId);
    if (existing) {
      if (existing.payloadHash === payloadHash(payload)) return { ok: true, data: existing.result, replayed: true };
      return { ok: false, code: 'REQUEST_CONFLICT', message: '同一 requestId 携带了不同内容' };
    }
    if (expectedRevision !== record.revision) return staleConflict(record);
    if (action === 'confirm') {
      if (!CONFIRMABLE.includes(record.phase)) {
        return { ok: false, code: 'PHASE_CONFLICT', message: '当前阶段不可确认: ' + record.phase };
      }
      if (Number.isInteger(blueprintVersion) && blueprintVersion !== record.blueprintVersion) {
        return { ok: false, code: 'BLUEPRINT_VERSION_CONFLICT', message: '确认的蓝图版本不是当前版本', data: { blueprintVersion: record.blueprintVersion } };
      }
      const now = Date.now();
      const next = {
        ...record,
        revision: record.revision + 1,
        phase: 'researching',
        approval: {
          blueprintVersion: record.blueprintVersion,
          source: 'teacher_ui',
          requestId,
          confirmedAt: now
        },
        updatedAt: now,
        history: [...record.history, pointerRecord({ revision: record.revision + 1, phase: 'researching' }, 'teacher-confirmed', now)]
      };
      writeTask(root, next);
      writeReceipt(root, taskId, requestId, { requestId, payloadHash: payloadHash(payload), result: { taskId, revision: next.revision, phase: next.phase, blueprintVersion: next.blueprintVersion }, at: now });
      return { ok: true, data: { taskId, revision: next.revision, phase: next.phase, blueprintVersion: next.blueprintVersion } };
    }
    if (action === 'revise') {
      if (!['awaiting_confirmation', 'researching'].includes(record.phase)) {
        return { ok: false, code: 'PHASE_CONFLICT', message: '当前阶段不可修改: ' + record.phase };
      }
      if (!text(feedback, 400)) return { ok: false, code: 'FEEDBACK_REQUIRED', message: '修改意见不能为空' };
      const now = Date.now();
      const next = {
        ...record,
        revision: record.revision + 1,
        phase: 'planning',
        approval: null,
        revisionNotes: [...record.revisionNotes, { at: now, feedback: text(feedback, 400), by: 'teacher_ui' }].slice(-20),
        updatedAt: now,
        history: [...record.history, pointerRecord({ revision: record.revision + 1, phase: 'planning' }, 'teacher-revise', now)]
      };
      writeTask(root, next);
      writeReceipt(root, taskId, requestId, { requestId, payloadHash: payloadHash(payload), result: { taskId, revision: next.revision, phase: next.phase, blueprintVersion: next.blueprintVersion, redraft: true }, at: now });
      return { ok: true, data: { taskId, revision: next.revision, phase: next.phase, blueprintVersion: next.blueprintVersion, redraft: true } };
    }
    if (action === 'cancel') {
      if (record.phase === 'cancelled') return { ok: true, data: { taskId, revision: record.revision, phase: 'cancelled', blueprintVersion: record.blueprintVersion } };
      const now = Date.now();
      const next = {
        ...record,
        revision: record.revision + 1,
        phase: 'cancelled',
        updatedAt: now,
        history: [...record.history, pointerRecord({ revision: record.revision + 1, phase: 'cancelled' }, 'teacher-cancelled', now)]
      };
      writeTask(root, next);
      writeReceipt(root, taskId, requestId, { requestId, payloadHash: payloadHash(payload), result: { taskId, revision: next.revision, phase: next.phase, blueprintVersion: next.blueprintVersion }, at: now });
      return { ok: true, data: { taskId, revision: next.revision, phase: next.phase, blueprintVersion: next.blueprintVersion } };
    }
    if (action === 'resume') {
      if (!['cancelled', 'planning', 'awaiting_confirmation', 'awaiting_evidence_decision'].includes(record.phase)) {
        return { ok: false, code: 'PHASE_CONFLICT', message: '当前阶段不可恢复: ' + record.phase };
      }
      const now = Date.now();
      const phase = record.phase === 'awaiting_evidence_decision'
        ? 'researching'
        : (record.blueprint ? 'awaiting_confirmation' : 'planning');
      const next = {
        ...record,
        revision: record.revision + 1,
        phase,
        updatedAt: now,
        history: [...record.history, pointerRecord({ revision: record.revision + 1, phase }, 'teacher-resume', now)]
      };
      writeTask(root, next);
      writeReceipt(root, taskId, requestId, { requestId, payloadHash: payloadHash(payload), result: { taskId, revision: next.revision, phase, blueprintVersion: next.blueprintVersion }, at: now });
      return { ok: true, data: { taskId, revision: next.revision, phase, blueprintVersion: next.blueprintVersion } };
    }
    if (action === 'evidence_decision') {
      if (record.phase !== 'awaiting_evidence_decision') {
        return { ok: false, code: 'PHASE_CONFLICT', message: '当前阶段无需证据决策: ' + record.phase };
      }
      const decision = String(feedback || '').trim();
      const now = Date.now();
      let phase = 'researching';
      let approval = record.approval;
      if (decision.startsWith('supplement')) phase = 'drafting';
      else if (decision.startsWith('replan')) { phase = 'planning'; approval = null; }
      else phase = 'researching';
      const next = {
        ...record,
        revision: record.revision + 1,
        phase,
        approval,
        unresolvedGaps: phase === 'drafting' ? [] : (record.unresolvedGaps || []),
        revisionNotes: decision ? [...(record.revisionNotes || []), { at: now, feedback: decision }] : (record.revisionNotes || []),
        updatedAt: now,
        history: [...record.history, pointerRecord({ revision: record.revision + 1, phase }, 'teacher-evidence-decision:' + (decision || 'retry'), now)]
      };
      writeTask(root, next);
      const result = { taskId, revision: next.revision, phase, blueprintVersion: next.blueprintVersion, decision: decision || 'retry' };
      writeReceipt(root, taskId, requestId, { requestId, payloadHash: payloadHash(payload), result, at: now });
      return { ok: true, data: result };
    }
    return { ok: false, code: 'ACTION_UNKNOWN', message: '未知动作: ' + String(action) };
  });
}

export function applyResearchOutcome(root, taskId, { blueprintVersion, evidenceRefs, unresolvedGaps, ledgerPath, requestId }) {
  return withTaskLock(assertTaskId(taskId), async () => {
    const record = readTask(root, taskId);
    if (!record) return { ok: false, code: 'TASK_NOT_FOUND', message: '任务不存在: ' + taskId };
    if (record.phase === 'cancelled') return { ok: false, code: 'TASK_CANCELLED', message: '任务已取消' };
    if (Number.isInteger(blueprintVersion) && blueprintVersion !== record.blueprintVersion) {
      return { ok: false, code: 'STALE_BLUEPRINT_VERSION', message: '蓝图版本已变化' };
    }
    const now = Date.now();
    const hasUnresolved = Array.isArray(unresolvedGaps) && unresolvedGaps.length > 0;
    const nextPhase = hasUnresolved ? 'awaiting_evidence_decision' : 'drafting';
    const next = {
      ...record,
      revision: record.revision + 1,
      phase: nextPhase,
      evidenceRefs: Array.isArray(evidenceRefs) ? evidenceRefs : (record.evidenceRefs || []),
      unresolvedGaps: hasUnresolved ? unresolvedGaps : [],
      evidenceLedgerPath: ledgerPath || record.evidenceLedgerPath || null,
      updatedAt: now,
      lastRequestId: requestId || null,
      history: [...record.history, pointerRecord({ revision: record.revision + 1, phase: nextPhase }, hasUnresolved ? 'research-blocked' : 'research-completed', now)]
    };
    writeTask(root, next);
    return { ok: true, data: next };
  });
}

export function applyBuildOutcome(root, taskId, { blueprintVersion, ok, delivery, draftRef, errors, requestId }) {
  return withTaskLock(assertTaskId(taskId), async () => {
    const record = readTask(root, taskId);
    if (!record) return { ok: false, code: 'TASK_NOT_FOUND', message: '任务不存在: ' + taskId };
    if (record.phase === 'cancelled') return { ok: false, code: 'TASK_CANCELLED', message: '任务已取消' };
    if (Number.isInteger(blueprintVersion) && blueprintVersion !== record.blueprintVersion) {
      return { ok: false, code: 'STALE_BLUEPRINT_VERSION', message: '蓝图版本已变化' };
    }
    const now = Date.now();
    const nextPhase = ok ? 'delivered' : 'drafting';
    const next = {
      ...record,
      revision: record.revision + 1,
      phase: nextPhase,
      draftRef: draftRef || record.draftRef || null,
      // 失败时严格保留既有 currentDelivery，确保旧成品仍可打开
      currentDelivery: ok ? delivery : record.currentDelivery,
      lastBuildErrors: ok ? [] : (Array.isArray(errors) ? errors : []),
      updatedAt: now,
      lastRequestId: requestId || null,
      history: [...record.history, pointerRecord({ revision: record.revision + 1, phase: nextPhase }, ok ? 'build-delivered' : 'build-failed', now)]
    };
    writeTask(root, next);
    return { ok: true, data: next };
  });
}

export function taskCard(record) {
  if (!record) return null;
  return toLosslessJson({
    schemaVersion: record.schemaVersion,
    taskId: record.taskId,
    sessionId: record.sessionId,
    sourceTurn: record.sourceTurn ?? null,
    revision: record.revision,
    phase: record.phase,
    blueprintVersion: record.blueprintVersion,
    brief: record.brief,
    basisRef: record.basisRef,
    blueprint: record.blueprint,
    approval: record.approval,
    evidenceRefs: record.evidenceRefs || [],
    unresolvedGaps: record.unresolvedGaps || [],
    evidenceLedgerPath: record.evidenceLedgerPath || null,
    draftRef: record.draftRef || null,
    currentDelivery: record.currentDelivery || null,
    updatedAt: record.updatedAt
  });
}

export function scanTaskIds(root) {
  if (!existsSync(root)) return [];
  return readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && ID_RE.test(entry.name) && existsSync(join(root, entry.name, 'task.json')))
    .map((entry) => entry.name)
    .sort();
}
