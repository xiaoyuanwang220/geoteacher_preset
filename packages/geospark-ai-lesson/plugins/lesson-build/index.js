// geospark-ai-lesson · 一步校验与渲染构建模块（T2：geo_lesson_build + T3 图件留白一致性检查）
//
// 职责：
//   1. 严格校验任务阶段、教师确认状态与蓝图版本；
//   2. 执行确定性结构交叉检查（含 T3 学生版图件留白/补箭头不泄答案检查）；
//   3. 通过 geospark-ai-host/runtime-config 定位内置 Python 3.12，参数数组串行调用：
//      (a) verify_rendered_outputs.py INPUT --precheck
//      (b) render_documents.py INPUT --format <fmt> --outdir <versionDir>
//      (c) verify_rendered_outputs.py INPUT --format <fmt> --outdir <versionDir> --metrics-json <path>
//   4. 任一步非零退出即中止交付、保留旧 currentDelivery、回退 drafting 并返回修复指针。

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  applyBuildOutcome,
  readTask,
  toLosslessJson
} from '../lesson-task-store.js';
import { projectStableIdsToHtml } from '../lesson-revise/index.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const MODULE_REQUIRE = createRequire(import.meta.url);

async function loadHostRuntime() {
  try {
    return await import('geospark-ai-host/runtime-config');
  } catch {
    const monorepo = join(HERE, '..', '..', '..', 'geospark-ai-host', 'lib', 'runtime-config.js');
    if (existsSync(monorepo)) {
      return await import(new URL('../../../geospark-ai-host/lib/runtime-config.js', import.meta.url).href);
    }
    return null;
  }
}

const hostRuntime = await loadHostRuntime();

export function resolveLessonScriptsDir(overrideDir) {
  if (overrideDir && existsSync(overrideDir)) return overrideDir;
  try {
    const presetPkg = MODULE_REQUIRE.resolve('geospark-ai-preset/package.json');
    const dir = join(dirname(presetPkg), 'skills', 'cn-high-school-geography-lesson-planning', 'scripts');
    if (existsSync(dir)) return dir;
  } catch { /* ignore */ }
  const monorepo = join(HERE, '..', '..', '..', '..', '.agent-presets', 'geo-teacher', 'skills', 'cn-high-school-geography-lesson-planning', 'scripts');
  if (existsSync(monorepo)) return monorepo;
  return null;
}

const BLANK_TASK_HINT_RE = /(?:补画|补全|填写|留白|画出|标出|补箭头|完成(?:过程|循环|因果)链)/;

function collectStrings(node, out = []) {
  if (typeof node === 'string') out.push(node);
  else if (Array.isArray(node)) {
    for (const item of node) collectStrings(item, out);
  } else if (node && typeof node === 'object') {
    for (const val of Object.values(node)) collectStrings(val, out);
  }
  return out;
}

function collectDiagrams(node, out = []) {
  if (!node || typeof node !== 'object') return out;
  if (Array.isArray(node)) {
    for (const item of node) collectDiagrams(item, out);
    return out;
  }
  if (node.type === 'diagram' || (Array.isArray(node.nodes) && Array.isArray(node.edges))) {
    out.push(node);
  }
  for (const val of Object.values(node)) {
    if (val && typeof val === 'object') collectDiagrams(val, out);
  }
  return out;
}

/**
 * 确定性结构交叉检查（纯 JSON 结构核对，不做文风正则）：
 *   1. 检查 lesson.json 顶层 meta 与 documents 存在；
 *   2. 图件留白一致性（T3）：若学生版学案任务文本明确要求“补箭头/补全循环/留白填写”，
 *      检查学生版对应 diagram 是否声明了 role:"blank" 节点或 blank/hidden 边（防止答案箭头印死在学生版）。
 */
export function checkLessonStructuralCrossChecks(lessonJson) {
  const issues = [];
  if (!lessonJson || typeof lessonJson !== 'object') {
    return { ok: false, issues: ['lesson.json 根对象非法'] };
  }
  if (!lessonJson.meta || typeof lessonJson.meta !== 'object') {
    issues.push('缺少顶层 meta 对象');
  }
  const docs = lessonJson.documents && typeof lessonJson.documents === 'object' ? lessonJson.documents : null;
  if (!docs || Object.keys(docs).length === 0) {
    issues.push('缺少 documents 文档定义');
    return { ok: false, issues };
  }

  // 查找学生版学案文档（键名含 student / worksheet / 学案）
  for (const [docId, doc] of Object.entries(docs)) {
    const isStudent = /student|worksheet|学案/i.test(docId)
      || (doc && typeof doc.audience === 'string' && /student|学生/i.test(doc.audience));
    if (!isStudent || !doc || typeof doc !== 'object') continue;

    const allText = collectStrings(doc).join('\n');
    const diagrams = collectDiagrams(doc);
    if (BLANK_TASK_HINT_RE.test(allText) && diagrams.length > 0) {
      const hasBlankElement = diagrams.some((diag) => {
        const nodes = Array.isArray(diag.nodes) ? diag.nodes : [];
        const edges = Array.isArray(diag.edges) ? diag.edges : [];
        const blankNode = nodes.some((n) => n && (n.role === 'blank' || n.blank === true));
        const blankEdge = edges.some((e) => e && (e.role === 'blank' || e.blank === true || e.studentHidden === true || e.studentVisible === false));
        return blankNode || blankEdge;
      });
      if (!hasBlankElement) {
        issues.push(`学生版 ${docId} 包含“补箭头/补全过程链/留白”任务指令，但学生版 diagram 未声明任何 role="blank" 节点或留白边（疑似向学生版泄露闭环答案）`);
      }
    }
  }
  return { ok: issues.length === 0, issues };
}

function runPythonScript(pythonExe, scriptPath, args, { cwd, signal } = {}) {
  if (signal && signal.aborted) {
    return { ok: false, status: -1, stdout: '', stderr: 'ABORTED' };
  }
  const res = spawnSync(pythonExe, ['-X', 'utf8', scriptPath, ...args], {
    cwd: cwd || process.cwd(),
    encoding: 'utf8',
    timeout: 120 * 1000,
    windowsHide: true
  });
  return {
    ok: res.status === 0 && !res.error,
    status: res.status === null ? 1 : res.status,
    stdout: String(res.stdout || '').trim(),
    stderr: String(res.stderr || (res.error ? res.error.message : '')).trim()
  };
}

function listOutputFiles(dir) {
  if (!existsSync(dir)) return [];
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isFile()) {
      const info = statSync(full);
      out.push({
        name: entry.name,
        path: full,
        relativePath: relative(dir, full).replace(/\\/g, '/'),
        bytes: info.size
      });
    }
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

export async function runLessonBuild({
  root,
  taskId,
  lessonJsonPath,
  format = 'both',
  only = '',
  outdir = '',
  precheckOnly = false,
  pythonExecutable = '',
  scriptsDir = '',
  signal,
  requestId = ''
}) {
  const record = readTask(root, taskId);
  if (!record) {
    return toLosslessJson({ ok: false, code: 'TASK_NOT_FOUND', message: '任务不存在: ' + taskId });
  }
  if (!record.approval || record.phase === 'awaiting_confirmation') {
    return toLosslessJson({ ok: false, code: 'APPROVAL_REQUIRED', message: '蓝图尚未确认，禁止构建成品' });
  }
  if (record.phase === 'awaiting_evidence_decision') {
    return toLosslessJson({ ok: false, code: 'EVIDENCE_DECISION_REQUIRED', message: '存在未解决的关键证据缺口，请先由教师决策' });
  }
  if (record.phase === 'cancelled') {
    return toLosslessJson({ ok: false, code: 'TASK_CANCELLED', message: '任务已取消' });
  }

  const absInput = lessonJsonPath ? resolve(lessonJsonPath) : '';
  if (!absInput || !existsSync(absInput)) {
    return toLosslessJson({ ok: false, code: 'DRAFT_NOT_FOUND', message: '未找到 lesson.json 草稿文件：' + absInput });
  }

  let parsedJson = null;
  try {
    parsedJson = JSON.parse(readFileSync(absInput, 'utf8').replace(/^\uFEFF/, ''));
  } catch (error) {
    return toLosslessJson({ ok: false, code: 'DRAFT_JSON_INVALID', message: 'lesson.json 解析失败：' + ((error && error.message) || error) });
  }

  // 1. 确定性结构交叉检查（含 T3 留白/箭头一致性）
  const cross = checkLessonStructuralCrossChecks(parsedJson);
  if (!cross.ok) {
    await applyBuildOutcome(root, taskId, {
      blueprintVersion: record.blueprintVersion,
      ok: false,
      draftRef: absInput,
      errors: cross.issues,
      requestId: requestId || ('build-cross-' + Date.now())
    });
    return toLosslessJson({
      ok: false,
      code: 'BUILD_PRECHECK_FAILED',
      message: '结构交叉检查未通过（未覆盖已有交付）',
      details: { issues: cross.issues, draftRef: absInput }
    });
  }

  const resolvedScripts = resolveLessonScriptsDir(scriptsDir);
  if (!resolvedScripts) {
    return toLosslessJson({ ok: false, code: 'SCRIPTS_MISSING', message: '未找到课程渲染脚本目录（verify_rendered_outputs.py / render_documents.py）' });
  }
  const verifyScript = join(resolvedScripts, 'verify_rendered_outputs.py');
  const renderScript = join(resolvedScripts, 'render_documents.py');
  if (!existsSync(verifyScript) || !existsSync(renderScript)) {
    return toLosslessJson({ ok: false, code: 'SCRIPTS_MISSING', message: '课程渲染脚本不完整：' + resolvedScripts });
  }

  const pyExe = pythonExecutable
    || (hostRuntime && typeof hostRuntime.resolveEmbeddedPython === 'function' ? hostRuntime.resolveEmbeddedPython().executable : 'python');

  const fmt = ['html', 'docx', 'both'].includes(format) ? format : 'both';
  const baseOut = outdir ? resolve(outdir) : join(root, taskId, 'deliveries');
  const versionDir = join(baseOut, `v${record.blueprintVersion}-r${record.revision}`);
  mkdirSync(versionDir, { recursive: true });
  const metricsPath = join(versionDir, 'metrics.json');

  // 2. Step 1: precheck
  const precheckArgs = [absInput, '--precheck', '--format', fmt, '--metrics-json', metricsPath];
  if (only) precheckArgs.push('--only', only);
  const precheck = runPythonScript(pyExe, verifyScript, precheckArgs, { cwd: dirname(absInput), signal });
  if (!precheck.ok) {
    const errors = [precheck.stderr || precheck.stdout || 'precheck failed'];
    await applyBuildOutcome(root, taskId, {
      blueprintVersion: record.blueprintVersion,
      ok: false,
      draftRef: absInput,
      errors,
      requestId: requestId || ('build-precheck-' + Date.now())
    });
    return toLosslessJson({
      ok: false,
      code: 'BUILD_PRECHECK_FAILED',
      message: 'lesson.json 预检未通过（旧成品保持不变）',
      details: { issues: errors, stdout: precheck.stdout, draftRef: absInput }
    });
  }

  let softMetrics = null;
  if (existsSync(metricsPath)) {
    try { softMetrics = JSON.parse(readFileSync(metricsPath, 'utf8')); } catch { /* ignore */ }
  }

  if (precheckOnly) {
    return toLosslessJson({
      ok: true,
      data: {
        taskId,
        precheckOnly: true,
        draftRef: absInput,
        softMetrics,
        stdout: precheck.stdout
      }
    });
  }

  // 3. Step 2: render
  const renderArgs = [absInput, '--format', fmt, '--outdir', versionDir];
  if (only) renderArgs.push('--only', only);
  const rendered = runPythonScript(pyExe, renderScript, renderArgs, { cwd: dirname(absInput), signal });
  if (!rendered.ok) {
    const errors = [rendered.stderr || rendered.stdout || 'render failed'];
    await applyBuildOutcome(root, taskId, {
      blueprintVersion: record.blueprintVersion,
      ok: false,
      draftRef: absInput,
      errors,
      requestId: requestId || ('build-render-' + Date.now())
    });
    return toLosslessJson({
      ok: false,
      code: 'BUILD_RENDER_FAILED',
      message: '课程文档渲染失败（旧成品保持不变）',
      details: { issues: errors, stdout: rendered.stdout, draftRef: absInput }
    });
  }

  // 4. Step 3: final verify
  const verifyArgs = [absInput, '--format', fmt, '--outdir', versionDir, '--metrics-json', metricsPath];
  if (only) verifyArgs.push('--only', only);
  const verified = runPythonScript(pyExe, verifyScript, verifyArgs, { cwd: dirname(absInput), signal });
  if (!verified.ok) {
    const errors = [verified.stderr || verified.stdout || 'final verify failed'];
    await applyBuildOutcome(root, taskId, {
      blueprintVersion: record.blueprintVersion,
      ok: false,
      draftRef: absInput,
      errors,
      requestId: requestId || ('build-verify-' + Date.now())
    });
    return toLosslessJson({
      ok: false,
      code: 'BUILD_VERIFY_FAILED',
      message: '渲染产物终检未通过（旧成品保持不变）',
      details: { issues: errors, stdout: verified.stdout, draftRef: absInput }
    });
  }

  if (existsSync(metricsPath)) {
    try { softMetrics = JSON.parse(readFileSync(metricsPath, 'utf8')); } catch { /* ignore */ }
  }
  const files = listOutputFiles(versionDir).filter((f) => f.name !== 'metrics.json');
  // T3：为静态 HTML 投影稳定环节/图件 ID（保持纯静态离线可读）
  for (const f of files) {
    if (f.name.endsWith('.html')) {
      try {
        const html = readFileSync(f.path, 'utf8');
        const projected = projectStableIdsToHtml(html, parsedJson);
        if (projected !== html) writeFileSync(f.path, projected, 'utf8');
      } catch { /* ignore */ }
    }
  }
  const delivery = {
    blueprintVersion: record.blueprintVersion,
    draftRef: absInput,
    format: fmt,
    outdir: versionDir,
    files,
    softMetrics,
    deliveredAt: Date.now()
  };

  const applied = await applyBuildOutcome(root, taskId, {
    blueprintVersion: record.blueprintVersion,
    ok: true,
    delivery,
    draftRef: absInput,
    requestId: requestId || ('build-ok-' + Date.now())
  });
  if (!applied.ok) return toLosslessJson(applied);

  return toLosslessJson({
    ok: true,
    data: {
      taskId,
      phase: applied.data.phase,
      revision: applied.data.revision,
      delivery
    }
  });
}

export default {
  name: 'geo-lesson-build',
  apply() {}
};
