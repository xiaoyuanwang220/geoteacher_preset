// T0 行为与契约测试：课程任务持久层、结构化蓝图校验、教师动作版本语义、
// 构思隔离工具锁（含晚注册工具与执行拒绝）。真实宿主/模型验收见 docs/engineering/T0-真实交互入口验证记录.md。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  applyBriefUpdate,
  applyDraft,
  applyTeacherAction,
  buildBlueprintSeed,
  createTaskRecord,
  isExplicitDirectAuthorization,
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
import { persistBasisSnapshot, resolveLessonBasis } from '../packages/geospark-ai-lesson/plugins/lesson-basis/index.js';
import { deduplicateEvidenceCards, runLessonResearch } from '../packages/geospark-ai-lesson/plugins/lesson-research/index.js';
import { checkLessonStructuralCrossChecks, runLessonBuild } from '../packages/geospark-ai-lesson/plugins/lesson-build/index.js';
import { applyTargetedRevision, indexLessonTargets, projectStableIdsToHtml } from '../packages/geospark-ai-lesson/plugins/lesson-revise/index.js';
import { buildDrafterPrompt, createAwaitingBlueprintGuard, DRAFTER_PRESET_ID, extractJsonObject, newTaskId, PLANNER_PRESET_ID, textOfBlocks } from '../packages/geospark-ai-lesson/plugins/lesson-controller/index.js';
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

test('工作台蓝图卡片（client.js）：conversation.chat.turnTail 注入 sessionId 并兼容 TurnLocation 对象 turn.turn', async () => {
  const clientCode = readFileSync(new URL('../packages/geospark-ai-lesson/client.js', import.meta.url), 'utf8');
  let loadedModule = null;
  const mockWindow = {
    __ModuleLoader__: {
      load(def) { loadedModule = def; }
    }
  };
  new Function('window', clientCode)(mockWindow);
  assert.equal(loadedModule && loadedModule.id, 'geospark-ai-lesson');

  const states = [];
  const effects = [];
  const mockReact = {
    createElement(type, props, ...children) { return { type, props: props || {}, children }; },
    useState(initial) {
      const idx = states.length;
      states.push(initial);
      return [states[idx], (val) => { states[idx] = val; }];
    },
    useCallback(fn) { return fn; },
    useEffect(fn) { effects.push(fn); }
  };

  const plugin = loadedModule.factory((name) => {
    assert.equal(name, 'react');
    return mockReact;
  });

  let registered = null;
  const mockCtx = {
    effect(fn) { fn(); },
    slots: {
      inject(_name, cb) { return cb(); },
      register(meta, Component) {
        registered = { meta, Component };
        return () => {};
      }
    }
  };
  plugin.apply(mockCtx);
  assert.ok(registered, '应注册 conversation.chat.turnTail 槽位');
  assert.equal(registered.meta.name, 'conversation.chat.turnTail');
  assert.equal(typeof registered.meta.inject, 'function', '必须通过 inject(sessionId) 注入 sessionId');
  assert.deepEqual(registered.meta.inject('sess-demo-1'), { sessionId: 'sess-demo-1' });

  const seed = buildBlueprintSeed(BRIEF);
  const fetchedUrls = [];
  const prevFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    fetchedUrls.push(String(url));
    return {
      ok: true,
      json: async () => ({
        ok: true,
        data: {
          taskId: 'lesson-demo-1',
          sessionId: 'sess-demo-1',
          sourceTurn: 1,
          phase: 'awaiting_confirmation',
          revision: 2,
          blueprintVersion: 1,
          brief: BRIEF,
          blueprint: seed
        }
      })
    };
  };
  try {
    const props = {
      ...registered.meta.inject('sess-demo-1'),
      turn: { turn: 1, key: 'turn-1' },
      seq: 36,
      useProjection: () => 'geo-lesson-planner'
    };
    // 首次渲染触发 useEffect 拉取任务
    registered.Component(props);
    assert.equal(effects.length, 1);
    const cleanup = effects[0]();
    await new Promise((r) => setTimeout(r, 10));
    if (typeof cleanup === 'function') cleanup();

    assert.equal(fetchedUrls.length, 1);
    assert.equal(fetchedUrls[0], '/geo/lesson/task?sessionId=sess-demo-1');
    assert.equal(states[0].taskId, 'lesson-demo-1');

    // 带已加载的 task 重新渲染，传入 TurnLocation 对象 { turn: 1 } 应正常产出蓝图卡片节点
    let cursor = 0;
    mockReact.useState = () => {
      const idx = cursor++;
      return [states[idx], (val) => { states[idx] = val; }];
    };
    const rendered = registered.Component(props);
    assert.ok(rendered && rendered.props && rendered.props['data-geo-lesson-card'] === 'card',
      '传入 TurnLocation 对象 { turn: 1 } 时应正确渲染蓝图卡片');
  } finally {
    globalThis.fetch = prevFetch;
  }
});

test('统一入口动态工具护栏：蓝图待确认期拦截写成品工具，确认/取消/讲题会话放行', async () => {
  assert.equal(PLANNER_PRESET_ID, 'geo-teacher');
  assert.equal(DRAFTER_PRESET_ID, 'geo-solver-internal');

  const root = mkdtempSync(join(tmpdir(), 'geo-lesson-guard-'));
  try {
    const guard = createAwaitingBlueprintGuard(root);

    // 1. 普通讲题会话（无课程任务）放行
    assert.equal(guard({ name: 'write', agent: { session: { id: 'sess-explain' } } }), undefined);
    assert.equal(guard({ name: 'present', agent: { session: { id: 'sess-explain' } } }), undefined);

    // 2. 创建并落盘 awaiting_confirmation 蓝图任务
    const taskId = 'lesson-guard-1';
    const sessionId = 'sess-lesson-1';
    const seed = buildBlueprintSeed(BRIEF);
    const blueprint = {
      ...seed,
      rows: seed.rows.map((row) => ({ ...row, designIntent: '设计意图：驱动学生自主归纳机理。' })),
      openQuestions: ['确认教材主案例']
    };
    const created = createTaskRecord({ taskId, sessionId, brief: BRIEF, sourceTurn: 1 });
    writeTask(root, created);
    writeSessionPointer(root, sessionId, taskId);
    const drafted = await applyDraft(root, taskId, { blueprint, requestId: 'req-guard-draft' });
    assert.equal(drafted.ok, true);

    // 待确认期：拦截 write / edit / present，但不拦只读/讲题/课程工具
    assert.match(String(guard({ name: 'write', agent: { session: { id: sessionId } } })), /待教师确认的课程蓝图/);
    assert.match(String(guard({ name: 'present', agent: { session: { id: sessionId } } })), /待教师确认的课程蓝图/);
    assert.equal(guard({ name: 'read', agent: { session: { id: sessionId } } }), undefined);
    assert.equal(guard({ name: 'geo_solve', agent: { session: { id: sessionId } } }), undefined);
    assert.equal(guard({ name: 'geo_lesson_draft', agent: { session: { id: sessionId } } }), undefined);

    // 3. 教师确认后进入 researching：写工具放行
    await applyTeacherAction(root, {
      taskId,
      sessionId,
      requestId: 'req-guard-confirm',
      action: 'confirm',
      expectedRevision: 2,
      blueprintVersion: 1
    });
    assert.equal(guard({ name: 'write', agent: { session: { id: sessionId } } }), undefined);
    assert.equal(guard({ name: 'present', agent: { session: { id: sessionId } } }), undefined);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('T1 真依据切片（geo_lesson_basis）：命中课标四层/教材图号、处理多义 AMBIGUOUS_BASIS 与缺失 MISSING_BASIS', () => {
  const work = mkdtempSync(join(tmpdir(), 'geo-lesson-basis-'));
  try {
    const currRoot = join(work, 'curriculum');
    mkdirSync(currRoot, { recursive: true });
    writeFileSync(join(currRoot, '课标.md'), [
      '选择性必修2 区域发展',
      '2.6 以某生态脆弱区为例，说明该类地区存在的环境与发展问题，以及综合治理措施。',
      '教学提示',
      '结合区域图件对比自然背景与人类活动叠加过程。',
      '学业要求',
      '能综合分析区域生态退化成因并提出因地制宜的治理措施。',
      '学业质量水平',
      '水平3：能够在复杂区域情境中辨析人地关系并论证治理方案。'
    ].join('\n'));
    writeFileSync(join(currRoot, '选必二.md'), [
      '# 第二章 资源、环境与区域发展',
      '# 第二节生态脆弱区的综合治理',
      '图2.8浑善达克沙地东部夏季草场',
      '一、生态脆弱区',
      '生态脆弱区是指生态系统抗干扰能力弱、易于退化且难以恢复的地区。'.repeat(4),
      '图2.10 我国南方喀斯特山区石漠化恶性循环',
      '二、北方农牧交错带的土地退化及原因',
      '气候干旱、降水变率大与过度开垦叠加导致土地退化。'.repeat(4)
    ].join('\n'));

    // 1. 正常命中与无损 JSON
    const hit = resolveLessonBasis({ topic: '生态脆弱区的综合治理' }, { curriculumRoot: currRoot });
    assert.equal(hit.ok, true);
    assert.equal(isLossless(hit), true);
    assert.equal(hit.data.moduleId, 'xb2');
    assert.equal(hit.data.standard.matchedCode, '2.6');
    assert.match(hit.data.standard.contentRequirement, /生态脆弱区/);
    assert.ok(hit.data.textbook.figures.length >= 2);
    assert.ok(hit.data.textbook.excerpt.includes('生态脆弱区'));

    // 2. 落盘 basisRef
    const basisRef = persistBasisSnapshot(work, hit.data);
    assert.equal(basisRef.standardCode, '2.6');
    assert.ok(basisRef.figureCount >= 2);

    // 3. 多义检测 AMBIGUOUS_BASIS（在必修一和选必一放入相近标题）
    writeFileSync(join(currRoot, '必修一.md'), '# 第一节水循环过程与意义\n' + '水循环联系四大圈层，维持全球水量平衡。'.repeat(8));
    writeFileSync(join(currRoot, '选必一.md'), '# 第一节陆地水体及其相互关系与水循环过程\n' + '陆地水体相互补给，参与海陆间水循环过程。'.repeat(8));
    const amb = resolveLessonBasis({ topic: '水循环过程' }, { curriculumRoot: currRoot });
    assert.equal(amb.ok, false);
    assert.equal(amb.code, 'AMBIGUOUS_BASIS');
    assert.ok(Array.isArray(amb.details.candidates) && amb.details.candidates.length >= 2);

    // 指定 module 消歧成功
    const disamb = resolveLessonBasis({ topic: '水循环过程', module: '必修一' }, { curriculumRoot: currRoot });
    assert.equal(disamb.ok, true);
    assert.equal(disamb.data.moduleId, 'bx1');

    // 4. 缺失检测 MISSING_BASIS
    const missing = resolveLessonBasis({ topic: '不存在的地理章节测试' }, { curriculumRoot: currRoot });
    assert.equal(missing.ok, false);
    assert.equal(missing.code, 'MISSING_BASIS');
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test('T1 授权与换案例状态机：“给我 Word”不授权跳过确认，显式授权推进；换案例递增版本并使旧确认返回 409', async () => {
  assert.equal(isExplicitDirectAuthorization('帮我设计这节课，保存为 Word'), false);
  assert.equal(isExplicitDirectAuthorization('直接深化教材情境即可'), false);
  assert.equal(isExplicitDirectAuthorization('跳过蓝图确认，直接生成整课'), true);

  const root = mkdtempSync(join(tmpdir(), 'geo-lesson-t1-flow-'));
  try {
    const taskId = 'lesson-t1-flow-1';
    const sessionId = 'sess-t1-1';
    const seed = buildBlueprintSeed(BRIEF);
    const blueprintV1 = {
      ...seed,
      rows: seed.rows.map((r) => ({ ...r, designIntent: '设计意图 v1：由真依据驱动。' })),
      openQuestions: ['确认教材图件版本']
    };
    writeTask(root, createTaskRecord({ taskId, sessionId, brief: BRIEF, sourceTurn: 1 }));
    writeSessionPointer(root, sessionId, taskId);

    // “给我 Word” 传入 directGenerateAuthorized=true 也不得越过确认
    const d1 = await applyDraft(root, taskId, {
      blueprint: blueprintV1,
      expectedRevision: 1,
      requestId: 'req-v1',
      directGenerateAuthorized: true,
      authorizationQuote: '帮我保存为 Word'
    });
    assert.equal(d1.ok, true);
    assert.equal(d1.data.phase, 'awaiting_confirmation');
    assert.equal(d1.data.approval, null);
    const v1Revision = d1.data.revision;

    // 换案例 → 清空旧确认 → 产出 v2
    await applyBriefUpdate(root, taskId, {
      brief: { caseDirection: '黄土高原淤地坝' },
      sourceTurn: 2,
      requestId: 'req-brief-v2'
    });
    const d2 = await applyDraft(root, taskId, {
      blueprint: { ...blueprintV1, mainCase: '黄土高原淤地坝' },
      requestId: 'req-v2'
    });
    assert.equal(d2.ok, true);
    assert.equal(d2.data.blueprintVersion, 2);
    assert.equal(d2.data.phase, 'awaiting_confirmation');

    // 双击旧 v1 确认 → 返回 STALE_REVISION，状态仍停留在 v2 待确认
    const stale = await applyTeacherAction(root, {
      taskId,
      sessionId,
      requestId: 'req-stale-v1',
      action: 'confirm',
      expectedRevision: v1Revision,
      blueprintVersion: 1
    });
    assert.equal(stale.ok, false);
    assert.equal(stale.code, 'STALE_REVISION');
    assert.equal(readTask(root, taskId).blueprintVersion, 2);
    assert.equal(readTask(root, taskId).phase, 'awaiting_confirmation');

    // 确认 v2 → 进入 researching
    const confirmed = await applyTeacherAction(root, {
      taskId,
      sessionId,
      requestId: 'req-confirm-v2',
      action: 'confirm',
      expectedRevision: d2.data.revision,
      blueprintVersion: 2
    });
    assert.equal(confirmed.ok, true);
    assert.equal(readTask(root, taskId).phase, 'researching');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('T2 隔离调研（geo_lesson_research）：零搜索、网页去重落盘、缺材料暂停决策与旧版结果丢弃', async () => {
  const root = mkdtempSync(join(tmpdir(), 'geo-lesson-t2-research-'));
  try {
    const taskId = 'lesson-t2-res-1';
    const sessionId = 'sess-t2-1';
    const seed = buildBlueprintSeed(BRIEF);
    const bp = {
      ...seed,
      rows: seed.rows.map((r) => ({ ...r, designIntent: '设计意图：T2 调研验证。' })),
      openQuestions: ['核实黑河流域植被数据']
    };
    writeTask(root, createTaskRecord({ taskId, sessionId, brief: BRIEF, sourceTurn: 1 }));
    writeSessionPointer(root, sessionId, taskId);
    const drafted = await applyDraft(root, taskId, { blueprint: bp, requestId: 'req-t2-d1' });
    const confirmed = await applyTeacherAction(root, {
      taskId, sessionId, requestId: 'req-t2-c1', action: 'confirm',
      expectedRevision: drafted.data.revision, blueprintVersion: 1
    });
    assert.equal(confirmed.ok, true);

    // 1. 零搜索（gaps=[]）直接进入 drafting
    const zero = await runLessonResearch({ root, taskId, blueprintVersion: 1, gaps: [] });
    assert.equal(zero.ok, true);
    assert.equal(zero.data.zeroSearch, true);
    assert.equal(zero.data.phase, 'drafting');

    // 2. 证据去重校验
    const dedup = deduplicateEvidenceCards([
      { gapId: 'g1', url: 'https://www.gov.cn/a', title: 'A', excerpt: 'e1' },
      { gapId: 'g1', url: 'https://www.gov.cn/a', title: 'A', excerpt: 'e1-dup' }
    ]);
    assert.equal(dedup.length, 1);

    // 3. 缺材料失败 → 进入 awaiting_evidence_decision，写护栏拦截；教师选 supplement 后进入 drafting
    const failFetch = async () => ({ status: 403, headers: new Map(), text: async () => 'Forbidden' });
    const blocked = await runLessonResearch({
      root, taskId, blueprintVersion: 1,
      gaps: [{ gapId: 'g-veg', question: '黑河两期植被遥感数据', urls: ['https://www.gov.cn/blocked'], required: true }],
      fetchImpl: failFetch,
      cacheDir: join(root, 'web-cache')
    });
    assert.equal(blocked.ok, true);
    assert.equal(blocked.data.phase, 'awaiting_evidence_decision');
    assert.equal(blocked.data.unresolvedGaps.length, 1);

    const guard = createAwaitingBlueprintGuard(root);
    assert.match(String(guard({ name: 'write', agent: { session: { id: sessionId } } })), /关键证据缺口/);

    const decided = await applyTeacherAction(root, {
      taskId, sessionId, requestId: 'req-ev-dec', action: 'evidence_decision',
      expectedRevision: readTask(root, taskId).revision, feedback: 'supplement'
    });
    assert.equal(decided.ok, true);
    assert.equal(readTask(root, taskId).phase, 'drafting');

    // 4. 旧版 blueprintVersion 晚到被拒绝
    const staleRes = await runLessonResearch({ root, taskId, blueprintVersion: 99, gaps: [] });
    assert.equal(staleRes.ok, false);
    assert.equal(staleRes.code, 'STALE_BLUEPRINT_VERSION');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('T2/T3 构建与定点修订：图件留白拦截泄露、HTML 稳定 ID 投影、定点修订不碰其他环节且保留旧交付', async () => {
  const root = mkdtempSync(join(tmpdir(), 'geo-lesson-t3-revise-'));
  try {
    // 1. 图件留白一致性检查（学生版要求补箭头但 diagram 无 role:"blank" → 拦截）
    const leakyJson = {
      meta: { title: '生态脆弱区的综合治理' },
      documents: {
        student_worksheet: {
          audience: 'student',
          sections: [{
            stepId: 'mechanism-build',
            title: '探究机理链',
            task: '请结合材料补箭头完成退化因果循环链',
            diagram: {
              type: 'diagram',
              diagramId: 'diag-cycle-1',
              title: '退化循环图',
              nodes: [{ id: 'n1', label: '过垦' }, { id: 'n2', label: '水土流失' }],
              edges: [{ from: 'n1', to: 'n2' }]
            }
          }, {
            stepId: 'situation-entry',
            title: '走进脆弱区',
            task: '读图指出位置范围'
          }]
        }
      }
    };
    const leakyCheck = checkLessonStructuralCrossChecks(leakyJson);
    assert.equal(leakyCheck.ok, false);
    assert.match(leakyCheck.issues[0], /role="blank"/);

    // 2. HTML 稳定 ID 投影
    const rawHtml = '<section><h2>探究机理链</h2><figure><figcaption>退化循环图</figcaption></figure></section>';
    const projected = projectStableIdsToHtml(rawHtml, leakyJson);
    assert.match(projected, /data-geo-step-id="mechanism-build"/);
    assert.match(projected, /data-geo-diagram-id="diag-cycle-1"/);

    // 3. 定点修订：仅改 mechanism-build，不碰 situation-entry；基版过期返回 STALE_BLUEPRINT_VERSION
    const taskId = 'lesson-t3-1';
    const sessionId = 'sess-t3-1';
    const draftFile = join(root, 'lesson.json');
    writeFileSync(draftFile, JSON.stringify(leakyJson, null, 2));

    const seed = buildBlueprintSeed(BRIEF);
    const bp = {
      ...seed,
      rows: seed.rows.map((r) => ({ ...r, designIntent: '设计意图：T3 定点修订。' })),
      openQuestions: ['确认图件留白']
    };
    const rec = createTaskRecord({ taskId, sessionId, brief: BRIEF, sourceTurn: 1 });
    rec.currentDelivery = { blueprintVersion: 1, format: 'html', files: [{ name: 'old.html', bytes: 100 }] };
    writeTask(root, rec);
    writeSessionPointer(root, sessionId, taskId);
    const d1 = await applyDraft(root, taskId, { blueprint: bp, requestId: 'req-t3-d1' });
    await applyTeacherAction(root, {
      taskId, sessionId, requestId: 'req-t3-c1', action: 'confirm',
      expectedRevision: d1.data.revision, blueprintVersion: 1
    });

    // 留白预检失败时，build 拒绝交付并保留旧 currentDelivery
    const badBuild = await runLessonBuild({ root, taskId, lessonJsonPath: draftFile, format: 'html' });
    assert.equal(badBuild.ok, false);
    assert.equal(badBuild.code, 'BUILD_PRECHECK_FAILED');
    assert.equal(readTask(root, taskId).currentDelivery.files[0].name, 'old.html', '失败必须保留旧交付');

    // 基版过期返回 STALE_BLUEPRINT_VERSION
    const staleRev = await applyTargetedRevision({ root, taskId, baseVersion: 99, stepId: 'mechanism-build', lessonJsonPath: draftFile });
    assert.equal(staleRev.ok, false);
    assert.equal(staleRev.code, 'STALE_BLUEPRINT_VERSION');

    // 定点修订 diagramId 补上 role:"blank"，不改动 situation-entry
    const revOk = await applyTargetedRevision({
      root, taskId, baseVersion: 1, diagramId: 'diag-cycle-1',
      feedback: '给学生版图件补留白节点',
      patch: { nodes: [{ id: 'n1', label: '过垦' }, { id: 'n2', label: '？', role: 'blank' }] },
      lessonJsonPath: draftFile
    });
    assert.equal(revOk.ok, true);
    assert.equal(revOk.data.patchedCount, 1);
    const updatedJson = JSON.parse(readFileSync(draftFile, 'utf8'));
    assert.equal(updatedJson.documents.student_worksheet.sections[1].task, '读图指出位置范围', '未选中环节不得被修改');
    assert.equal(checkLessonStructuralCrossChecks(updatedJson).ok, true, '补上 blank 后交叉检查通过');
    assert.ok(indexLessonTargets(updatedJson).steps.length === 2);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
