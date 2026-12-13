// geospark-ai-host · 工作台宿主诊断插件（profile 级挂载）
//
// 契约：
//   - GET /geo/health 返回 { status: 'ok', package: 'geospark-ai-host', version: '<version>' }
//   - 在未激活任何业务会话（geo-teacher / geo-lesson-planner）时即可访问
//   - 路由通过 ctx.effect 注册清理函数，随插件卸载自动回收，支持重挂载幂等
//   - 仅使用 node: 内置模块，不依赖任何业务包

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const PKG_FILE = join(HERE, '..', '..', 'package.json');

export const HOST_HEALTH_PATH = '/geo/health';
export const name = 'geo-host-health';
export const inject = ['webServer'];

let cachedMeta = null;

export function getHostPackageMeta() {
  if (cachedMeta) return cachedMeta;
  try {
    const pkg = JSON.parse(readFileSync(PKG_FILE, 'utf8'));
    cachedMeta = {
      name: typeof pkg.name === 'string' && pkg.name ? pkg.name : 'geospark-ai-host',
      version: typeof pkg.version === 'string' && pkg.version ? pkg.version : '0.0.0'
    };
  } catch {
    cachedMeta = { name: 'geospark-ai-host', version: '0.0.0' };
  }
  return cachedMeta;
}

export function getHostHealthPayload() {
  const meta = getHostPackageMeta();
  return {
    status: 'ok',
    package: meta.name,
    version: meta.version
  };
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(body)
  });
  res.end(body);
}

export function apply(ctx) {
  const webServer = ctx && (ctx.webServer || (typeof ctx.get === 'function' ? ctx.get('webServer') : null));
  if (!webServer || typeof webServer.register !== 'function') {
    console.warn('geo-host-health: 缺少 webServer 服务，跳过 /geo/health 注册');
    return;
  }

  const registerRoute = () => webServer.register({
    kind: 'exact',
    path: HOST_HEALTH_PATH,
    handler: (req, res) => {
      const method = String((req && req.method) || 'GET').toUpperCase();
      if (method !== 'GET' && method !== 'HEAD') {
        return sendJson(res, 405, { status: 'error', error: 'method not allowed' });
      }
      const payload = getHostHealthPayload();
      if (method === 'HEAD') {
        const body = JSON.stringify(payload);
        res.writeHead(200, {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store',
          'Content-Length': Buffer.byteLength(body)
        });
        res.end();
        return;
      }
      return sendJson(res, 200, payload);
    }
  });

  if (typeof ctx.effect === 'function') {
    ctx.effect(registerRoute);
  } else {
    registerRoute();
  }
  const meta = getHostPackageMeta();
  console.log(`geo-host-health: ${HOST_HEALTH_PATH} 已注册（${meta.name}@${meta.version}）`);
}

export default {
  name,
  inject,
  apply
};
