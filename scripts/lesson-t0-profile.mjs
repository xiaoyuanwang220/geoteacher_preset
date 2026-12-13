#!/usr/bin/env node
/**
 * scripts/lesson-t0-profile.mjs —— 创建/刷新独立桌面测试 profile（复用 CLI 统一组件清单）
 *
 * 目的（开始开发.md「测试配置」+ 工作台 Bundle 底座开发任务书）：
 *   运行时验收使用独立 DSH_HOME，不改动日常桌面 profile。本脚本：
 *   1. 在 <DSH_HOME>（默认 %TEMP%/geospark-lesson-t0-home）下用内置模板初始化 profile（默认 lesson-t0）；
 *   2. 复用 packages/geospark-ai/bin/cli.mjs 的统一清单与 buildDesiredManifest 写入依赖与 bundles；
 *   3. 使用安装包内置 pnpm 生成 profile node_modules 并执行 verifyProfileInstallation 校验；
 *   4. 复制 <日常 DSH_HOME>/.credentials.yaml 到测试 home（模型路由需要），只复制凭据文件，不复制会话。
 *
 * 可选参数：
 *   --profile <name>         目标 profile 名（默认 lesson-t0）
 *   --tarball-dir <dir>      改用离线 tarball 安装而非 link 模式
 *   --host-only              仅装配 geospark-ai-host 与 DSH 内置包（用于验证宿主层独立加载）
 *   --no-data                不安装可选真题数据包
 *
 * 环境变量：
 *   DSH_HOME                 测试 home（默认 %TEMP%/geospark-lesson-t0-home）
 *   DSH_NODE_EXECUTABLE      运行中的 Electron 可执行文件（或手动指向 DeepSeek Harness.exe）
 *   DSH_CREDENTIALS_SOURCE   日常凭据文件（默认 ~/.dsh/.credentials.yaml）
 */
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  MANAGED_PACKAGES,
  buildDesiredManifest,
  resolvePackageDir,
  verifyProfileInstallation
} from '../packages/geospark-ai/bin/cli.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = resolve(HERE, '..');
const DSH_HOME = process.env.DSH_HOME || join(tmpdir(), 'geospark-lesson-t0-home');
const DAILY_HOME = join(homedir(), '.dsh');

const rawArgs = process.argv.slice(2);
let PROFILE = 'lesson-t0';
let TARBALL_DIR = '';
let HOST_ONLY = false;
let NO_DATA = false;
for (let i = 0; i < rawArgs.length; i += 1) {
  const arg = rawArgs[i];
  if (arg === '--profile' && rawArgs[i + 1]) { PROFILE = rawArgs[++i]; continue; }
  if (arg === '--tarball-dir' && rawArgs[i + 1]) { TARBALL_DIR = resolve(rawArgs[++i]); continue; }
  if (arg === '--host-only') { HOST_ONLY = true; continue; }
  if (arg === '--no-data') { NO_DATA = true; continue; }
}

function fail(message) {
  console.error('\u274c ' + message);
  process.exit(1);
}

function runDshCli(args) {
  const executable = process.env.DSH_NODE_EXECUTABLE;
  if (!executable || !existsSync(executable)) fail('缺少 DSH_NODE_EXECUTABLE（应在 DSH 会话内运行；或手动指向 DeepSeek Harness.exe）');
  // bin.js 位于 app.asar 归档内：普通 Node 的 existsSync 看不到它，但 ELECTRON_RUN_AS_NODE 下
  // 的 Electron 是 asar-aware，可直接作为入口执行；因此这里只做 spawn，不做存在性预检。
  const bin = join(dirname(executable), 'resources', 'app.asar', 'dsh', 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js');
  const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1', DSH_HOME };
  const result = spawnSync(executable, [bin, ...args], { env, encoding: 'utf8', timeout: 10 * 60 * 1000, windowsHide: true });
  if (result.error) fail('无法启动 DSH CLI：' + result.error.message);
  if (result.status !== 0) fail('DSH CLI 失败（' + args.join(' ') + '）：' + String(result.stderr || result.stdout || '').slice(-800));
  return { bin, stdout: String(result.stdout || ''), stderr: String(result.stderr || '') };
}

const hostPkg = MANAGED_PACKAGES.find((pkg) => pkg.key === 'host');
const activeTargets = HOST_ONLY
  ? (hostPkg ? [hostPkg] : [])
  : MANAGED_PACKAGES.filter((pkg) => !(NO_DATA && pkg.optionalData));

if (!TARBALL_DIR) {
  for (const pkg of activeTargets) {
    const localDir = resolvePackageDir(PROJECT_ROOT, pkg);
    if (!existsSync(join(localDir, 'package.json'))) fail('本地包缺失：' + localDir);
    if (pkg.bundle && !existsSync(join(localDir, 'cordis.patch.yml'))) fail('本地 Bundle 缺少 cordis.patch.yml：' + localDir);
  }
}

mkdirSync(join(DSH_HOME, 'profiles'), { recursive: true });
runDshCli(['--profile', PROFILE, '--from-default-profile', 'web', '--dump-config']);

const profileDir = join(DSH_HOME, 'profiles', PROFILE);
const manifestFile = join(profileDir, 'package.json');
if (!existsSync(manifestFile)) fail('profile 初始化失败：' + manifestFile);

const baseManifest = JSON.parse(readFileSync(manifestFile, 'utf8'));
baseManifest.dsh = { ...(baseManifest.dsh || {}) };
baseManifest.dsh.profile = { ...(baseManifest.dsh.profile || {}) };
const baseBundles = Array.isArray(baseManifest.dsh.profile.bundles) ? [...baseManifest.dsh.profile.bundles] : [];
for (const builtin of ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app']) {
  if (!baseBundles.includes(builtin)) baseBundles.push(builtin);
}
baseManifest.dsh.profile.bundles = baseBundles;

let desiredManifest;
if (HOST_ONLY) {
  desiredManifest = JSON.parse(JSON.stringify(baseManifest));
  desiredManifest.dependencies = { ...(desiredManifest.dependencies || {}) };
  if (hostPkg) {
    desiredManifest.dependencies[hostPkg.name] = TARBALL_DIR
      ? buildDesiredManifest(baseManifest, { tarballDir: TARBALL_DIR, noData: true }).dependencies[hostPkg.name]
      : 'link:' + resolvePackageDir(PROJECT_ROOT, hostPkg).replace(/\\/g, '/');
    if (!desiredManifest.dsh.profile.bundles.includes(hostPkg.name)) {
      desiredManifest.dsh.profile.bundles.push(hostPkg.name);
    }
  }
} else {
  desiredManifest = buildDesiredManifest(baseManifest, {
    linkDir: TARBALL_DIR ? '' : PROJECT_ROOT,
    tarballDir: TARBALL_DIR,
    noData: NO_DATA,
    tag: 'latest'
  });
}

writeFileSync(manifestFile, JSON.stringify(desiredManifest, null, 2) + '\n', 'utf8');
console.log('\u2705 测试 profile 清单已写入：' + manifestFile);

const executable = process.env.DSH_NODE_EXECUTABLE || '';
const pnpmCandidates = [
  join(dirname(executable), 'resources', 'runtime', 'primary-runtime', 'dependencies', 'pnpm', 'bin', 'pnpm.cjs'),
  join(dirname(executable), 'resources', 'runtime', 'primary-runtime', 'dependencies', 'pnpm', 'bin', 'pnpm.mjs')
];
const pnpm = pnpmCandidates.find((candidate) => existsSync(candidate));
if (!pnpm) fail('未找到安装包内置 pnpm（候选：' + pnpmCandidates.join('、') + '）');
const installed = spawnSync(process.execPath, [pnpm, 'install', '--prefer-offline', '--no-frozen-lockfile'], { cwd: profileDir, env: { ...process.env, DSH_HOME }, encoding: 'utf8', timeout: 10 * 60 * 1000 });
if (installed.status !== 0) fail('pnpm install 失败：' + String(installed.stderr || installed.stdout || '').slice(-1000));

if (!HOST_ONLY) {
  const verified = verifyProfileInstallation(profileDir, {
    linkDir: TARBALL_DIR ? '' : PROJECT_ROOT,
    tarballDir: TARBALL_DIR,
    noData: NO_DATA
  });
  if (verified.problems.length > 0) {
    fail('profile 安装后校验失败：\n  - ' + verified.problems.join('\n  - '));
  }
}

const modeLabel = TARBALL_DIR ? `tarball 模式 (${TARBALL_DIR})` : 'link 模式';
console.log(`\u2705 profile 依赖已安装（${modeLabel}${HOST_ONLY ? ' · host-only' : ''}）：${activeTargets.map((pkg) => pkg.name).join('、')}`);

const credentialsSource = process.env.DSH_CREDENTIALS_SOURCE || join(DAILY_HOME, '.credentials.yaml');
if (existsSync(credentialsSource)) {
  copyFileSync(credentialsSource, join(DSH_HOME, '.credentials.yaml'));
  console.log('\u2705 已复制凭据文件到测试 home：' + join(DSH_HOME, '.credentials.yaml'));
} else {
  console.warn('\u26a0\ufe0f 未找到日常凭据文件 ' + credentialsSource + '；模型请求可能因缺少凭据失败（web profile 使用托管凭据）');
}

console.log('');
console.log('下一步：');
console.log('  1. 设置 DSH_HOME=' + DSH_HOME + ' 并启动测试 Web 实例（--profile ' + PROFILE + ' --no-open --port 3187）；');
console.log('  2. 从启动输出复制 dsh web 行里的完整 URL（含 token）；');
console.log('  3. node scripts/lesson-t0-runtime.mjs --url "<该 URL>" [--with-default-probe]');
