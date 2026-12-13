// geospark-ai-lesson · 定点局部修订与 HTML 稳定 ID 投影模块（T3）
//
// 职责：
//   1. 从 lesson.json 索引稳定环节 ID（stepId）与图件 ID（diagramId）；
//   2. 对静态导出 HTML 投影 data-geo-step-id / data-geo-diagram-id，保持纯静态可独立阅读；
//   3. 按 { baseVersion, stepId, diagramId?, feedback, patch? } 定点修订目标块及关联项，
//      绝不触碰未指定环节；基版过期返回 STALE_BLUEPRINT_VERSION 并附当前环节列表；
//      修订落盘后进入 drafting（旧 currentDelivery 保留直至新构建终检通过）。

import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  applyBuildOutcome,
  readTask,
  toLosslessJson,
  writeFileAtomic
} from '../lesson-task-store.js';

function walkTargets(node, docId, pathStack, targets) {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    for (let i = 0; i < node.length; i += 1) {
      walkTargets(node[i], docId, [...pathStack, i], targets);
    }
    return;
  }
  const stepId = typeof node.stepId === 'string' && node.stepId.trim()
    ? node.stepId.trim()
    : (typeof node.phaseId === 'string' && node.phaseId.trim() ? node.phaseId.trim() : '');
  if (stepId) {
    targets.steps.push({
      stepId,
      docId,
      path: pathStack.join('.'),
      title: String(node.title || node.heading || node.stage || '').slice(0, 80)
    });
  }
  const diagramId = (node.type === 'diagram' || (Array.isArray(node.nodes) && Array.isArray(node.edges)))
    ? String(node.diagramId || node.id || node.key || '').trim()
    : '';
  if (diagramId) {
    targets.diagrams.push({
      diagramId,
      docId,
      path: pathStack.join('.'),
      title: String(node.title || node.caption || '').slice(0, 80)
    });
  }
  for (const [key, val] of Object.entries(node)) {
    if (val && typeof val === 'object') {
      walkTargets(val, docId, [...pathStack, key], targets);
    }
  }
}

export function indexLessonTargets(lessonJson) {
  const targets = { steps: [], diagrams: [] };
  if (!lessonJson || typeof lessonJson !== 'object') return targets;
  const docs = lessonJson.documents && typeof lessonJson.documents === 'object' ? lessonJson.documents : {};
  for (const [docId, doc] of Object.entries(docs)) {
    walkTargets(doc, docId, ['documents', docId], targets);
  }
  if (lessonJson.shared && typeof lessonJson.shared === 'object') {
    walkTargets(lessonJson.shared, 'shared', ['shared'], targets);
  }
  return targets;
}

/**
 * 为纯静态导出 HTML 注入稳定的 data-geo-step-id / data-geo-diagram-id 属性，
 * 不引入外部脚本或运行时依赖，保持导出 HTML 可独立离线打开。
 */
export function projectStableIdsToHtml(html, lessonJson) {
  let out = String(html || '');
  const targets = indexLessonTargets(lessonJson);
  for (const step of targets.steps) {
    if (!step.title || out.includes(`data-geo-step-id="${step.stepId}"`)) continue;
    const escaped = step.title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(`(<(?:section|div|h[1-4])\\b)([^>]*>\\s*${escaped})`, 'i');
    out = out.replace(re, `$1 data-geo-step-id="${step.stepId}"$2`);
  }
  for (const diag of targets.diagrams) {
    if (!diag.title || out.includes(`data-geo-diagram-id="${diag.diagramId}"`)) continue;
    const escaped = diag.title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(`(<(?:figure|div)\\b)([^>]*>[\\s\\S]{0,160}?${escaped})`, 'i');
    out = out.replace(re, `$1 data-geo-diagram-id="${diag.diagramId}"$2`);
  }
  return out;
}

function patchNodesInPlace(node, { stepId, diagramId, patch, touched }) {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    for (const item of node) patchNodesInPlace(item, { stepId, diagramId, patch, touched });
    return;
  }
  const matchesStep = Boolean(stepId) && (node.stepId === stepId || node.phaseId === stepId);
  const matchesDiag = Boolean(diagramId)
    && (node.type === 'diagram' || (Array.isArray(node.nodes) && Array.isArray(node.edges)))
    && (node.diagramId === diagramId || node.id === diagramId || node.key === diagramId);

  if ((diagramId && matchesDiag) || (!diagramId && matchesStep)) {
    if (patch && typeof patch === 'object' && !Array.isArray(patch)) {
      for (const [k, v] of Object.entries(patch)) {
        if (k === 'stepId' || k === 'diagramId') continue; // 保护稳定 ID 不被篡改
        node[k] = v;
      }
      touched.count += 1;
    }
  }
  for (const val of Object.values(node)) {
    if (val && typeof val === 'object') {
      patchNodesInPlace(val, { stepId, diagramId, patch, touched });
    }
  }
}

export async function applyTargetedRevision({
  root,
  taskId,
  baseVersion,
  stepId = '',
  diagramId = '',
  feedback = '',
  patch = null,
  lessonJsonPath = '',
  requestId = ''
}) {
  const record = readTask(root, taskId);
  if (!record) {
    return toLosslessJson({ ok: false, code: 'TASK_NOT_FOUND', message: '任务不存在: ' + taskId });
  }
  if (record.phase === 'cancelled') {
    return toLosslessJson({ ok: false, code: 'TASK_CANCELLED', message: '任务已取消' });
  }
  if (!Number.isInteger(baseVersion) || baseVersion !== record.blueprintVersion) {
    return toLosslessJson({
      ok: false,
      code: 'STALE_BLUEPRINT_VERSION',
      message: `基版 v${baseVersion} 已过期，当前蓝图版本为 v${record.blueprintVersion}，请按新版重新选择环节`,
      details: {
        currentBlueprintVersion: record.blueprintVersion,
        steps: ((record.blueprint && record.blueprint.rows) || []).map((r) => ({ stepId: r.stepId, stage: r.stage }))
      }
    });
  }
  const cleanStep = String(stepId || '').trim();
  const cleanDiag = String(diagramId || '').trim();
  if (!cleanStep && !cleanDiag) {
    return toLosslessJson({ ok: false, code: 'REVISION_TARGET_REQUIRED', message: '定点修订必须指定 stepId 或 diagramId' });
  }

  const targetFile = lessonJsonPath
    ? resolve(lessonJsonPath)
    : (record.draftRef || (record.currentDelivery && record.currentDelivery.draftRef) || '');
  if (!targetFile || !existsSync(targetFile)) {
    return toLosslessJson({ ok: false, code: 'DRAFT_NOT_FOUND', message: '未找到可修订的 lesson.json 草稿' });
  }

  let json;
  try {
    json = JSON.parse(readFileSync(targetFile, 'utf8').replace(/^\uFEFF/, ''));
  } catch (error) {
    return toLosslessJson({ ok: false, code: 'DRAFT_JSON_INVALID', message: 'lesson.json 解析失败：' + ((error && error.message) || error) });
  }

  const targets = indexLessonTargets(json);
  const found = cleanDiag
    ? targets.diagrams.filter((d) => d.diagramId === cleanDiag)
    : targets.steps.filter((s) => s.stepId === cleanStep);
  if (found.length === 0) {
    return toLosslessJson({
      ok: false,
      code: 'REVISION_TARGET_NOT_FOUND',
      message: `在 lesson.json 中未找到目标 ${cleanDiag ? 'diagramId=' + cleanDiag : 'stepId=' + cleanStep}`,
      details: { availableTargets: targets }
    });
  }

  const touched = { count: 0 };
  if (patch && typeof patch === 'object') {
    patchNodesInPlace(json, { stepId: cleanStep, diagramId: cleanDiag, patch, touched });
    writeFileAtomic(targetFile, toLosslessJson(json));
  }

  // 局部修订将状态切回 drafting（旧 currentDelivery 保持不变，待 geo_lesson_build 终检通过后原子替换）
  const transitioned = await applyBuildOutcome(root, taskId, {
    blueprintVersion: record.blueprintVersion,
    ok: false,
    draftRef: targetFile,
    errors: [],
    requestId: requestId || ('revise-' + taskId + '-' + Date.now())
  });
  if (!transitioned.ok) return toLosslessJson(transitioned);

  return toLosslessJson({
    ok: true,
    data: {
      taskId,
      phase: transitioned.data.phase,
      revision: transitioned.data.revision,
      baseVersion: record.blueprintVersion,
      stepId: cleanStep,
      diagramId: cleanDiag,
      feedback: String(feedback || '').trim(),
      matchedBlocks: found,
      patchedCount: touched.count,
      draftRef: targetFile,
      preservedDelivery: transitioned.data.currentDelivery
    }
  });
}

export default {
  name: 'geo-lesson-revise',
  apply() {}
};
