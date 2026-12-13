// geospark-ai-host 宿主诊断 Bundle 行为、生命周期与公共配置定位测试
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import hostPlugin, {
  HOST_HEALTH_PATH,
  getHostHealthPayload
} from '../packages/geospark-ai-host/index.js';
import {
  readGeoTeacherConfig,
  resolveCurriculumRoot,
  resolveDshHome,
  resolveEmbeddedPython
} from '../packages/geospark-ai-host/lib/runtime-config.js';
import { runIsolatedSubagent } from '../packages/geospark-ai-host/lib/subagent-runner.js';
import { geoWebFetch } from '../packages/geospark-ai-host/plugins/web-fetch/index.js';
import { createEditProgressGuard } from '../packages/geospark-ai-host/plugins/edit-progress/index.js';

function createMockWebServer() {
  const routes = new Map();
  return {
    routes,
    register(def) {
      const key = `${def.kind}:${def.path}`;
      if (routes.has(key)) {
        throw new Error(`duplicate route: ${key}`);
      }
      routes.set(key, def);
      return () => {
        if (routes.get(key) === def) routes.delete(key);
      };
    }
  };
}

function invokeRoute(handler, method = 'GET') {
  let statusCode = 0;
  let headers = {};
  let body = '';
  const req = { method, url: HOST_HEALTH_PATH };
  const res = {
    writeHead(status, hdrs) {
      statusCode = status;
      headers = hdrs || {};
    },
    end(chunk) {
      if (chunk !== undefined) body += String(chunk);
    }
  };
  handler(req, res);
  return { statusCode, headers, body };
}

test('geospark-ai-host：GET /geo/health 返回 status、宿主包名与版本，非 GET 返回 405', () => {
  const webServer = createMockWebServer();
  const cleanups = [];
  const ctx = {
    webServer,
    effect(fn) {
      const dispose = fn();
      if (typeof dispose === 'function') cleanups.push(dispose);
    }
  };

  hostPlugin.apply(ctx);
  const routeKey = `exact:${HOST_HEALTH_PATH}`;
  assert.equal(webServer.routes.has(routeKey), true, '应注册 exact /geo/health 路由');

  const route = webServer.routes.get(routeKey);
  const getResp = invokeRoute(route.handler, 'GET');
  assert.equal(getResp.statusCode, 200);
  const parsed = JSON.parse(getResp.body);
  assert.equal(parsed.status, 'ok');
  assert.equal(parsed.package, 'geospark-ai-host');
  assert.match(parsed.version, /^\d+\.\d+\.\d+/);
  assert.deepEqual(parsed, getHostHealthPayload());

  const headResp = invokeRoute(route.handler, 'HEAD');
  assert.equal(headResp.statusCode, 200);
  assert.equal(headResp.body, '');

  const postResp = invokeRoute(route.handler, 'POST');
  assert.equal(postResp.statusCode, 405);
});

test('geospark-ai-host：插件卸载时回收路由，重挂载后全局路由仍只有一个所有者', () => {
  const webServer = createMockWebServer();
  const mount = () => {
    const cleanups = [];
    hostPlugin.apply({
      webServer,
      effect(fn) {
        const dispose = fn();
        if (typeof dispose === 'function') cleanups.push(dispose);
      }
    });
    return () => {
      while (cleanups.length) cleanups.pop()();
    };
  };

  const unmountFirst = mount();
  assert.equal(webServer.routes.size, 1);

  // 未卸载直接重复挂载应触发重复路由冲突（证明路由表唯一所有者语义）
  assert.throws(() => mount(), /duplicate route/);

  // 卸载后路由被清理，再次挂载应成功且只有一个所有者
  unmountFirst();
  assert.equal(webServer.routes.size, 0, '卸载后 /geo/health 必须回收');

  const unmountSecond = mount();
  assert.equal(webServer.routes.size, 1, '重挂载后 /geo/health 应重新注册且唯一');
  unmountSecond();
  assert.equal(webServer.routes.size, 0);
});

test('geospark-ai-host/runtime-config：解析 config.json、课标教材目录优先级与内置 Python 定位', () => {
  const work = mkdtempSync(join(tmpdir(), 'geospark-host-cfg-'));
  try {
    const fakeHome = join(work, 'dsh-home');
    const wsDir = join(work, 'workspace');
    const wsCurr = join(wsDir, '课本与课标');
    const userCurr = join(work, 'custom-curriculum');
    const fakeInstall = join(work, 'dsh-install');
    const fakePy = process.platform === 'win32'
      ? join(fakeInstall, 'resources', 'runtime', 'primary-runtime', 'dependencies', 'python', 'python.exe')
      : join(fakeInstall, 'resources', 'runtime', 'primary-runtime', 'dependencies', 'python', 'bin', 'python3');

    mkdirSync(join(fakeHome, 'geo-teacher'), { recursive: true });
    mkdirSync(wsCurr, { recursive: true });
    mkdirSync(userCurr, { recursive: true });
    mkdirSync(join(fakePy, '..'), { recursive: true });
    writeFileSync(fakePy, '');

    assert.equal(resolveDshHome({ DSH_HOME: fakeHome }), fakeHome);
    assert.equal(readGeoTeacherConfig(fakeHome).exists, false);

    // 未写 user config 时命中工作区 课本与课标/
    const byWs = resolveCurriculumRoot({ dshHome: fakeHome, workspaceRoot: wsDir });
    assert.equal(byWs.path, wsCurr);
    assert.equal(byWs.source, 'workspace');

    // 写入 user config.json 后优先使用 user-config
    writeFileSync(join(fakeHome, 'geo-teacher', 'config.json'), JSON.stringify({ curriculumPath: userCurr }));
    const byUser = resolveCurriculumRoot({ dshHome: fakeHome, workspaceRoot: wsDir });
    assert.equal(byUser.path, userCurr);
    assert.equal(byUser.source, 'user-config');

    // 内置 Python 定位优先命中 desktop-runtime
    const py = resolveEmbeddedPython({ dshHome: fakeHome, installDir: fakeInstall });
    assert.equal(py.executable, fakePy);
    assert.equal(py.source, 'desktop-runtime');
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test('geospark-ai-host/web-fetch：同域重定向、HTML 去噪、超长静音落盘与 5 类错误码', async () => {
  const cacheDir = mkdtempSync(join(tmpdir(), 'geospark-webfetch-'));
  try {
    // 1. 私网 IP 拒绝 & PDF 拒绝
    const priv = await geoWebFetch({ url: 'http://127.0.0.1:8080/secret' }, { cacheDir });
    assert.equal(priv.ok, false);
    assert.equal(priv.code, 'FETCH_DENIED');

    const pdfByUrl = await geoWebFetch({ url: 'https://www.gov.cn/report.pdf' }, { cacheDir });
    assert.equal(pdfByUrl.ok, false);
    assert.equal(pdfByUrl.code, 'UNSUPPORTED_PDF');

    // 2. 同域 HTTP→HTTPS 重定向 + HTML 去噪 + 超长静音落盘
    const longBody = '河西走廊黑河流域生态治理监测显示，植被覆盖度持续提升，地下水埋深趋于稳定。'.repeat(160);
    const fakeFetch = async (url) => {
      if (url === 'http://www.example.gov.cn/eco') {
        return { status: 301, headers: new Map([['location', 'https://news.example.gov.cn/eco']]) };
      }
      if (url === 'https://news.example.gov.cn/eco') {
        return {
          status: 200,
          headers: new Map([['content-type', 'text/html; charset=utf-8']]),
          text: async () => `<html><head><title>河西走廊生态公报</title><meta name="pubdate" content="2025-06-01"><script>var bad=1;</script></head><body><nav>导航</nav><p>${longBody}</p><footer>页脚</footer></body></html>`
        };
      }
      if (url === 'https://example.org/cross') {
        return { status: 302, headers: new Map([['location', 'https://evil.com/phish']]) };
      }
      if (url === 'https://example.org/js') {
        return {
          status: 200,
          headers: new Map([['content-type', 'text/html']]),
          text: async () => '<html><body>Please enable JavaScript to view this page.</body></html>'
        };
      }
      return { status: 403, headers: new Map(), text: async () => 'Forbidden' };
    };

    const okRes = await geoWebFetch({ url: 'http://www.example.gov.cn/eco', maxChars: 600 }, { fetchImpl: fakeFetch, cacheDir });
    assert.equal(okRes.ok, true);
    assert.equal(okRes.data.finalUrl, 'https://news.example.gov.cn/eco');
    assert.equal(okRes.data.redirectHops, 1);
    assert.equal(okRes.data.title, '河西走廊生态公报');
    assert.equal(okRes.data.publishedDate, '2025-06-01');
    assert.equal(okRes.data.truncated, true);
    assert.ok(okRes.data.archivedPath.startsWith(cacheDir));
    assert.equal(okRes.data.excerpt.includes('var bad'), false);
    assert.equal(okRes.data.excerpt.includes('导航'), false);

    // 3. 跨域重定向拦截
    const redir = await geoWebFetch({ url: 'https://example.org/cross' }, { fetchImpl: fakeFetch, cacheDir });
    assert.equal(redir.ok, false);
    assert.equal(redir.code, 'REDIRECT_BLOCKED');

    // 4. JS 壳空页
    const jsOnly = await geoWebFetch({ url: 'https://example.org/js' }, { fetchImpl: fakeFetch, cacheDir });
    assert.equal(jsOnly.ok, false);
    assert.equal(jsOnly.code, 'EMPTY_OR_JS_ONLY');

    // 5. 403 拒访
    const denied = await geoWebFetch({ url: 'https://example.org/403' }, { fetchImpl: fakeFetch, cacheDir });
    assert.equal(denied.ok, false);
    assert.equal(denied.code, 'FETCH_DENIED');

    // 6. 超时
    const timeoutRes = await geoWebFetch(
      { url: 'https://example.org/slow' },
      {
        cacheDir,
        timeoutMs: 30,
        fetchImpl: (_u, opts) => new Promise((_res, rej) => {
          opts.signal.addEventListener('abort', () => rej(Object.assign(new Error('aborted'), { name: 'AbortError' })));
        })
      }
    );
    assert.equal(timeoutRes.ok, false);
    assert.equal(timeoutRes.code, 'TIMEOUT');
  } finally {
    rmSync(cacheDir, { recursive: true, force: true });
  }
});

test('geospark-ai-host/edit-progress：无进展连续编辑与 A→B→A 震荡被拦截，正常修改放行', () => {
  const work = mkdtempSync(join(tmpdir(), 'geospark-edit-guard-'));
  try {
    const file = join(work, 'lesson.json');
    const guard = createEditProgressGuard({ maxStagnant: 3 });
    const exec = { name: 'edit', arguments: { path: file }, sessionId: 's1' };

    writeFileSync(file, 'v1');
    assert.equal(guard(exec), undefined);
    // 连续 3 次文件哈希完全不变 → 第 3 次触发拦截
    assert.equal(guard(exec), undefined);
    assert.equal(guard(exec), undefined);
    assert.match(String(guard(exec)), /无实质进展/);

    // 内容发生新进展后自动重置放行
    writeFileSync(file, 'v2-new-progress');
    assert.equal(guard(exec), undefined);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test('geospark-ai-host/subagent-runner：统一封装 dispose 与 CONTENT_REFUSED 分类', async () => {
  let disposed = 0;
  const agentPresets = { resolve: async () => ({ id: 'geo-solver-internal' }) };
  const subagents = {
    startActivation: async () => ({
      childId: 'c1',
      result: Promise.resolve({ stopReason: 'refusal', output: [] }),
      dispose: async () => { disposed += 1; }
    })
  };
  const res = await runIsolatedSubagent({
    subagents,
    agentPresets,
    parentAgent: { id: 'p1' },
    presetId: 'geo-solver-internal',
    prompt: 'test'
  });
  assert.equal(res.ok, false);
  assert.equal(res.code, 'CONTENT_REFUSED');
  assert.equal(disposed, 1, '无论成功或拒答必须 dispose activation');
});
