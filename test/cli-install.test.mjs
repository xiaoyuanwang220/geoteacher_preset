// geospark-ai CLI 一键安装 / 升级 / 检查 / 卸载、旧版迁移、故障回退与真实 tarball 安装测试
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  MANAGED_PACKAGES,
  MIRROR_REGISTRY,
  RELEASE_PACKAGES,
  buildDesiredManifest,
  parseCliArgs,
  runCli,
  verifyProfileInstallation
} from '../packages/geospark-ai/bin/cli.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '..');

test('统一组件清单：涵盖 6 个发布单位与 4 个业务相关 Bundle（纯数据包非 Bundle）', () => {
  assert.deepEqual(
    RELEASE_PACKAGES.map((p) => p.name),
    [
      'geospark-ai',
      'geospark-ai-host',
      'geospark-ai-preset',
      'geospark-ai-lesson',
      'geospark-ai-ui',
      'geospark-ai-data'
    ]
  );
  assert.deepEqual(
    MANAGED_PACKAGES.filter((p) => p.bundle).map((p) => p.name),
    ['geospark-ai-host', 'geospark-ai-preset', 'geospark-ai-lesson', 'geospark-ai-ui']
  );
  assert.deepEqual(
    MANAGED_PACKAGES.filter((p) => !p.bundle).map((p) => p.name),
    ['geospark-ai-data']
  );
});

test('parseCliArgs：支持 install/update/check/uninstall、--mirror、--no-data、--tarball-dir 与 --link', () => {
  const a = parseCliArgs(['install', '--mirror', '--yes']);
  assert.equal(a.action, 'install');
  assert.equal(a.registry, MIRROR_REGISTRY);
  assert.equal(a.yes, true);

  const b = parseCliArgs(['update', '--no-data', '-y']);
  assert.equal(b.action, 'update');
  assert.equal(b.noData, true);
  assert.equal(b.yes, true);

  const c = parseCliArgs(['--uninstall', '--profile', 'demo', '--yes']);
  assert.equal(c.action, 'uninstall');
  assert.equal(c.profile, 'demo');
  assert.equal(c.yes, true);

  const d = parseCliArgs(['install', '--tarball-dir', './dist-tgz', '--yes'], { linkDir: REPO_ROOT });
  assert.equal(d.linkDir, '');
  assert.equal(d.tarballDir, resolve('./dist-tgz'));
});

test('buildDesiredManifest：写入全部 4 个 Bundle 与数据包、保留第三方与相对顺序、重复执行幂等、支持 --no-data', () => {
  const before = {
    name: 'dsh-profile-desktop',
    private: true,
    dependencies: {
      '@geo-edu/dsh-geo-teacher-preset': 'link:/old/preset',
      '@geo-edu/dsh-geo-teacher-ui': 'link:/old/ui',
      '@geo-edu/dsh-geo-teacher-data': 'link:/old/data',
      '@geo-edu/dsh-modelcheck': 'link:/private/modelcheck',
      'third-party-bundle': '^1.0.0'
    },
    dsh: {
      profile: {
        bundles: [
          '@deepseek-ai/dsh-base',
          '@deepseek-ai/dsh-web-app',
          'third-party-bundle',
          '@geo-edu/dsh-geo-teacher-preset',
          '@geo-edu/dsh-geo-teacher-ui',
          '@geo-edu/dsh-geo-teacher-data'
        ]
      }
    }
  };

  const after = buildDesiredManifest(before, { tag: 'latest', noData: false, linkDir: '' });
  assert.deepEqual(after.dependencies, {
    '@geo-edu/dsh-modelcheck': 'link:/private/modelcheck',
    'third-party-bundle': '^1.0.0',
    'geospark-ai-host': 'latest',
    'geospark-ai-preset': 'latest',
    'geospark-ai-lesson': 'latest',
    'geospark-ai-ui': 'latest',
    'geospark-ai-data': 'latest'
  });
  assert.deepEqual(after.dsh.profile.bundles, [
    '@deepseek-ai/dsh-base',
    '@deepseek-ai/dsh-web-app',
    'third-party-bundle',
    'geospark-ai-host',
    'geospark-ai-preset',
    'geospark-ai-lesson',
    'geospark-ai-ui'
  ]);
  assert.equal(after.dsh.profile.bundles.includes('geospark-ai-data'), false, '纯数据包绝不可列入 bundles');

  // 连续执行两次结果完全一致，不增加重复项
  const twice = buildDesiredManifest(after, { tag: 'latest', noData: false, linkDir: '' });
  assert.deepEqual(twice, after);

  // --no-data 模式去掉可选数据，其他装配与第三方包保留
  const noDataManifest = buildDesiredManifest(after, { tag: 'latest', noData: true, linkDir: '' });
  assert.equal('geospark-ai-data' in noDataManifest.dependencies, false);
  assert.equal(noDataManifest.dependencies['geospark-ai-host'], 'latest');
  assert.equal(noDataManifest.dependencies['geospark-ai-preset'], 'latest');
  assert.equal(noDataManifest.dependencies['geospark-ai-lesson'], 'latest');
  assert.equal(noDataManifest.dependencies['geospark-ai-ui'], 'latest');
  assert.equal(noDataManifest.dependencies['third-party-bundle'], '^1.0.0');
  assert.deepEqual(noDataManifest.dsh.profile.bundles, after.dsh.profile.bundles);
});

test('隔离 DSH_HOME 端到端闭环：旧版升级 → 重复安装幂等 → --no-data → check → uninstall 保留个人配置、课程产物与第三方组件', () => {
  const fakeHome = mkdtempSync(join(tmpdir(), 'geospark-cli-e2e-'));
  try {
    const profileDir = join(fakeHome, 'profiles', 'desktop');
    const userGeoDir = join(fakeHome, 'geo-teacher');
    const lessonTaskDir = join(userGeoDir, 'lesson-tasks', 'lesson-sample-1');
    const thirdPartyDir = join(fakeHome, 'third-party-plugin');
    mkdirSync(profileDir, { recursive: true });
    mkdirSync(lessonTaskDir, { recursive: true });
    mkdirSync(thirdPartyDir, { recursive: true });
    writeFileSync(join(userGeoDir, 'config.json'), JSON.stringify({ outputPath: './my-outputs' }));
    writeFileSync(join(lessonTaskDir, 'task.json'), JSON.stringify({ id: 'lesson-sample-1', phase: 'researching' }));
    writeFileSync(join(thirdPartyDir, 'package.json'), JSON.stringify({
      name: 'third-party-helper',
      version: '1.0.0',
      main: 'index.js'
    }, null, 2));
    writeFileSync(join(thirdPartyDir, 'index.js'), 'export default {};\n');

    // 模拟旧版 profile：仅有 preset + ui + data（无 host 与 lesson）+ 用户第三方依赖
    writeFileSync(join(profileDir, 'package.json'), JSON.stringify({
      name: 'dsh-profile-desktop',
      private: true,
      dependencies: {
        'third-party-helper': 'link:' + thirdPartyDir.replace(/\\/g, '/'),
        'geospark-ai-preset': 'link:' + join(REPO_ROOT, '.agent-presets', 'geo-teacher').replace(/\\/g, '/'),
        'geospark-ai-ui': 'link:' + join(REPO_ROOT, 'packages', 'dsh-geo-teacher-ui').replace(/\\/g, '/'),
        'geospark-ai-data': 'link:' + join(REPO_ROOT, 'packages', 'dsh-geo-teacher-data').replace(/\\/g, '/')
      },
      dsh: {
        profile: {
          bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', 'third-party-helper', 'geospark-ai-preset', 'geospark-ai-ui']
        }
      }
    }, null, 2));

    const logs = [];
    const upgradeCode = runCli(['update', '--link', REPO_ROOT, '--yes'], {
      dshHome: fakeHome,
      skipVersionCheck: true,
      stdout: (s) => logs.push(s),
      stderr: (s) => logs.push(s)
    });
    assert.equal(upgradeCode, 0, '旧版升级应成功退出：\n' + logs.join('\n'));

    const verified = verifyProfileInstallation(profileDir, { linkDir: REPO_ROOT });
    assert.deepEqual(verified.problems, []);
    assert.deepEqual(verified.manifest.dsh.profile.bundles, [
      '@deepseek-ai/dsh-base',
      '@deepseek-ai/dsh-web-app',
      'third-party-helper',
      'geospark-ai-preset',
      'geospark-ai-ui',
      'geospark-ai-host',
      'geospark-ai-lesson'
    ]);

    // 连续重复安装一次，manifest 保持稳定且无重复项
    const beforeRepeat = readFileSync(join(profileDir, 'package.json'), 'utf8');
    const repeatCode = runCli(['install', '--link', REPO_ROOT, '--yes'], {
      dshHome: fakeHome,
      skipVersionCheck: true,
      stdout: () => {},
      stderr: () => {}
    });
    assert.equal(repeatCode, 0);
    assert.equal(readFileSync(join(profileDir, 'package.json'), 'utf8'), beforeRepeat);

    const checkCode = runCli(['check', '--link', REPO_ROOT], {
      dshHome: fakeHome,
      skipVersionCheck: true,
      stdout: () => {},
      stderr: () => {}
    });
    assert.equal(checkCode, 0, '安装后 check 应返回 0');

    // --no-data 安装：移除数据包，保留四个 Bundle 与第三方依赖
    const noDataCode = runCli(['install', '--link', REPO_ROOT, '--no-data', '--yes'], {
      dshHome: fakeHome,
      skipVersionCheck: true,
      stdout: () => {},
      stderr: () => {}
    });
    assert.equal(noDataCode, 0);
    const noDataManifest = JSON.parse(readFileSync(join(profileDir, 'package.json'), 'utf8'));
    assert.equal('geospark-ai-data' in noDataManifest.dependencies, false);
    assert.equal('geospark-ai-host' in noDataManifest.dependencies, true);
    assert.equal('third-party-helper' in noDataManifest.dependencies, true);

    // 卸载：只清理本项目托管项，保留个人配置、课程产物与第三方依赖/bundle
    const uninstallCode = runCli(['uninstall', '--yes'], {
      dshHome: fakeHome,
      skipVersionCheck: true,
      stdout: () => {},
      stderr: () => {}
    });
    assert.equal(uninstallCode, 0, 'uninstall 应返回 0');

    const finalManifest = JSON.parse(readFileSync(join(profileDir, 'package.json'), 'utf8'));
    for (const pkg of MANAGED_PACKAGES) {
      assert.equal(pkg.name in (finalManifest.dependencies || {}), false, `卸载后不应残留 ${pkg.name}`);
    }
    assert.equal('third-party-helper' in (finalManifest.dependencies || {}), true, '卸载后必须保留第三方依赖');
    assert.deepEqual(finalManifest.dsh.profile.bundles, ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', 'third-party-helper']);
    assert.equal(existsSync(join(userGeoDir, 'config.json')), true, '卸载后必须保留用户个人配置');
    assert.equal(existsSync(join(lessonTaskDir, 'task.json')), true, '卸载后必须保留课程产物');
    const req = createRequire(join(profileDir, 'package.json'));
    assert.ok(req.resolve('third-party-helper/package.json'), '卸载后第三方依赖仍可解析');
  } finally {
    rmSync(fakeHome, { recursive: true, force: true });
  }
});

test('故障回退：构造安装失败后恢复原 manifest 和锁文件，旧 profile 仍可解析', () => {
  const fakeHome = mkdtempSync(join(tmpdir(), 'geospark-cli-rollback-'));
  try {
    const profileDir = join(fakeHome, 'profiles', 'desktop');
    mkdirSync(profileDir, { recursive: true });
    const oldManifest = {
      name: 'dsh-profile-desktop',
      private: true,
      dependencies: {
        'geospark-ai-preset': 'link:' + join(REPO_ROOT, '.agent-presets', 'geo-teacher').replace(/\\/g, '/'),
        'geospark-ai-ui': 'link:' + join(REPO_ROOT, 'packages', 'dsh-geo-teacher-ui').replace(/\\/g, '/'),
        'geospark-ai-data': 'link:' + join(REPO_ROOT, 'packages', 'dsh-geo-teacher-data').replace(/\\/g, '/')
      },
      dsh: {
        profile: {
          bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', 'geospark-ai-preset', 'geospark-ai-ui']
        }
      }
    };
    const manifestFile = join(profileDir, 'package.json');
    writeFileSync(manifestFile, JSON.stringify(oldManifest, null, 2) + '\n', 'utf8');

    // 先对旧 profile 做一次真实安装，生成锁文件与可解析的 node_modules
    const fakePnpmDir = join(fakeHome, 'fake-pnpm');
    mkdirSync(fakePnpmDir, { recursive: true });
    // 用正常 CLI 把旧 profile 的基础 node_modules 先装好（借助 --link 到坏目录构造失败）
    const initCode = runCli(['install', '--link', REPO_ROOT, '--yes'], {
      dshHome: fakeHome,
      skipVersionCheck: true,
      stdout: () => {},
      stderr: () => {}
    });
    assert.equal(initCode, 0);

    // 把 manifest 还原为旧版（仅 preset+ui+data）并让 pnpm 正常同步一次，建立旧版基线锁文件
    writeFileSync(manifestFile, JSON.stringify(oldManifest, null, 2) + '\n', 'utf8');
    const beforeManifestRaw = readFileSync(manifestFile, 'utf8');
    const lockFile = join(profileDir, 'pnpm-lock.yaml');
    writeFileSync(lockFile, 'lockfileVersion: "9.0"\n# baseline-old-profile-lock\n', 'utf8');
    const beforeLockRaw = readFileSync(lockFile, 'utf8');

    // 构造指向不存在命令的 pnpmBin 触发安装失败
    assert.throws(
      () => runCli(['update', '--link', REPO_ROOT, '--yes'], {
        dshHome: fakeHome,
        skipVersionCheck: true,
        pnpmBin: join(fakeHome, 'non-existent-pnpm-binary'),
        stdout: () => {},
        stderr: () => {}
      }),
      /已恢复原清单/
    );

    assert.equal(readFileSync(manifestFile, 'utf8'), beforeManifestRaw, '失败后必须恢复原 package.json');
    assert.equal(readFileSync(lockFile, 'utf8'), beforeLockRaw, '失败后必须恢复原 pnpm-lock.yaml');

    // 验证旧 profile 的三个包仍可解析
    const req = createRequire(manifestFile);
    assert.ok(req.resolve('geospark-ai-preset/package.json'));
    assert.ok(req.resolve('geospark-ai-ui/package.json'));
    assert.ok(req.resolve('geospark-ai-data/package.json'));
  } finally {
    rmSync(fakeHome, { recursive: true, force: true });
  }
});

test('真实 tarball 打包与离线安装：6 包打包后通过 --tarball-dir 安装并验证 patch、导出、客户端资源与 LICENSE 可达', () => {
  const workDir = mkdtempSync(join(tmpdir(), 'geospark-tarball-e2e-'));
  const tarDir = join(workDir, 'tarballs');
  const fakeHome = join(workDir, 'dsh-home');
  try {
    mkdirSync(tarDir, { recursive: true });
    const profileDir = join(fakeHome, 'profiles', 'desktop');
    mkdirSync(profileDir, { recursive: true });
    writeFileSync(join(profileDir, 'package.json'), JSON.stringify({
      name: 'dsh-profile-desktop',
      private: true,
      dependencies: {},
      dsh: {
        profile: {
          bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app']
        }
      }
    }, null, 2));

    writeFileSync(join(profileDir, 'pnpm-workspace.yaml'), 'packages: ["."]\nnodeLinker: hoisted\nautoInstallPeers: false\n');
    // Use two CLI processes, as in a real upgrade (Node caches resolved symlinks).
    execFileSync(process.execPath, ['--input-type=module', '-e',
      "import { runCli } from './packages/geospark-ai/bin/cli.mjs'; process.exitCode = runCli(['install', '--link', process.cwd(), '--yes'], { skipVersionCheck: true });"
    ], { cwd: REPO_ROOT, env: { ...process.env, DSH_HOME: fakeHome } });

    // 对全部 6 个发布包执行真实 npm pack
    for (const pkg of RELEASE_PACKAGES) {
      execFileSync(
        process.platform === 'win32' ? 'npm.cmd' : 'npm',
        ['pack', `./${pkg.relDir}`, '--pack-destination', tarDir],
        { cwd: REPO_ROOT, encoding: 'utf8', shell: process.platform === 'win32', stdio: 'pipe' }
      );
    }

    const logs = [];
    const installCode = runCli(['install', '--tarball-dir', tarDir, '--yes'], {
      dshHome: fakeHome,
      skipVersionCheck: true,
      stdout: (s) => logs.push(s),
      stderr: (s) => { logs.push(s); console.error(s); }
    });
    assert.equal(installCode, 0, 'tarball 离线安装应成功：\n' + logs.join('\n'));

    const verified = verifyProfileInstallation(profileDir, { tarballDir: tarDir });
    assert.ok(verified.resolvedDirs.preset.startsWith(profileDir));
    assert.deepEqual(verified.problems, []);

    const req = createRequire(join(profileDir, 'package.json'));
    for (const pkg of MANAGED_PACKAGES) {
      const pkgJsonPath = req.resolve(`${pkg.name}/package.json`);
      const pkgRoot = dirname(pkgJsonPath);
      const pkgJson = JSON.parse(readFileSync(pkgJsonPath, 'utf8'));
      assert.equal(existsSync(join(pkgRoot, 'LICENSE')), true, `${pkg.name} tarball 缺少 LICENSE`);
      if (pkg.bundle) {
        const patchRel = pkgJson.dsh && pkgJson.dsh.bundle && pkgJson.dsh.bundle.patch;
        assert.ok(patchRel && existsSync(resolve(pkgRoot, patchRel)), `${pkg.name} tarball 缺少 patch`);
      }
    }
    // 校验关键导出与客户端资源可达
    assert.ok(req.resolve('geospark-ai-host/plugins/health'));
    assert.ok(req.resolve('geospark-ai-preset/plugins/core'));
    assert.ok(req.resolve('geospark-ai-lesson/plugins/lesson-controller'));
    assert.ok(req.resolve('geospark-ai-lesson/client'));
    assert.ok(req.resolve('geospark-ai-ui/client'));
    assert.equal(existsSync(join(dirname(req.resolve('geospark-ai-ui/package.json')), 'assets', 'globe.png')), true);

    const checkCode = runCli(['check'], {
      dshHome: fakeHome,
      skipVersionCheck: true,
      stdout: () => {},
      stderr: () => {}
    });
    assert.equal(checkCode, 0, 'tarball 安装后 check 应通过');
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
});
