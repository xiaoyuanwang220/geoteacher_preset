// T0 行为与契约测试：课程任务持久层、结构化蓝图校验、教师动作版本语义、
// 构思隔离工具锁（含晚注册工具与执行拒绝）。真实宿主/模型验收见 docs/engineering/T0-真实交互入口验证记录.md。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  applyDraft,
  applyTeacherAction,
  buildBlueprintSeed,
  createTaskRecord,
  isLossless,
  normalizeBrief,
  readTask,
  scanTaskIds,
  taskCard,
  taskForSession,
  toLosslessJson,
  validateBlueprint,
  withTaskLock,
  writeFileAtomic,
  writeSessionPointer,
  writeTask
} from '../packages/geospark-ai-lesson/plugins/lesson-task-store.js';
import { buildDrafterPrompt, extractJsonObject, newTaskId, textOfBlocks } from '../packages/geospark-ai-lesson/plugins/lesson-controller/index.js';
import { createToolLock, readDrafterPersona, PERSONA_PATH } from '../packages/geospark-ai-lesson/plugins/lesson-drafter-isolation/index.js';

const BRIEF = {
  topic: '生态脆弱区的综合治理',
  caseDirection: '以河西走廊荒漠化治理为主案例，对比两期植被图',
  grade: '高二',
  duration: '45分钟',
  outputFormat: 'docx',
  scope: '本课时主干，不展开区域地理全部内容'
};

const FENCE = String.fromCharCode(96).repeat(3);

function tempRoot() {
  return mkdtempSync(join(tmpdir(), 'geo-lesson-test-'));
}

function seedWithIntents() {
  const seed = buildBlueprintSeed(BRIEF);
  return {
    ...seed,
    source: 'drafter',
    rows: seed.rows.map((row, index) => ({
      ...row,
      designIntent: '第 ' + (index + 1) + ' 环节的设计决策：让学生从证据差异中自己推出机理，而不是先给结论。',
      openQuestions: index === 1 ? ['两期植被图年份与范围是否可直接对照？'] : []
    })),
    openQuestions: ['两期土地利用图的分类口径是否一致？', '是否需要补充当地降水/风蚀实测数据？']
  };
}

test('简报校验：案例方向可省略（教师没思路/深化课本情境）；非法年级或课时仍拒绝', () => {
  assert.deepEqual(normalizeBrief(BRIEF).issues, []);
  const noCase = normalizeBrief({ topic: '生态脆弱区的综合治理', grade: '高二', duration: '45分钟' });
  assert.deepEqual(noCase.issues, [], '教师没有思路时不应强迫其选择案例');
  assert.equal(noCase.brief.caseDirection, '');
  const bad = normalizeBrief({ topic: '一', grade: '初三', duration: '40分钟', caseDirection: '' });
  assert.equal(bad.issues.length, 3);
  assert.equal(normalizeBrief({ ...BRIEF, outputFormat: '' }).brief.outputFormat, 'docx');
});

test('固定蓝图种子：前四列沿用 lesson_map、末列为图件活动产出；无案例方向时回落教材主线', () => {
  const noCaseSeed = buildBlueprintSeed({ ...BRIEF, caseDirection: '' });
  assert.match(noCaseSeed.mainCase, /教材本节主线/);
  assert.doesNotMatch(noCaseSeed.mainCase, /河西走廊/);
  const seed = buildBlueprintSeed(BRIEF);
  assert.equal(seed.rows.length, 4);
  for (const row of seed.rows) {
    for (const key of ['stepId', 'stage', 'questions', 'content', 'competencies', 'artifacts']) assert.ok(row[key], key);
  }
  assert.match(seed.mainCase, /河西走廊/);
  assert.ok(seed.rows.some((row) => row.artifacts.includes('箭头')));
});

test('结构化蓝图校验：正例通过；缺列/未知字段/重复 ID/嵌入成品被拒绝', () => {
  assert.equal(validateBlueprint(seedWithIntents()).ok, true);

  const missing = seedWithIntents();
  delete missing.rows[0].competencies;
  const r1 = validateBlueprint(missing);
  assert.equal(r1.ok, false);
  assert.ok(r1.issues.some((issue) => issue.includes('competencies')));

  const unknown = seedWithIntents();
  unknown.rows[1].extraField = '不该出现';
  assert.ok(validateBlueprint(unknown).issues.some((issue) => issue.includes('未知字段')));

  const duplicate = seedWithIntents();
  duplicate.rows[2].stepId = duplicate.rows[0].stepId;
  assert.ok(validateBlueprint(duplicate).issues.some((issue) => issue.includes('stepId 重复')));

  const embedded = seedWithIntents();
  embedded.rows[0].questions = '## 教学过程\n师生问答全文……';
  assert.ok(validateBlueprint(embedded).issues.some((issue) => issue.includes('完整成品')));

  const noIntent = seedWithIntents();
  noIntent.rows[0].designIntent = '';
  assert.ok(validateBlueprint(noIntent).issues.some((issue) => issue.includes('designIntent')));
});

test('任务记录：创建、原子写、会话指针与按会话恢复', () => {
  const root = tempRoot();
  try {
    const taskId = newTaskId(1000);
    const record = createTaskRecord({ taskId, sessionId: 'session-abc', brief: BRIEF, sourceTurn: 3 });
    assert.equal(record.phase, 'planning');
    assert.equal(record.revision, 1);
    assert.equal(record.sourceTurn, 3);
    writeTask(root, record);
    writeSessionPointer(root, 'session-abc', taskId);
    assert.deepEqual(scanTaskIds(root), [taskId]);
    assert.equal(taskForSession(root, 'session-abc').taskId, taskId);

    const stray = readdirSync(join(root, taskId)).filter((name) => name.includes('.tmp'));
    assert.deepEqual(stray, []);
    const card = taskCard(readTask(root, taskId));
    assert.equal(isLossless(card), true);
    assert.equal(card.sourceTurn, 3, '卡片需要 sourceTurn 才能在对应回合内联渲染');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('原子写：同目录临时文件替换后不残留', () => {
  const root = tempRoot();
  try {
    const file = join(root, 'task.json');
    writeFileAtomic(file, { a: 1 });
    writeFileAtomic(file, { b: 2 });
    assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { b: 2 });
    assert.deepEqual(readdirSync(root).filter((name) => name.includes('.tmp')), []);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('蓝图提交：revision 与 blueprintVersion 递增，旧 revision 冲突', async () => {
  const root = tempRoot();
  try {
    const taskId = newTaskId(2000);
    writeTask(root, createTaskRecord({ taskId, sessionId: 'session-v', brief: BRIEF }));
    const results = await Promise.all([
      applyDraft(root, taskId, { blueprint: seedWithIntents(), expectedRevision: 1, requestId: 'req-a' }),
      applyDraft(root, taskId, { blueprint: seedWithIntents(), expectedRevision: 1, requestId: 'req-b' })
    ]);
    const won = results.filter((r) => r.ok === true);
    const lost = results.filter((r) => r.ok === false);
    assert.equal(won.length, 1);
    assert.equal(lost.length, 1);
    assert.equal(lost[0].code, 'STALE_REVISION');
    const record = readTask(root, taskId);
    assert.equal(record.revision, 2);
    assert.equal(record.blueprintVersion, 1);
    assert.equal(record.phase, 'awaiting_confirmation');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('教师动作：确认写 approval 并进入 researching；requestId 幂等/冲突；旧版本冲突', async () => {
  const root = tempRoot();
  try {
    const taskId = newTaskId(3000);
    writeTask(root, createTaskRecord({ taskId, sessionId: 'session-t', brief: BRIEF }));
    await applyDraft(root, taskId, { blueprint: seedWithIntents(), expectedRevision: 1, requestId: 'draft-1' });
    const record = readTask(root, taskId);

    const confirmed = await applyTeacherAction(root, {
      taskId, sessionId: 'session-t', requestId: 'ui-confirm-1', expectedRevision: record.revision,
      action: 'confirm', blueprintVersion: record.blueprintVersion
    });
    assert.equal(confirmed.ok, true);
    assert.equal(confirmed.data.phase, 'researching');
    const after = readTask(root, taskId);
    assert.equal(after.approval.source, 'teacher_ui');
    assert.equal(after.approval.blueprintVersion, record.blueprintVersion);

    const replay = await applyTeacherAction(root, {
      taskId, sessionId: 'session-t', requestId: 'ui-confirm-1', expectedRevision: record.revision,
      action: 'confirm', blueprintVersion: record.blueprintVersion
    });
    assert.equal(replay.ok, true);
    assert.equal(replay.replayed, true);
    assert.equal(replay.data.revision, confirmed.data.revision);

    const conflict = await applyTeacherAction(root, {
      taskId, sessionId: 'session-t', requestId: 'ui-confirm-1', expectedRevision: record.revision,
      action: 'cancel'
    });
    assert.equal(conflict.ok, false);
    assert.equal(conflict.code, 'REQUEST_CONFLICT');

    const stale = await applyTeacherAction(root, {
      taskId, sessionId: 'session-t', requestId: 'ui-confirm-2', expectedRevision: record.revision,
      action: 'confirm', blueprintVersion: record.blueprintVersion
    });
    assert.equal(stale.ok, false);
    assert.equal(stale.code, 'STALE_REVISION');
    assert.equal(stale.data.revision, after.revision);

    const mismatch = await applyTeacherAction(root, {
      taskId, sessionId: 'session-other', requestId: 'ui-confirm-3', expectedRevision: after.revision, action: 'cancel'
    });
    assert.equal(mismatch.code, 'SESSION_MISMATCH');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('教师动作：修改意见清空旧确认、回到 planning 并标记重新构思', async () => {
  const root = tempRoot();
  try {
    const taskId = newTaskId(4000);
    writeTask(root, createTaskRecord({ taskId, sessionId: 'session-r', brief: BRIEF }));
    await applyDraft(root, taskId, { blueprint: seedWithIntents(), expectedRevision: 1, requestId: 'draft-1' });
    const before = readTask(root, taskId);
    const revised = await applyTeacherAction(root, {
      taskId, sessionId: 'session-r', requestId: 'ui-revise-1', expectedRevision: before.revision,
      action: 'revise', feedback: '主案例换成黄土高原淤地坝，第二节压缩到 12 分钟'
    });
    assert.equal(revised.ok, true);
    assert.equal(revised.data.phase, 'planning');
    assert.equal(revised.data.redraft, true);
    const after = readTask(root, taskId);
    assert.equal(after.approval, null);
    assert.equal(after.revisionNotes.length, 1);
    assert.match(after.revisionNotes[0].feedback, /黄土高原/);

    const confirmed = await applyTeacherAction(root, {
      taskId, sessionId: 'session-r', requestId: 'ui-confirm-9', expectedRevision: after.revision,
      action: 'confirm', blueprintVersion: after.blueprintVersion
    });
    assert.equal(confirmed.ok, false);
    assert.equal(confirmed.code, 'PHASE_CONFLICT');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('锁串行：同一 taskId 的修改按提交顺序生效', async () => {
  const order = [];
  await Promise.all([
    withTaskLock('t-lock', async () => { await new Promise((r) => setTimeout(r, 20)); order.push('a'); }),
    withTaskLock('t-lock', async () => { order.push('b'); })
  ]);
  assert.deepEqual(order, ['a', 'b']);
});

test('无损 JSON：undefined 键被剔除、非有限数字被拒绝', () => {
  assert.equal(isLossless({ a: 1, b: [{ c: 'x' }] }), true);
  assert.equal(isLossless({ a: undefined }), false);
  assert.deepEqual(toLosslessJson({ a: undefined, b: 1 }), { b: 1 });
  assert.throws(() => toLosslessJson({ n: NaN }), /非法数字/);
});

test('构思结果解析：容忍代码围栏与前后说明，抽取第一个平衡 JSON', () => {
  const want = { version: 1, rows: [{ stepId: 'a' }] };
  assert.deepEqual(extractJsonObject('说明\n' + FENCE + 'json\n' + JSON.stringify(want) + '\n' + FENCE + '\n结束'), want);
  assert.deepEqual(extractJsonObject('前缀 {"a":"}"} 后缀'), { a: '}' });
  assert.equal(extractJsonObject('没有 JSON'), null);
  assert.equal(extractJsonObject('{未闭合'), null);
  assert.equal(textOfBlocks([{ type: 'text', text: 'x' }, { type: 'image' }]), 'x');
});

test('构思提示：纯 JSON 输出约束、固定骨架与修复反馈都在提示内', () => {
  const seed = buildBlueprintSeed(BRIEF);
  const prompt = buildDrafterPrompt(BRIEF, seed, { repairIssues: ['rows[0].content 不能为空'] });
  assert.match(prompt, /只输出一个 JSON 对象/);
  assert.match(prompt, /不要写活动步骤/);
  assert.match(prompt, /rows\[0\]\.content 不能为空/);
  assert.match(prompt, /生态脆弱区/);
  assert.ok(prompt.includes(seed.rows[0].stepId));
});

test('构思 persona：唯一来源可读、无模板变量、含输出 JSON 约束', () => {
  const persona = readDrafterPersona();
  assert.equal(persona.source, 'file');
  assert.ok([...persona.text].length > 300);
  assert.equal(/\{\{[^}]*\}\}/.test(persona.text), false);
  assert.match(persona.text, /JSON/);
  assert.ok(PERSONA_PATH.endsWith('persona.md'));
});

function fakeTools(initialNames) {
  const schemas = initialNames.map((name) => ({ name }));
  const restrictions = [];
  const guards = [];
  return {
    schemas: () => schemas,
    registerSchema(name) { schemas.push({ name }); },
    restrict: (spec) => { restrictions.push(spec); return () => {}; },
    guard: (fn) => { guards.push(fn); return () => {}; },
    restrictions,
    guards
  };
}

test('构思隔离：隐藏继承工具、覆盖晚注册工具、guard 执行期拒绝、restrict 失败即 fail-closed', () => {
  const inherited = ['shell', 'write_file', 'edit_file', 'web_search', 'web_fetch', 'subagent', 'present', 'todo_write', 'read_file', 'apply_patch', 'run_code'];
  const tools = fakeTools(inherited);
  const ctx = { effect(cb) { return cb(); } };
  const lock = createToolLock({ tools, ctx });
  assert.equal(lock.state.restricted, true);
  assert.equal(lock.state.guardRegistered, true);

  const firstDeny = tools.restrictions[0].deny;
  assert.ok(firstDeny.includes('shell') && firstDeny.includes('web_fetch') && firstDeny.includes('subagent') && firstDeny.includes('present'));
  assert.equal(firstDeny.includes('run_code'), false, 'PTC 传输名不应被 deny');

  tools.registerSchema('late_search_tool');
  tools.registerSchema('late_delivery_tool');
  lock.denyVisibleTools('延时复查');
  const lateDeny = tools.restrictions[tools.restrictions.length - 1].deny;
  assert.deepEqual(lateDeny, ['late_search_tool', 'late_delivery_tool']);

  const guard = tools.guards[0];
  assert.match(guard({ name: 'late_search_tool' }), /不开放工具/);
  assert.match(guard({ name: 'shell' }), /不开放工具/);

  const failing = {
    schemas: () => [{ name: 'shell' }],
    restrict: () => { throw new Error('scope unavailable'); },
    guard: () => { throw new Error('should not register'); }
  };
  assert.throws(() => createToolLock({ tools: failing, ctx }), /课程构思子会话不可用/);
});
