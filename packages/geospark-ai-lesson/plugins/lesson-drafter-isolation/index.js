// 构思隔离子会话的 preset 插件（内部预设 geo-lesson-drafter-internal 唯一插件行）。
//
// 为什么需要它：agent preset 只决定「本 preset 注册哪些工具」，宿主/全局注册的工具
// （shell、文件写、web、subagent、present 等）仍会被子 agent 继承。课程构思只允许
// 拿到教师简报与固定骨架，因此这里在 preset 作用域内：
//   1) restrict：把当前已知的继承工具全部隐藏；
//   2) guard：本 preset 下任何漏网的工具调用一律拒绝；
//   3) 延时复查：覆盖晚于本插件注册的宿主工具（session-search、后续扩展等）。
// persona 唯一来源：plugins/lesson-drafter-isolation/persona.md。
//
// 与讲题隔离（solver-isolation）保持同一套 fail-closed 纪律：restrict 失败即让
// preset 挂载失败，课程控制器据此报 LESSON_DRAFTER_UNAVAILABLE，绝不带着工具构思。

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
export const PERSONA_PATH = join(HERE, 'persona.md');
export const DRAFTER_PRESET_ID = 'geo-lesson-drafter-internal';
export const RESERVED_TOOL_NAMES = new Set(['run_code']);

export const FALLBACK_PERSONA = [
  '你是地理课程构思隔离子会话：只收到教师课程简报与固定五列骨架，产出一份教师可审议的结构化蓝图。',
  '不写教案正文/学案/逐字稿/预设作答，不虚构简报之外的数据，不调用任何工具。',
  '只输出一个 JSON 对象，字段包含 lessonBoundary、mainCase、coreMechanism、rows（含 designIntent 与 openQuestions）和 openQuestions。'
].join('\n');

function stripFrontmatter(text) {
  if (typeof text !== 'string') return '';
  const m = text.match(/^---\s*\r?\n[\s\S]*?\r?\n---\s*(?:\r?\n|$)/);
  return m ? text.slice(m[0].length) : text;
}

export function readDrafterPersona(file) {
  const target = file || PERSONA_PATH;
  try {
    const raw = readFileSync(target, 'utf8');
    const body = stripFrontmatter(raw).trim();
    if (body.length < 300) throw new Error('构思 persona 正文过短');
    if (/\{\{[^}]*\}\}/.test(body)) throw new Error('构思 persona 含模板变量 {{…}}，persona 渲染会失败');
    return { text: body, source: 'file' };
  } catch (error) {
    console.error('geo-lesson-drafter-isolation: 读取构思 persona 失败，使用内置兜底：', (error && error.message) || error);
    return { text: FALLBACK_PERSONA, source: 'fallback' };
  }
}

/**
 * 可测试的工具锁：返回一个 attach(tools) 执行隐藏与兜底拒绝。
 * 生产路径只由 apply 调用；单元测试用同一实现覆盖晚注册工具与执行拒绝。
 */
export function createToolLock({ tools, ctx, label = '课程构思' }) {
  const state = { denied: new Set(), restricted: false, failed: false, guardRegistered: false };
  function denyVisibleTools(reason) {
    let names = [];
    try {
      const schemas = typeof tools.schemas === 'function' ? tools.schemas() : [];
      names = (Array.isArray(schemas) ? schemas : [])
        .map((schema) => schema && schema.name)
        .filter((name) => typeof name === 'string' && name && !RESERVED_TOOL_NAMES.has(name) && !state.denied.has(name));
    } catch (error) {
      state.failed = true;
      console.error('geo-lesson-drafter-isolation: 读取工具清单失败：', (error && error.message) || error);
      return [];
    }
    if (names.length === 0) return [];
    try {
      ctx.effect(() => tools.restrict({ deny: names }));
      for (const name of names) state.denied.add(name);
      state.restricted = true;
      console.log('geo-lesson-drafter-isolation: 已隐藏 ' + names.length + ' 个继承工具（' + reason + '）：' + names.join('、'));
      return names;
    } catch (error) {
      state.failed = true;
      console.error('geo-lesson-drafter-isolation: 工具限制失败（构思子会话可能继承全局工具）：', (error && error.message) || error);
      return [];
    }
  }
  denyVisibleTools('启动时');
  if (state.failed) throw new Error('无法在 preset 作用域限制继承工具，课程构思子会话不可用');
  if (state.restricted) {
    try {
      ctx.effect(() => tools.guard(() => label + '子会话不开放工具：只依据简报与骨架输出结构化蓝图。'));
      state.guardRegistered = true;
    } catch (error) {
      console.error('geo-lesson-drafter-isolation: 工具兜底拒绝注册失败：', (error && error.message) || error);
    }
  }
  return { state, denyVisibleTools };
}

export default {
  name: 'geo-lesson-drafter-isolation',
  inject: ['tools', 'systemPrompt'],
  apply(ctx) {
    const tools = ctx.tools || (ctx.get && ctx.get('tools'));
    const systemPrompt = ctx.systemPrompt || (ctx.get && ctx.get('systemPrompt'));
    if (!tools || !systemPrompt) return;

    const persona = readDrafterPersona();
    if (typeof systemPrompt.section === 'function' && typeof systemPrompt.getSectionOrder === 'function') {
      ctx.effect(() => systemPrompt.section({
        name: 'deployment:persona-prefix',
        order: systemPrompt.getSectionOrder('DEPLOYMENT_PERSONA_PREFIX'),
        text: persona.text
      }));
    } else {
      console.error('geo-lesson-drafter-isolation: systemPrompt 缺少 section API，构思子会话将没有 persona');
    }
    if (persona.source === 'fallback') {
      console.error('geo-lesson-drafter-isolation: 构思 persona 使用内置兜底（persona.md 未读到）');
    }

    const lock = createToolLock({ tools, ctx, label: '课程构思' });
    if (typeof setTimeout === 'function') {
      const t1 = setTimeout(() => lock.denyVisibleTools('延时复查'), 4000);
      const t2 = setTimeout(() => lock.denyVisibleTools('延时复查'), 15000);
      if (t1 && typeof t1.unref === 'function') t1.unref();
      if (t2 && typeof t2.unref === 'function') t2.unref();
      ctx.effect(() => () => { clearTimeout(t1); clearTimeout(t2); });
    }
  }
};
