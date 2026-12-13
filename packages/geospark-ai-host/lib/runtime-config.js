/**
 * geospark-ai-host · 公共配置与运行时路径解析模块
 *
 * 供 geospark-ai-lesson（T1 依据读取 / T2 渲染调用 Python）、geospark-ai-preset 等业务包共同复用，
 * 避免各包重复实现 DSH_HOME、config.json、课标/教材目录与内置 Python 定位。
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';

export function resolveDshHome(env = process.env) {
  const explicit = env && typeof env.DSH_HOME === 'string' ? env.DSH_HOME.trim() : '';
  if (explicit) return resolve(explicit);
  return join(homedir(), '.dsh');
}

export function userConfigPath(dshHome = resolveDshHome()) {
  return join(dshHome, 'geo-teacher', 'config.json');
}

export function readGeoTeacherConfig(dshHome = resolveDshHome()) {
  const file = userConfigPath(dshHome);
  if (!existsSync(file)) return { config: {}, file, exists: false };
  try {
    const raw = readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
    const parsed = JSON.parse(raw);
    return {
      config: parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {},
      file,
      exists: true
    };
  } catch (error) {
    return {
      config: {},
      file,
      exists: true,
      error: String((error && error.message) || error)
    };
  }
}

function isExistingDir(p) {
  try {
    return Boolean(p) && existsSync(p) && statSync(p).isDirectory();
  } catch {
    return false;
  }
}

function expandPath(raw, baseDir) {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (trimmed === '~') return homedir();
  if (trimmed.startsWith('~/') || trimmed.startsWith('~\\')) {
    return join(homedir(), trimmed.slice(2));
  }
  return isAbsolute(trimmed) ? resolve(trimmed) : resolve(baseDir || process.cwd(), trimmed);
}

/**
 * 解析本地课标与教材根目录（优先级：显式 config > 用户 config.json > 工作区 课本与课标/）。
 * 返回 { path, source, candidates }，未命中时 path 为 null。
 */
export function resolveCurriculumRoot(options = {}) {
  const dshHome = options.dshHome || resolveDshHome(options.env);
  const workspaceRoot = typeof options.workspaceRoot === 'string' && options.workspaceRoot.trim()
    ? resolve(options.workspaceRoot.trim())
    : '';
  const explicit = options.config && typeof options.config === 'object' ? options.config : {};
  const userLoaded = readGeoTeacherConfig(dshHome);
  const userCfg = userLoaded.config || {};

  const candidates = [];
  if (explicit.curriculumPath) {
    candidates.push({ path: expandPath(explicit.curriculumPath, workspaceRoot || dshHome), source: 'plugin-config' });
  }
  if (userCfg.curriculumPath) {
    candidates.push({ path: expandPath(userCfg.curriculumPath, dirname(userLoaded.file)), source: 'user-config' });
  }
  if (workspaceRoot) {
    candidates.push({ path: join(workspaceRoot, '课本与课标'), source: 'workspace' });
  }
  const cwdCandidate = join(process.cwd(), '课本与课标');
  if (!candidates.some((c) => c.path.toLowerCase() === cwdCandidate.toLowerCase())) {
    candidates.push({ path: cwdCandidate, source: 'cwd' });
  }

  for (const item of candidates) {
    if (isExistingDir(item.path)) {
      return { path: item.path, source: item.source, candidates: candidates.map((c) => c.path) };
    }
  }
  return { path: null, source: 'missing', candidates: candidates.map((c) => c.path) };
}

function findDesktopInstallLocation(env = process.env) {
  const exe = env && typeof env.DSH_NODE_EXECUTABLE === 'string' ? env.DSH_NODE_EXECUTABLE.trim() : '';
  if (exe && existsSync(exe)) return dirname(exe);
  if (process.platform !== 'win32') return '';
  for (const key of [
    'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
    'HKLM\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall'
  ]) {
    try {
      const output = execFileSync('reg.exe', ['query', key, '/s', '/f', 'DeepSeek Harness', '/d'], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore']
      });
      const block = output.split(/\r?\n\r?\n/).find((part) => /DisplayName\s+REG_SZ\s+DeepSeek Harness/i.test(part));
      const keyLine = block && (block.match(/^(HKEY_[^\r\n]+)$/m) || [])[1];
      if (!keyLine) continue;
      const full = execFileSync('reg.exe', ['query', keyLine], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore']
      });
      const loc = (full.match(/InstallLocation\s+REG_SZ\s+(.+?)\s*$/im) || [])[1];
      if (loc && existsSync(loc.trim())) return loc.trim();
    } catch {
      continue;
    }
  }
  return '';
}

/**
 * 定位 DSH 内置 Python 可执行文件（安装包内置 runtime > $DSH_HOME/dsh-runtimes > 系统 PATH）。
 */
export function resolveEmbeddedPython(options = {}) {
  const env = options.env || process.env;
  const dshHome = options.dshHome || resolveDshHome(env);
  const roots = [];

  const installDir = options.installDir || findDesktopInstallLocation(env);
  if (installDir) {
    roots.push({ dir: join(installDir, 'resources', 'runtime', 'primary-runtime'), source: 'desktop-runtime' });
  }
  const legacyRoot = join(dshHome, 'dsh-runtimes');
  if (isExistingDir(legacyRoot)) {
    for (const entry of readdirSync(legacyRoot, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        roots.push({ dir: join(legacyRoot, entry.name), source: 'dsh-runtimes' });
      }
    }
  }

  const relCandidates = process.platform === 'win32'
    ? [
        join('dependencies', 'python', 'python.exe'),
        join('python', 'python.exe'),
        join('bin', 'python.exe')
      ]
    : [
        join('dependencies', 'python', 'bin', 'python3'),
        join('python', 'bin', 'python3'),
        join('bin', 'python3')
      ];

  for (const root of roots) {
    for (const rel of relCandidates) {
      const full = join(root.dir, rel);
      if (existsSync(full)) return { executable: full, source: root.source };
    }
  }
  return { executable: process.platform === 'win32' ? 'python' : 'python3', source: 'path' };
}
