#!/usr/bin/env node
/**
 * scripts/lesson-t0-profile.mjs —— 创建/刷新课程方案 T0 的独立桌面测试 profile
 *
 * 目的（开始开发.md「测试配置」+ 实施规格 §T0）：课程运行时验收使用独立 DSH_HOME，
 * 不改动日常桌面 profile。本脚本：
 *   1. 在 <DSH_HOME>（默认 %TEMP%/geospark-lesson-t0-home）下用内置模板初始化 lesson-t0 profile；
 *   2. 把本仓库的 preset / UI / 数据包 / 课程包写为 link: 依赖并列入 dsh.profile.bundles；
 *   3. 使用安装包内置 pnpm 生成 profile node_modules；
 *   4. 复制 <日常 DSH_HOME>/.credentials.yaml 到测试 home（模型路由需要），只复制凭据文件，不复制会话。
 *
 * 然后启动并取得带 token 的根 URL（启动输出行 dsh web: http://127.0.0.1:3187/?token=...），
 * 再运行 node scripts/lesson-t0-runtime.mjs --url "<该 URL>"。
 *
 * 环境变量：
 *   DSH_HOME              测试 home（默认 %TEMP%/geospark-lesson-t0-home）
 *   DSH_NODE_EXECUTABLE   运行中的 Electron 可执行文件（Desktop 会话内已注入）
 *   DSH_CREDENTIALS_SOURCE 日常凭据文件（默认 ~/.dsh/.credentials.yaml）
 */
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = resolve(HERE, '..');
const DSH_HOME = process.env.DSH_HOME || join(tmpdir(), 'geospark-lesson-t0-home');
const DAILY_HOME = join(homedir(), '.dsh');
const PROFILE = 'lesson-t0';

const MANAGED = [
  { name: 'geospark-ai-preset', rel: join('.agent-presets', 'geo-teacher') },
  { name: 'geospark-ai-ui', rel: join('packages', 'dsh-geo-teacher-ui') },
  { name: 'geospark-ai-data', rel: join('packages', 'dsh-geo-teacher-data') },
  { name: 'geospark-ai-lesson', rel: join('packages', 'geospark-ai-lesson') }
];

function fail(message) {
  console.error('\u274c ' + message);
  process.exit(1);
}

function runCli(args) {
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

if (!existsSync(join(PROJECT_ROOT, 'packages', 'geospark-ai-lesson', 'cordis.patch.yml'))) {
  fail('未找到课程包：' + join(PROJECT_ROOT, 'packages', 'geospark-ai-lesson'));
}
mkdirSync(join(DSH_HOME, 'profiles'), { recursive: true });

runCli(['--profile', PROFILE, '--from-default-profile', 'web', '--dump-config']);
const profileDir = join(DSH_HOME, 'profiles', PROFILE);
const manifestFile = join(profileDir, 'package.json');
if (!existsSync(manifestFile)) fail('profile 初始化失败：' + manifestFile);
const manifest = JSON.parse(readFileSync(manifestFile, 'utf8'));
manifest.dependencies = manifest.dependencies || {};
for (const pkg of MANAGED) {
  const local = join(PROJECT_ROOT, pkg.rel);
  if (!existsSync(join(local, 'package.json'))) fail('本地包缺失：' + local);
  manifest.dependencies[pkg.name] = 'link:' + local.replace(/\\/g, '/');
}
const bundles = new Set((((manifest.dsh || {}).profile || {}).bundles) || []);
for (const name of ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app']) bundles.add(name);
for (const pkg of MANAGED) if (pkg.name !== 'geospark-ai-data') bundles.add(pkg.name);
manifest.dsh = { ...(manifest.dsh || {}), profile: { ...((manifest.dsh || {}).profile || {}), bundles: [...bundles] } };
writeFileSync(manifestFile, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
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
console.log('\u2705 profile 依赖已安装（link 模式）：' + MANAGED.map((pkg) => pkg.name).join('、'));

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
