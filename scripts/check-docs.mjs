#!/usr/bin/env node
/**
 * check-docs.mjs — 确定性文档与开发技能完整性检查
 *
 * 替代散落在开发技能与规范文档中的手工核对规则：
 * 1. docs/ 下无双后缀（.md.md）文件
 * 2. docs/、.agents/skills/、README.md 中无硬编码本机路径（file:///<drive>:/）
 * 3. docs/、.agents/skills/、README.md 中所有相对 Markdown 链接可达
 * 4. docs/ 下全部 .md 文件均已在 docs/README.md 索引
 * 5. 现行文档与开发技能中不出现已退役标识（@geo-edu/dsh-geo-teacher-preset、双副本哈希、未标退役的 agent.cordis.yml）
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const DEFAULT_ROOT = join(__dirname, '..');

function walkMd(dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name === '.git' || e.name === 'obsidian_vault') continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) walkMd(p, out);
    else if (e.name.toLowerCase().endsWith('.md')) out.push(p);
  }
  return out;
}

function toPosixRel(root, absPath) {
  return absPath.slice(root.length + 1).replace(/\\/g, '/');
}

function stripFencedCodeBlocks(text) {
  return text.replace(/```[\s\S]*?```/g, (m) => m.replace(/[^\n]/g, ' '));
}

export function checkDocsIntegrity(projectRoot = DEFAULT_ROOT) {
  const docsDir = join(projectRoot, 'docs');
  const devSkillsDir = join(projectRoot, '.agents', 'skills');
  const readmePath = join(projectRoot, 'README.md');

  const docsFiles = walkMd(docsDir);
  const skillFiles = walkMd(devSkillsDir);
  const allFiles = [...docsFiles, ...skillFiles, ...(existsSync(readmePath) ? [readmePath] : [])];

  const doubleExt = [];
  const absPaths = [];
  const brokenLinks = [];
  const unindexed = [];
  const staleRefs = [];

  const exemptStale = new Set([
    'docs/engineering/决策记录.md',
  ]);

  const absFileRe = /file:\/\/\/[a-zA-Z]:\//g;
  const linkRe = /!?\[[^\]]*\]\(([^)\s]+)\)/g;
  const retiredAlwaysRe = /@geo-edu\/dsh-geo-teacher-preset|双副本哈希/;
  const retiredCordisRe = /agent\.cordis\.yml/;
  const retiredContextRe = /已退役|禁用|不依赖|旧|移除|归档/;

  for (const abs of allFiles) {
    const rel = toPosixRel(projectRoot, abs);
    if (/\.md\.md$/i.test(rel)) doubleExt.push(rel);

    const raw = readFileSync(abs, 'utf8');
    const clean = stripFencedCodeBlocks(raw);

    const absMatches = clean.match(absFileRe);
    if (absMatches) absPaths.push(`${rel} (${absMatches.length})`);

    let m;
    linkRe.lastIndex = 0;
    while ((m = linkRe.exec(clean)) !== null) {
      const rawTarget = m[1].replace(/^<|>$/g, '');
      const targetPath = rawTarget.split('#')[0].split('?')[0];
      if (!targetPath) continue;
      if (/^(https?:|mailto:|file:|data:|#)/i.test(rawTarget)) continue;
      let decoded = targetPath;
      try { decoded = decodeURIComponent(targetPath); } catch {}
      const resolved = resolve(dirname(abs), decoded);
      if (!existsSync(resolved)) {
        brokenLinks.push(`${rel} -> ${rawTarget}`);
      }
    }

    if (!exemptStale.has(rel)) {
      const lines = raw.split(/\r?\n/);
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        const alwaysHit = line.match(retiredAlwaysRe);
        if (alwaysHit) {
          staleRefs.push(`${rel}:${i + 1} (${alwaysHit[0]})`);
        }
        if (retiredCordisRe.test(line) && !retiredContextRe.test(line)) {
          staleRefs.push(`${rel}:${i + 1} (agent.cordis.yml)`);
        }
      }
    }
  }

  const docsReadmePath = join(docsDir, 'README.md');
  if (existsSync(docsReadmePath)) {
    const idxText = readFileSync(docsReadmePath, 'utf8');
    for (const abs of docsFiles) {
      const rel = toPosixRel(projectRoot, abs);
      if (rel === 'docs/README.md') continue;
      const sub = rel.slice('docs/'.length);
      if (!idxText.includes(sub)) unindexed.push(rel);
    }
  }

  return {
    scannedCount: allFiles.length,
    doubleExt,
    absPaths,
    brokenLinks,
    unindexed,
    staleRefs,
    ok:
      doubleExt.length === 0 &&
      absPaths.length === 0 &&
      brokenLinks.length === 0 &&
      unindexed.length === 0 &&
      staleRefs.length === 0,
  };
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  const report = checkDocsIntegrity(DEFAULT_ROOT);
  console.log(JSON.stringify(report, null, 2));
  process.exit(report.ok ? 0 : 1);
}
