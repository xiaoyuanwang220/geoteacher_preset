// geospark-ai-lesson · 课程真依据按需切片模块（T1：geo_lesson_basis）
//
// 职责（docs/proposals/地理教师工作台开发实施规格.md §T1）：
//   1. 从本地课标/教材根目录（由 geospark-ai-host/runtime-config 解析）读取：
//      - 课标四层（课标.md：内容要求、模块教学提示、学业要求、学业质量水平）
//      - 原始教材对应节段（必修一~选必三.md：小标题、图号/表号、精炼正文切片）
//      - 结构化教材（结构化/*教材结构化.md）与逆向解读（geospark-ai-preset/skills/.../references/textbooks）
//   2. 多义命中返回 AMBIGUOUS_BASIS（附候选项）；缺失必备层返回 MISSING_BASIS（明示缺失层，不编造）。
//   3. 全部返回无损 JSON；教材原文不随 npm 包分发，只在运行期按需读取切片。

import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { toLosslessJson, writeFileAtomic } from '../lesson-task-store.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const MODULE_REQUIRE = createRequire(import.meta.url);

async function loadHostRuntimeConfig() {
  try {
    return await import('geospark-ai-host/runtime-config');
  } catch {
    const monorepoPath = join(HERE, '..', '..', '..', 'geospark-ai-host', 'lib', 'runtime-config.js');
    if (existsSync(monorepoPath)) {
      return await import(new URL('../../../geospark-ai-host/lib/runtime-config.js', import.meta.url).href);
    }
    return null;
  }
}

const hostRuntime = await loadHostRuntimeConfig();
const resolveCurriculumRoot = hostRuntime && typeof hostRuntime.resolveCurriculumRoot === 'function'
  ? hostRuntime.resolveCurriculumRoot
  : ({ workspaceRoot } = {}) => {
      const candidate = join(workspaceRoot || process.cwd(), '课本与课标');
      return existsSync(candidate)
        ? { path: candidate, source: 'fallback', candidates: [candidate] }
        : { path: null, source: 'missing', candidates: [candidate] };
    };

export const MODULE_CATALOG = Object.freeze([
  {
    id: 'bx1',
    name: '必修1 地理1',
    aliases: ['必修1', '必修一', '地理1', '必修第一册', '高一上'],
    rawFiles: ['必修一.md', '必修1.md'],
    structuredHint: '必修第一册',
    interpretationDir: 'rj-bx1-geography-1',
    exemplar: 'physical.md',
    standardHeader: /必修\s*1\s*地理\s*1/
  },
  {
    id: 'bx2',
    name: '必修2 地理2',
    aliases: ['必修2', '必修二', '地理2', '必修第二册', '高一下'],
    rawFiles: ['必修二.md', '必修2.md'],
    structuredHint: '必修第二册',
    interpretationDir: 'rj-bx2-geography-2',
    exemplar: 'human.md',
    standardHeader: /必修\s*2\s*地理\s*2/
  },
  {
    id: 'xb1',
    name: '选择性必修1 自然地理基础',
    aliases: ['选必1', '选必一', '选择性必修1', '自然地理基础'],
    rawFiles: ['选必一.md', '选必1.md'],
    structuredHint: '选择性必修1',
    interpretationDir: 'rj-xb1-physical-geography',
    exemplar: 'physical.md',
    standardHeader: /选择性必修\s*1\s*自然地理基础/
  },
  {
    id: 'xb2',
    name: '选择性必修2 区域发展',
    aliases: ['选必2', '选必二', '选择性必修2', '区域发展'],
    rawFiles: ['选必二.md', '选必2.md'],
    structuredHint: '选择性必修2',
    interpretationDir: 'rj-xb2-regional-development',
    exemplar: 'regional.md',
    standardHeader: /选择性必修\s*2\s*区域发展/
  },
  {
    id: 'xb3',
    name: '选择性必修3 资源、环境与国家安全',
    aliases: ['选必3', '选必三', '选择性必修3', '资源、环境与国家安全', '资源环境与国家安全'],
    rawFiles: ['选必三.md', '选必3.md'],
    structuredHint: '选择性必修3',
    interpretationDir: 'rj-xb3-resource-security',
    exemplar: 'regional.md',
    standardHeader: /选择性必修\s*3\s*资源/
  }
]);

const MAX_EXCERPT_CHARS = 2400;
const MAX_INTERP_CHARS = 1800;

function normalizeText(value) {
  return String(value || '')
    .replace(/[《》「」『』【】（）()、，。：:；;？！?!\s]/g, '')
    .toLowerCase();
}

function tokenizeTopic(topic) {
  const clean = normalizeText(topic);
  if (!clean) return [];
  const pieces = String(topic || '')
    .split(/[《》「」『』【】（）()、，。：:；;？！?!\s·\-_/]+/)
    .map((s) => normalizeText(s))
    .filter((s) => s.length >= 2);
  const out = new Set([clean, ...pieces]);
  // 对较长中文词组提取 2~4 字特征子串用于稳定打分
  if (clean.length >= 4) {
    for (let i = 0; i <= clean.length - 2; i += 1) {
      out.add(clean.slice(i, i + 2));
    }
  }
  return [...out];
}

function scoreMatch(title, topic) {
  const normTitle = normalizeText(title);
  const normTopic = normalizeText(topic);
  if (!normTitle || !normTopic) return 0;
  if (normTitle === normTopic) return 100;
  if (normTitle.includes(normTopic)) return 85 + Math.min(10, Math.floor((normTopic.length / normTitle.length) * 10));
  if (normTopic.includes(normTitle) && normTitle.length >= 4) return 75;
  const tokens = tokenizeTopic(topic).filter((t) => t.length >= 2);
  if (tokens.length === 0) return 0;
  let hits = 0;
  for (const tok of tokens) {
    if (normTitle.includes(tok)) hits += 1;
  }
  const ratio = hits / tokens.length;
  return ratio >= 0.45 ? Math.round(ratio * 65) : 0;
}

function clipText(text, maxChars) {
  const raw = String(text || '').trim();
  if (raw.length <= maxChars) return raw;
  return raw.slice(0, maxChars).trimEnd() + '\n…（已按切片预算截断，原文共 ' + raw.length + ' 字符）';
}

function findModuleMeta(moduleInput) {
  const norm = normalizeText(moduleInput);
  if (!norm) return null;
  for (const mod of MODULE_CATALOG) {
    if (mod.id === norm || normalizeText(mod.name) === norm) return mod;
    if (mod.aliases.some((a) => normalizeText(a) === norm || norm.includes(normalizeText(a)))) return mod;
  }
  return null;
}

function locateRawTextbookFile(curriculumRoot, mod) {
  for (const file of mod.rawFiles) {
    const full = join(curriculumRoot, file);
    if (existsSync(full)) return full;
  }
  return null;
}

function locateStructuredFile(curriculumRoot, mod) {
  const dir = join(curriculumRoot, '结构化');
  if (!existsSync(dir)) return null;
  try {
    const entries = readdirSync(dir);
    const hit = entries.find((name) => name.endsWith('.md') && name.includes(mod.structuredHint));
    return hit ? join(dir, hit) : null;
  } catch {
    return null;
  }
}

function resolveSkillReferencesRoot(overrideDir) {
  if (overrideDir && existsSync(overrideDir)) return overrideDir;
  try {
    const presetPkg = MODULE_REQUIRE.resolve('geospark-ai-preset/package.json');
    const dir = join(dirname(presetPkg), 'skills', 'cn-high-school-geography-lesson-planning', 'references');
    if (existsSync(dir)) return dir;
  } catch { /* ignore */ }
  const monorepoRefs = join(HERE, '..', '..', '..', '..', '.agent-presets', 'geo-teacher', 'skills', 'cn-high-school-geography-lesson-planning', 'references');
  if (existsSync(monorepoRefs)) return monorepoRefs;
  return null;
}

/** 从教材或逆向解读 markdown 中提取所有节段落（自动跳过目录短行）。 */
export function splitTextbookSections(rawText, options = {}) {
  const minBodyChars = Number.isFinite(options.minBodyChars) ? options.minBodyChars : 100;
  const lines = String(rawText || '').replace(/\r\n/g, '\n').split('\n');
  const sections = [];
  let currentChapter = '';
  let current = null;
  const chapterRe = /^#{0,3}\s*(第[一二三四五六七八九十百\d]+章[^\n]*)$/;
  const sectionRe = /^#{0,4}\s*(第[一二三四五六七八九十百\d]+节|C\d+[SQ]\d+)\s*(.+?)\s*$/;

  const flush = (endLine) => {
    if (!current) return;
    current.endLine = endLine;
    const bodyLen = current.lines.join('\n').trim().length;
    const looksLikeToc = /\s+\d{1,3}$/.test(current.title) && bodyLen < 200;
    if (!looksLikeToc && bodyLen >= minBodyChars) {
      sections.push(current);
    }
    current = null;
  };

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i].trim();
    const cm = line.match(chapterRe);
    if (cm && !sectionRe.test(line)) {
      flush(i);
      currentChapter = cm[1].trim();
      continue;
    }
    const sm = line.match(sectionRe);
    if (sm) {
      flush(i);
      const rawTitle = sm[2].trim();
      current = {
        chapter: currentChapter,
        sectionNo: sm[1].trim(),
        title: rawTitle,
        fullHeading: `${sm[1].trim()} ${rawTitle}`,
        startLine: i + 1,
        endLine: lines.length,
        lines: [lines[i]]
      };
      continue;
    }
    if (current) current.lines.push(lines[i]);
  }
  flush(lines.length);
  return sections;
}

function extractSubheadingsAndFigures(sectionText) {
  const subheadings = [];
  const figMap = new Map();
  for (const rawLine of String(sectionText || '').split('\n')) {
    const line = rawLine.trim();
    if (!line) continue;
    const hm = line.match(/^#{2,4}\s+(.+)$/);
    if (hm) {
      subheadings.push(hm[1].trim());
    } else if (/^[一二三四五六七八九十]+、\S+/.test(line) && line.length <= 40) {
      subheadings.push(line);
    }
    const figMatches = line.matchAll(/((?:图|表)\s*\d+\.\d+)(?:\s*[^，。；（）()\n]{2,40})?/g);
    for (const m of figMatches) {
      const key = m[1].replace(/\s+/g, '');
      const label = m[0].trim();
      const prev = figMap.get(key);
      if (!prev || label.length > prev.length) {
        figMap.set(key, label);
      }
    }
  }
  return { subheadings: subheadings.slice(0, 20), figures: [...figMap.values()].slice(0, 24) };
}

/** 从课标.md 中提取指定模块的内容要求、教学提示、学业要求与学业质量水平。 */
export function extractStandardSlice(standardText, { moduleMeta, topic, standardCode }) {
  const text = String(standardText || '').replace(/\r\n/g, '\n');
  const lines = text.split('\n');

  // 找各模块边界
  const moduleStarts = [];
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i].trim();
    for (const mod of MODULE_CATALOG) {
      if (mod.standardHeader.test(line) && line.length <= 40) {
        moduleStarts.push({ mod, index: i });
      }
    }
  }
  let targetRange = { start: 0, end: lines.length, mod: moduleMeta };
  if (moduleMeta && moduleStarts.length > 0) {
    const hitIdx = moduleStarts.findIndex((entry) => entry.mod.id === moduleMeta.id);
    if (hitIdx >= 0) {
      const start = moduleStarts[hitIdx].index;
      const end = hitIdx + 1 < moduleStarts.length ? moduleStarts[hitIdx + 1].index : lines.length;
      targetRange = { start, end, mod: moduleMeta };
    }
  }

  const sliceLines = lines.slice(targetRange.start, targetRange.end);
  const requirements = [];
  const itemRe = /^(\d+\.\d+)\s+(.+)$/;
  for (const raw of sliceLines) {
    const line = raw.trim();
    const m = line.match(itemRe);
    if (m) requirements.push({ code: m[1], text: m[2].trim() });
  }

  let matchedReq = null;
  if (standardCode) {
    const cleanCode = String(standardCode).trim();
    matchedReq = requirements.find((r) => r.code === cleanCode) || null;
  }
  if (!matchedReq && topic) {
    let best = null;
    let bestScore = 0;
    for (const req of requirements) {
      const s = scoreMatch(req.text, topic);
      if (s > bestScore) {
        bestScore = s;
        best = req;
      }
    }
    if (best && bestScore >= 25) matchedReq = best;
  }

  function extractBlock(headerRe, sourceLines, maxChars = 700) {
    const idx = sourceLines.findIndex((l) => headerRe.test(l.trim()) && l.trim().length <= 30);
    if (idx < 0) return '';
    const collected = [];
    for (let i = idx + 1; i < sourceLines.length; i += 1) {
      const t = sourceLines[i].trim();
      if (/^(?:必修\s*[12]|选择性必修\s*[123]|【|#{1,3}\s|学业要求|教学提示|内容要求|学业质量)/.test(t) && collected.length > 0) {
        break;
      }
      if (t) collected.push(t);
      if (collected.join('\n').length >= maxChars) break;
    }
    return clipText(collected.join('\n'), maxChars);
  }

  const teachingTips = extractBlock(/教学提示/, sliceLines, 700);
  const academicRequirements = extractBlock(/学业要求/, sliceLines, 700);
  const qualityLevels = extractBlock(/学业质量水平/, lines, 600);

  return {
    module: targetRange.mod ? targetRange.mod.name : '',
    matchedCode: matchedReq ? matchedReq.code : (standardCode || ''),
    contentRequirement: matchedReq ? `${matchedReq.code} ${matchedReq.text}` : '',
    teachingTips,
    academicRequirements,
    qualityLevels
  };
}

function readInterpretationSlice(refsRoot, mod, topic) {
  if (!refsRoot || !mod) return null;
  const dir = join(refsRoot, 'textbooks', mod.interpretationDir);
  if (!existsSync(dir)) return null;
  const files = readdirSync(dir).filter((f) => f.endsWith('.md')).sort();
  let best = null;
  let bestScore = 0;
  for (const f of files) {
    const full = join(dir, f);
    const raw = readFileSync(full, 'utf8');
    const sections = splitTextbookSections(raw);
    for (const sec of sections) {
      const s = scoreMatch(sec.title, topic);
      if (s > bestScore) {
        bestScore = s;
        best = { file: full, heading: sec.fullHeading, text: sec.lines.join('\n') };
      }
    }
    // 也检查文件自身是否按小节命名
    const fileScore = scoreMatch(f.replace(/\.md$/i, ''), topic);
    if (fileScore > bestScore) {
      bestScore = fileScore;
      best = { file: full, heading: f.replace(/\.md$/i, ''), text: raw };
    }
  }
  if (!best || bestScore < 25) return null;
  return {
    file: best.file,
    heading: best.heading,
    excerpt: clipText(best.text, MAX_INTERP_CHARS)
  };
}

/**
 * 确定性读取本课四层真依据。
 * 返回：
 *   - { ok: true, data: { module, topic, standard, textbook, structured, interpretation, exemplarPath, sources, basisHash } }
 *   - { ok: false, code: 'MISSING_BASIS' | 'AMBIGUOUS_BASIS' | 'LESSON_BRIEF_INVALID', message, details }
 */
export function resolveLessonBasis(input = {}, options = {}) {
  const topic = typeof input.topic === 'string' ? input.topic.trim() : '';
  if (!topic) {
    return toLosslessJson({
      ok: false,
      code: 'LESSON_BRIEF_INVALID',
      message: '缺少课题名称（topic）'
    });
  }

  const rootResolved = options.curriculumRoot
    ? { path: options.curriculumRoot, source: 'override', candidates: [options.curriculumRoot] }
    : resolveCurriculumRoot({
        dshHome: options.dshHome,
        workspaceRoot: options.workspaceRoot,
        config: options.config
      });

  if (!rootResolved.path || !existsSync(rootResolved.path)) {
    return toLosslessJson({
      ok: false,
      code: 'MISSING_BASIS',
      message: '未找到本地课标与教材目录（请在 ~/.dsh/geo-teacher/config.json 配置 curriculumPath 或在工作区提供 课本与课标/）',
      details: {
        missingLayers: ['curriculumRoot', 'standard', 'textbook'],
        searchedCandidates: rootResolved.candidates || []
      }
    });
  }

  const standardFile = join(rootResolved.path, '课标.md');
  const hasStandard = existsSync(standardFile);
  const explicitModule = findModuleMeta(input.module || '');
  const candidateModules = explicitModule ? [explicitModule] : MODULE_CATALOG;

  const hits = [];
  const availableRawFiles = [];
  for (const mod of candidateModules) {
    const rawFile = locateRawTextbookFile(rootResolved.path, mod);
    if (!rawFile) continue;
    availableRawFiles.push(rawFile);
    const rawText = readFileSync(rawFile, 'utf8');
    const sections = splitTextbookSections(rawText);
    for (const sec of sections) {
      const score = scoreMatch(sec.title, topic);
      if (score >= 40) {
        hits.push({
          score,
          mod,
          rawFile,
          section: sec
        });
      }
    }
  }

  if (availableRawFiles.length === 0) {
    return toLosslessJson({
      ok: false,
      code: 'MISSING_BASIS',
      message: explicitModule
        ? `缺少对应分册原始教材文件（${explicitModule.name}：期望 ${explicitModule.rawFiles.join(' / ')}）`
        : '本地教材目录中未找到任何分册教材 Markdown 文件',
      details: {
        missingLayers: hasStandard ? ['textbook'] : ['standard', 'textbook'],
        searchedRoot: rootResolved.path
      }
    });
  }

  hits.sort((a, b) => b.score - a.score);
  if (hits.length === 0) {
    return toLosslessJson({
      ok: false,
      code: 'MISSING_BASIS',
      message: `在本地教材中未命中课题「${topic}」对应的章节，请核对课题名称或补充对应分册教材`,
      details: {
        missingLayers: hasStandard ? ['textbookSection'] : ['standard', 'textbookSection'],
        searchedRoot: rootResolved.path,
        searchedFiles: availableRawFiles
      }
    });
  }

  // 多义检测：未显式指定 module 且存在多个不同分册/节段高分接近命中时，返回 AMBIGUOUS_BASIS
  const top = hits[0];
  const closeCompetitors = hits.slice(1).filter((h) => h.score >= top.score - 8 && (h.mod.id !== top.mod.id || h.section.fullHeading !== top.section.fullHeading));
  if (!explicitModule && !input.standardCode && closeCompetitors.length > 0 && top.score < 100) {
    const candidates = [top, ...closeCompetitors].slice(0, 5).map((h) => ({
      module: h.mod.name,
      moduleId: h.mod.id,
      chapter: h.section.chapter,
      sectionTitle: h.section.fullHeading,
      file: h.rawFile,
      score: h.score
    }));
    return toLosslessJson({
      ok: false,
      code: 'AMBIGUOUS_BASIS',
      message: `课题「${topic}」在多处教材章节中同时命中，请指定 module 或 standardCode 后重试`,
      details: { candidates }
    });
  }

  if (!hasStandard) {
    return toLosslessJson({
      ok: false,
      code: 'MISSING_BASIS',
      message: `缺少课标文件（${standardFile}），已命中教材「${top.mod.name} · ${top.section.fullHeading}」但无法核验课标依据`,
      details: {
        missingLayers: ['standard'],
        searchedRoot: rootResolved.path,
        matchedTextbook: { module: top.mod.name, sectionTitle: top.section.fullHeading, file: top.rawFile }
      }
    });
  }

  const standardRaw = readFileSync(standardFile, 'utf8');
  const standard = extractStandardSlice(standardRaw, {
    moduleMeta: top.mod,
    topic,
    standardCode: input.standardCode || ''
  });

  const sectionBody = top.section.lines.join('\n');
  const { subheadings, figures } = extractSubheadingsAndFigures(sectionBody);
  const includeExcerpt = input.includeTextbookExcerpt !== false;

  // 结构化教材切片（可选增强层）
  let structured = null;
  const structuredFile = locateStructuredFile(rootResolved.path, top.mod);
  if (structuredFile) {
    const stSections = splitTextbookSections(readFileSync(structuredFile, 'utf8'));
    const stBest = stSections
      .map((s) => ({ s, score: scoreMatch(s.title, top.section.title) }))
      .sort((a, b) => b.score - a.score)[0];
    if (stBest && stBest.score >= 50) {
      structured = {
        file: structuredFile,
        heading: stBest.s.fullHeading,
        excerpt: clipText(stBest.s.lines.join('\n'), 1600)
      };
    }
  }

  // 技能内置教材逆向解读 + 适用范例路径（可选增强层）
  const refsRoot = resolveSkillReferencesRoot(options.referencesRoot);
  const interpretation = readInterpretationSlice(refsRoot, top.mod, top.section.title);
  const exemplarPath = refsRoot && existsSync(join(refsRoot, 'exemplars', top.mod.exemplar))
    ? join(refsRoot, 'exemplars', top.mod.exemplar)
    : '';

  const payload = {
    topic,
    module: top.mod.name,
    moduleId: top.mod.id,
    textbookVersion: typeof input.textbookVersion === 'string' && input.textbookVersion.trim()
      ? input.textbookVersion.trim()
      : '人教版',
    standard,
    textbook: {
      file: top.rawFile,
      chapter: top.section.chapter,
      sectionTitle: top.section.fullHeading,
      lineRange: `${top.section.startLine}-${top.section.endLine}`,
      subheadings,
      figures,
      excerpt: includeExcerpt ? clipText(sectionBody, MAX_EXCERPT_CHARS) : ''
    },
    structured,
    interpretation,
    exemplarPath,
    sources: {
      curriculumRoot: rootResolved.path,
      curriculumRootSource: rootResolved.source,
      standardFile,
      textbookFile: top.rawFile,
      structuredFile: structured ? structured.file : '',
      interpretationFile: interpretation ? interpretation.file : ''
    }
  };
  const basisHash = createHash('sha256').update(JSON.stringify(payload)).digest('hex').slice(0, 16);
  return toLosslessJson({
    ok: true,
    data: {
      ...payload,
      basisHash
    }
  });
}

/** 将命中的真依据原子落盘到指定目录，返回 basisRef 描述对象。 */
export function persistBasisSnapshot(targetDir, basisData) {
  const file = join(targetDir, 'basis.json');
  writeFileAtomic(file, toLosslessJson(basisData));
  return toLosslessJson({
    file,
    basisHash: basisData.basisHash,
    module: basisData.module,
    standardCode: (basisData.standard && basisData.standard.matchedCode) || '',
    sectionTitle: (basisData.textbook && basisData.textbook.sectionTitle) || '',
    figureCount: Array.isArray(basisData.textbook && basisData.textbook.figures) ? basisData.textbook.figures.length : 0,
    hasInterpretation: Boolean(basisData.interpretation)
  });
}

export default {
  name: 'geo-lesson-basis',
  apply() {}
};
