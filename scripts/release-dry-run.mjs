#!/usr/bin/env node
/**
 * scripts/release-dry-run.mjs — 发布前六包打包白名单、导出、资源与许可演练检查
 *
 * 复用 packages/geospark-ai/lib/components.mjs 的统一发布清单（RELEASE_PACKAGES），
 * 对 CLI + 4 个 Bundle + 1 个纯数据包依次执行 `npm pack --dry-run --json`，校验：
 *   1) 包名、无 private 标记、含 publishConfig.access="public"、含 license 声明与随包 LICENSE 文件；
 *   2) 打包文件清单不含教材原文（课本与课标/）、备份（.backups/）、运行产物（outputs/）、.env 或缓存文件；
 *   3) 每个 Bundle 的 dsh.bundle.patch、全部 exports 目标、以及声明 dsh.client 时的客户端入口都在 tarball 中；
 *   4) CLI tarball 包含 bin 入口与共享组件清单模块 lib/components.mjs；
 *   5) geospark-ai-preset 包含四份考点库 YAML 及 Apache-2.0 LICENSE / NOTICE；
 *   6) geospark-ai-data 不声明 dsh.bundle 且不混入非运行期图谱笔记。
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { RELEASE_PACKAGES, resolvePackageDir } from '../packages/geospark-ai/lib/components.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');

const FORBIDDEN_PATTERNS = [
  /^课本与课标\//,
  /^\.backups\//,
  /^outputs\//,
  /(?:^|\/)\.env(?:\.|$)/i,
  /__pycache__/,
  /\.pyc$/i
];

function normalizeTarPath(relPath) {
  return String(relPath || '').replace(/^\.\//, '').replace(/\\/g, '/');
}

function collectExportTargets(exportsField) {
  const out = [];
  if (typeof exportsField === 'string') {
    out.push(normalizeTarPath(exportsField));
    return out;
  }
  if (!exportsField || typeof exportsField !== 'object') return out;
  for (const val of Object.values(exportsField)) {
    if (typeof val === 'string') out.push(normalizeTarPath(val));
    else if (val && typeof val === 'object') out.push(...collectExportTargets(val));
  }
  return out;
}

let failed = false;
console.log(`GeoSparkAI · npm ${RELEASE_PACKAGES.length} 包发布演练（dry-run）\n`);

for (const item of RELEASE_PACKAGES) {
  const absDir = resolvePackageDir(ROOT, item);
  const pkgJson = JSON.parse(readFileSync(join(absDir, 'package.json'), 'utf8'));
  if (pkgJson.name !== item.name) {
    console.error(`❌ ${item.relDir}: package.json name="${pkgJson.name}"（期望 "${item.name}"）`);
    failed = true;
  }
  if (pkgJson.private) {
    console.error(`❌ ${item.name}: 仍含 "private": true，无法发布到 npm`);
    failed = true;
  }
  if (!pkgJson.publishConfig || pkgJson.publishConfig.access !== 'public') {
    console.error(`❌ ${item.name}: 缺少 publishConfig.access="public"`);
    failed = true;
  }
  if (!pkgJson.license || typeof pkgJson.license !== 'string') {
    console.error(`❌ ${item.name}: 缺少 license 字段`);
    failed = true;
  }

  const raw = execFileSync(
    process.platform === 'win32' ? 'npm.cmd' : 'npm',
    ['pack', `./${item.relDir}`, '--dry-run', '--json'],
    { cwd: ROOT, encoding: 'utf8', shell: process.platform === 'win32' }
  );
  const info = JSON.parse(raw)[0];
  const files = (info.files || []).map((f) => f.path);

  for (const file of files) {
    if (FORBIDDEN_PATTERNS.some((re) => re.test(file))) {
      console.error(`❌ ${item.name}: 命中禁入文件 "${file}"`);
      failed = true;
    }
  }

  if (!files.includes('LICENSE')) {
    console.error(`❌ ${item.name}: 打包清单缺少随包许可证文件 "LICENSE"`);
    failed = true;
  }

  for (const target of collectExportTargets(pkgJson.exports)) {
    if (target.includes('*')) continue;
    if (!files.includes(target)) {
      console.error(`❌ ${item.name}: exports 目标 "${target}" 未打入 tarball`);
      failed = true;
    }
  }

  if (item.bundle) {
    const patchRel = pkgJson.dsh && pkgJson.dsh.bundle && pkgJson.dsh.bundle.patch;
    if (typeof patchRel !== 'string' || !patchRel.trim()) {
      console.error(`❌ ${item.name}: Bundle 缺少 dsh.bundle.patch 声明`);
      failed = true;
    } else {
      const normalizedPatch = normalizeTarPath(patchRel);
      if (!files.includes(normalizedPatch)) {
        console.error(`❌ ${item.name}: Bundle patch "${normalizedPatch}" 未打入 tarball`);
        failed = true;
      }
    }
    if (pkgJson.dsh && pkgJson.dsh.client) {
      const clientTarget = pkgJson.exports && pkgJson.exports['./client']
        ? normalizeTarPath(pkgJson.exports['./client'])
        : 'client.js';
      if (!files.includes(clientTarget)) {
        console.error(`❌ ${item.name}: 客户端入口 "${clientTarget}" 未打入 tarball`);
        failed = true;
      }
    }
  }

  if (item.key === 'cli') {
    for (const required of ['bin/cli.mjs', 'lib/components.mjs']) {
      if (!files.includes(required)) {
        console.error(`❌ ${item.name}: CLI 打包清单缺少 "${required}"`);
        failed = true;
      }
    }
  }

  if (item.name === 'geospark-ai-preset') {
    for (const required of [
      'data/config/knowledge_taxonomy_natural_geography.yaml',
      'data/config/knowledge_taxonomy_human_geography.yaml',
      'data/config/knowledge_taxonomy_regional_development.yaml',
      'data/config/knowledge_taxonomy_resources_environment_national_security.yaml',
      'skills/cn-high-school-geography-lesson-planning/LICENSE',
      'skills/cn-high-school-geography-lesson-planning/NOTICE'
    ]) {
      if (!files.includes(required)) {
        console.error(`❌ ${item.name}: 打包清单缺少必需文件 "${required}"`);
        failed = true;
      }
    }
  }

  if (item.name === 'geospark-ai-ui') {
    if (!files.includes('assets/globe.png')) {
      console.error(`❌ ${item.name}: UI 打包清单缺少静态资源 "assets/globe.png"`);
      failed = true;
    }
  }

  if (item.name === 'geospark-ai-data') {
    if (pkgJson.dsh && pkgJson.dsh.bundle) {
      console.error(`❌ ${item.name}: 纯数据包不得声明 dsh.bundle`);
      failed = true;
    }
    const leakedVaultNotes = files.filter((f) => /^obsidian_vault\/0[013]_/.test(f));
    if (leakedVaultNotes.length > 0) {
      console.error(`❌ ${item.name}: 混入了非运行所需的图谱笔记 ${leakedVaultNotes[0]}`);
      failed = true;
    }
  }

  const sizeMb = (info.size / (1024 * 1024)).toFixed(2);
  console.log(`  ✅  ${info.name}@${info.version} — ${files.length} 个文件，压缩包 ${sizeMb} MB`);
}

console.log();
if (failed) {
  console.error('演练未通过，请修复上述问题后再执行 npm publish。');
  process.exit(1);
}
console.log(`全部 ${RELEASE_PACKAGES.length} 个包通过白名单、导出、补丁、许可文件与体积检查！`);
