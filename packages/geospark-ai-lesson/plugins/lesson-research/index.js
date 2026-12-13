// geospark-ai-lesson · 课程隔离调研与证据账本模块（T2：geo_lesson_research）
//
// 职责（docs/proposals/地理教师工作台开发实施规格.md §T2）：
//   1. 已有依据足够（gaps 为空）时零搜索直接进入 drafting；
//   2. 对缺口按候选 URL 或外部检索回调调用 geospark-ai-host/plugins/web-fetch 干净抓页，
//      每个缺口取得足证即停；
//   3. 按「蓝图版本 + 缺口 + 来源」去重归档，写入 依据-<课标编号>.md 与 evidenceRefs；
//   4. 关键材料未取得时持久化 awaiting_evidence_decision（附失败原因与影响环节），阻断创作与交付；
//   5. 提交前复核 taskId、blueprintVersion 与取消状态，拒绝旧版结果晚到覆盖。

import { existsSync, mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  applyResearchOutcome,
  readTask,
  toLosslessJson
} from '../lesson-task-store.js';

const HERE = dirname(fileURLToPath(import.meta.url));

async function loadWebFetch() {
  try {
    return await import('geospark-ai-host/plugins/web-fetch');
  } catch {
    const monorepo = join(HERE, '..', '..', '..', 'geospark-ai-host', 'plugins', 'web-fetch', 'index.js');
    if (existsSync(monorepo)) {
      return await import(new URL('../../../geospark-ai-host/plugins/web-fetch/index.js', import.meta.url).href);
    }
    return null;
  }
}

const webFetchMod = await loadWebFetch();

export function normalizeEvidenceCard(raw = {}, fallbackGapId = '') {
  const src = raw && typeof raw === 'object' ? raw : {};
  const gapId = String(src.gapId || fallbackGapId || '').trim() || 'gap-unknown';
  return toLosslessJson({
    gapId,
    sourceOrg: String(src.sourceOrg || '').trim() || '公开网页来源',
    title: String(src.title || '').trim() || '未命名网页',
    url: String(src.finalUrl || src.url || '').trim(),
    publishedDate: String(src.publishedDate || '').trim(),
    excerpt: String(src.excerpt || '').trim().slice(0, 1200),
    metric: String(src.metric || '').trim(),
    scopeBoundary: String(src.scopeBoundary || '仅限原文时空口径，不得跨区域/跨年份外推').trim(),
    archivedPath: String(src.archivedPath || '').trim(),
    missing: Boolean(src.missing)
  });
}

export function deduplicateEvidenceCards(cards = []) {
  const seen = new Set();
  const out = [];
  for (const raw of Array.isArray(cards) ? cards : []) {
    const card = normalizeEvidenceCard(raw);
    const key = `${card.gapId}::${(card.url || card.title).toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(card);
  }
  return out;
}

export function formatEvidenceLedgerMarkdown({ topic, standardCode, blueprintVersion, cards, unresolvedGaps }) {
  const lines = [
    `# 课程扩展证据账本：${topic || ''}`,
    `- 课标编号：${standardCode || '未标注'}｜蓝图版本：v${blueprintVersion || 1}｜生成时间：${new Date().toISOString()}`,
    ''
  ];
  if (cards.length === 0) {
    lines.push('## 已归档扩展证据', '- 本课已有本地教材与课标依据充足，未新增外部扩展证据。', '');
  } else {
    lines.push('## 已归档扩展证据');
    for (let i = 0; i < cards.length; i += 1) {
      const c = cards[i];
      lines.push(`### 证据 ${i + 1}（缺口 ${c.gapId}）`);
      lines.push(`- 机构/来源：${c.sourceOrg}`);
      lines.push(`- 标题：${c.title}`);
      lines.push(`- 原页 URL：${c.url || '（本地/人工提供）'}`);
      if (c.publishedDate) lines.push(`- 发布日期：${c.publishedDate}`);
      if (c.metric) lines.push(`- 关键数值与单位：${c.metric}`);
      lines.push(`- 适用与禁止外推边界：${c.scopeBoundary}`);
      if (c.archivedPath) lines.push(`- 原文归档：${c.archivedPath}`);
      lines.push(`- 精炼摘录：${c.excerpt}`);
      lines.push('');
    }
  }
  if (Array.isArray(unresolvedGaps) && unresolvedGaps.length > 0) {
    lines.push('## 未解决关键缺口（待教师决策）');
    for (const g of unresolvedGaps) {
      lines.push(`- [${g.gapId}] ${g.question || g.targetEvidence || ''}（原因：${g.reason || '未取得可读原页'}；已尝试：${(g.triedUrls || []).join('、') || '无可用来源'}）`);
    }
    lines.push('');
  }
  return lines.join('\n');
}

function safeFileSlug(raw) {
  return String(raw || 'basis').replace(/[^0-9A-Za-z._-]+/g, '_').replace(/^_+|_+$/g, '') || 'basis';
}

/**
 * 执行一轮确定性缺口取证与账本落盘。
 * - gaps 为空：零搜索直接推进到 drafting；
 * - 每个 gap 可携带 urls（由模型搜索或教师提供）或通过 searchFn 获取候选 URL，调用 geoWebFetch 抓取；
 * - 取得 1 条有效可读证据即停（不无休止抓页）；
 * - 若有关键缺口未取得有效证据：进入 awaiting_evidence_decision 并明示缺什么、查过什么与失败原因。
 */
export async function runLessonResearch({
  root,
  taskId,
  blueprintVersion,
  gaps = [],
  outputDir = '',
  fetchImpl,
  cacheDir,
  signal,
  requestId = ''
}) {
  const record = readTask(root, taskId);
  if (!record) {
    return toLosslessJson({ ok: false, code: 'TASK_NOT_FOUND', message: '任务不存在: ' + taskId });
  }
  if (record.phase === 'cancelled') {
    return toLosslessJson({ ok: false, code: 'TASK_CANCELLED', message: '任务已取消，中止调研' });
  }
  if (!record.approval || record.phase === 'awaiting_confirmation') {
    return toLosslessJson({ ok: false, code: 'APPROVAL_REQUIRED', message: '蓝图尚未经教师确认，禁止启动调研' });
  }
  if (Number.isInteger(blueprintVersion) && blueprintVersion !== record.blueprintVersion) {
    return toLosslessJson({
      ok: false,
      code: 'STALE_BLUEPRINT_VERSION',
      message: `蓝图版本已更新为 v${record.blueprintVersion}，丢弃旧版 v${blueprintVersion} 调研请求`,
      details: { currentBlueprintVersion: record.blueprintVersion }
    });
  }

  const normalizedGaps = (Array.isArray(gaps) ? gaps : []).map((g, idx) => (
    typeof g === 'string'
      ? { gapId: `gap-${idx + 1}`, question: g, urls: [], required: true }
      : {
          gapId: String((g && g.gapId) || `gap-${idx + 1}`),
          question: String((g && (g.question || g.targetEvidence || g.name)) || '').trim(),
          affectedStepId: String((g && g.affectedStepId) || '').trim(),
          urls: Array.isArray(g && g.urls) ? g.urls.filter((u) => typeof u === 'string' && u.trim()) : [],
          manualExcerpt: String((g && g.manualExcerpt) || '').trim(),
          required: g && g.required === false ? false : true
        }
  ));

  const collectedCards = Array.isArray(record.evidenceRefs) ? [...record.evidenceRefs] : [];
  const unresolvedGaps = [];
  const fetchLogs = [];

  if (normalizedGaps.length > 0) {
    const fetchFn = webFetchMod && typeof webFetchMod.geoWebFetch === 'function'
      ? webFetchMod.geoWebFetch
      : null;

    for (const gap of normalizedGaps) {
      if (signal && signal.aborted) {
        return toLosslessJson({ ok: false, code: 'RESEARCH_ABORTED', message: '调研已取消' });
      }
      if (gap.manualExcerpt) {
        collectedCards.push(normalizeEvidenceCard({
          gapId: gap.gapId,
          sourceOrg: '教师补充材料',
          title: gap.question || gap.gapId,
          excerpt: gap.manualExcerpt
        }, gap.gapId));
        continue;
      }

      let satisfied = false;
      const triedUrls = [];
      const failureReasons = [];

      for (const url of gap.urls) {
        if (signal && signal.aborted) {
          return toLosslessJson({ ok: false, code: 'RESEARCH_ABORTED', message: '调研已取消' });
        }
        triedUrls.push(url);
        if (!fetchFn) {
          failureReasons.push('缺少 geo_web_fetch');
          break;
        }
        const res = await fetchFn({ url }, { fetchImpl, cacheDir, signal });
        fetchLogs.push({ gapId: gap.gapId, url, ok: res.ok, code: res.ok ? 'OK' : res.code });
        if (res.ok && res.data) {
          let hostOrg = '公开网页';
          try { hostOrg = new URL(res.data.finalUrl || url).hostname; } catch { /* ignore */ }
          collectedCards.push(normalizeEvidenceCard({
            gapId: gap.gapId,
            sourceOrg: hostOrg,
            title: res.data.title || gap.question || url,
            finalUrl: res.data.finalUrl || url,
            publishedDate: res.data.publishedDate || '',
            excerpt: res.data.excerpt || '',
            archivedPath: res.data.archivedPath || ''
          }, gap.gapId));
          satisfied = true;
          break; // 取得足证即停
        } else {
          failureReasons.push(`${res.code || 'FETCH_FAILED'}: ${res.message || ''}`);
        }
      }

      if (!satisfied && gap.required) {
        unresolvedGaps.push({
          gapId: gap.gapId,
          question: gap.question,
          affectedStepId: gap.affectedStepId,
          triedUrls,
          reason: failureReasons.join('；') || '未提供可抓取的公开网页来源'
        });
      }
    }
  }

  // 提交前复核任务是否被取消或蓝图已换版（防旧版结果晚到）
  const latest = readTask(root, taskId);
  if (!latest || latest.phase === 'cancelled') {
    return toLosslessJson({ ok: false, code: 'TASK_CANCELLED', message: '调研完成前任务已取消，结果已丢弃' });
  }
  if (latest.blueprintVersion !== record.blueprintVersion) {
    return toLosslessJson({
      ok: false,
      code: 'STALE_BLUEPRINT_VERSION',
      message: `调研期间蓝图已升级至 v${latest.blueprintVersion}，旧版结果已丢弃`
    });
  }

  const deduped = deduplicateEvidenceCards(collectedCards);
  const stdCode = (latest.basisRef && latest.basisRef.standardCode) || 'custom';
  const ledgerDir = outputDir || join(root, taskId);
  mkdirSync(ledgerDir, { recursive: true });
  const ledgerPath = join(ledgerDir, `依据-${safeFileSlug(stdCode)}.md`);
  const ledgerTmp = `${ledgerPath}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(ledgerTmp, formatEvidenceLedgerMarkdown({
    topic: latest.brief && latest.brief.topic,
    standardCode: stdCode,
    blueprintVersion: latest.blueprintVersion,
    cards: deduped,
    unresolvedGaps
  }), 'utf8');
  renameSync(ledgerTmp, ledgerPath);

  const applied = await applyResearchOutcome(root, taskId, {
    blueprintVersion: latest.blueprintVersion,
    evidenceRefs: deduped,
    unresolvedGaps,
    ledgerPath,
    requestId: requestId || ('research-' + taskId + '-v' + latest.blueprintVersion + '-' + Date.now())
  });
  if (!applied.ok) return toLosslessJson(applied);

  return toLosslessJson({
    ok: true,
    data: {
      taskId,
      phase: applied.data.phase,
      revision: applied.data.revision,
      blueprintVersion: applied.data.blueprintVersion,
      zeroSearch: normalizedGaps.length === 0,
      ledgerPath,
      evidenceCount: deduped.length,
      evidenceRefs: deduped,
      unresolvedGaps,
      fetchLogs
    }
  });
}

export default {
  name: 'geo-lesson-research',
  apply() {}
};
