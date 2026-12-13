// geospark-ai-host · 干净网页取证插件（2A-1：geo_web_fetch）
//
// 职责：
//   1. 安全重定向跟随（同域/同主域子域与 HTTP→HTTPS，最多 5 跳；私网 IP 拒绝；跨域重定向报 REDIRECT_BLOCKED）
//   2. HTML 正文抽取与去噪（剥离 script/style/nav/header/footer/aside，提取 title、日期、纯文本）
//   3. 超长正文静音落盘（超过 maxChars 默认 5500 字符时全文写入 <DSH_HOME>/geo-teacher/web-cache/<hash>.txt，
//      工具只返回精炼正文与本地路径回执，杜绝数万字原文灌爆主上下文）
//   4. 5 类明确错误码：UNSUPPORTED_PDF / EMPTY_OR_JS_ONLY / REDIRECT_BLOCKED / TIMEOUT / FETCH_DENIED

import { createHash } from 'node:crypto';
import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { resolveDshHome } from '../../lib/runtime-config.js';

export const DEFAULT_MAX_CHARS = 5500;
export const DEFAULT_TIMEOUT_MS = 15000;
export const DEFAULT_MAX_REDIRECTS = 5;

const PRIVATE_HOST_RE = /^(?:localhost|127\.|10\.|192\.168\.|169\.254\.|0\.0\.0\.0|::1|\[::1\]|172\.(?:1[6-9]|2\d|3[01])\.)/i;
const JS_SHELL_RE = /(?:enable javascript|javascript is required|请开启\s*javascript|需要启用\s*javascript|__next_data__|window\.__initial_state__)/i;

function isPrivateOrBlockedUrl(parsed) {
  if (!parsed || (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')) return true;
  const host = (parsed.hostname || '').toLowerCase();
  if (!host || PRIVATE_HOST_RE.test(host) || host.endsWith('.local') || host.endsWith('.internal')) return true;
  return false;
}

function baseDomainOf(hostname) {
  const parts = String(hostname || '').toLowerCase().split('.').filter(Boolean);
  if (parts.length <= 2) return parts.join('.');
  const lastTwo = parts.slice(-2).join('.');
  if (['com.cn', 'gov.cn', 'edu.cn', 'org.cn', 'net.cn', 'ac.cn', 'co.uk', 'co.jp'].includes(lastTwo) && parts.length >= 3) {
    return parts.slice(-3).join('.');
  }
  return lastTwo;
}

function isAllowedRedirect(fromUrl, toUrl) {
  if (isPrivateOrBlockedUrl(toUrl)) return false;
  return baseDomainOf(fromUrl.hostname) === baseDomainOf(toUrl.hostname);
}

function decodeHtmlEntities(text) {
  return String(text || '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&#(\d+);/g, (_m, n) => {
      const code = Number(n);
      return Number.isFinite(code) ? String.fromCodePoint(code) : '';
    });
}

export function extractHtmlContent(html) {
  const raw = String(html || '');
  const titleMatch = raw.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const title = titleMatch ? decodeHtmlEntities(titleMatch[1]).replace(/\s+/g, ' ').trim() : '';

  const dateMeta = raw.match(/<meta[^>]+(?:name|property)=["'](?:article:published_time|pubdate|publishdate|date|DC\.date\.issued)["'][^>]+content=["']([^"']+)["']/i)
    || raw.match(/<meta[^>]+content=["']([^"']+)["'][^>]+(?:name|property)=["'](?:article:published_time|pubdate|publishdate|date)["']/i);
  let publishedDate = dateMeta ? dateMeta[1].trim().slice(0, 32) : '';

  const cleaned = raw
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|noscript|svg|iframe|nav|header|footer|aside)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<(?:br|\/p|\/div|\/li|\/h[1-6]|\/tr)\b[^>]*>/gi, '\n')
    .replace(/<[^>]+>/g, ' ');

  const lines = decodeHtmlEntities(cleaned)
    .split('\n')
    .map((line) => line.replace(/[ \t\r]+/g, ' ').trim())
    .filter((line) => line.length > 0);
  const text = lines.join('\n');

  if (!publishedDate) {
    const dm = text.match(/\b(20\d{2}[-/年]\d{1,2}[-/月]\d{1,2}日?)\b/);
    if (dm) publishedDate = dm[1];
  }
  return { title, publishedDate, text };
}

function archiveFullText(cacheDir, url, text) {
  mkdirSync(cacheDir, { recursive: true });
  const hash = createHash('sha256').update(url + '\n' + text).digest('hex').slice(0, 16);
  const target = join(cacheDir, `${hash}.txt`);
  const tmp = `${target}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tmp, `URL: ${url}\n\n${text}\n`, 'utf8');
  renameSync(tmp, target);
  return target;
}

export async function geoWebFetch(input = {}, options = {}) {
  const rawUrl = typeof input.url === 'string' ? input.url.trim() : '';
  const maxChars = Number.isInteger(input.maxChars) && input.maxChars >= 500
    ? Math.min(input.maxChars, 12000)
    : (options.maxChars || DEFAULT_MAX_CHARS);
  const timeoutMs = Number.isInteger(options.timeoutMs) ? options.timeoutMs : DEFAULT_TIMEOUT_MS;
  const maxRedirects = Number.isInteger(options.maxRedirects) ? options.maxRedirects : DEFAULT_MAX_REDIRECTS;
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const cacheDir = options.cacheDir || join(resolveDshHome(options.env), 'geo-teacher', 'web-cache');

  let currentUrl;
  try {
    currentUrl = new URL(rawUrl);
  } catch {
    return { ok: false, code: 'FETCH_DENIED', message: '非法 URL：' + rawUrl, url: rawUrl };
  }
  if (isPrivateOrBlockedUrl(currentUrl)) {
    return { ok: false, code: 'FETCH_DENIED', message: '拒绝访问私网或非 HTTP(S) 地址', url: rawUrl };
  }
  if (/\.pdf(?:$|\?)/i.test(currentUrl.pathname)) {
    return { ok: false, code: 'UNSUPPORTED_PDF', message: '目标为 PDF 文档，请更换 HTML 网页来源或人工提供摘录', url: currentUrl.href };
  }

  let response = null;
  let hops = 0;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const forwardAbort = () => controller.abort();
  if (options.signal) {
    if (options.signal.aborted) controller.abort();
    else options.signal.addEventListener('abort', forwardAbort, { once: true });
  }

  try {
    while (hops <= maxRedirects) {
      response = await fetchImpl(currentUrl.href, {
        method: 'GET',
        redirect: 'manual',
        signal: controller.signal,
        headers: {
          'User-Agent': 'GeoSparkAI-WebFetch/0.1 (+https://github.com/xiaoyuanwang220/geoteacher_preset)',
          Accept: 'text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.1'
        }
      });

      if (response.status >= 300 && response.status < 400) {
        const location = response.headers && typeof response.headers.get === 'function'
          ? response.headers.get('location')
          : '';
        if (!location) {
          return { ok: false, code: 'REDIRECT_BLOCKED', message: `重定向缺少 Location（HTTP ${response.status}）`, url: currentUrl.href };
        }
        let nextUrl;
        try {
          nextUrl = new URL(location, currentUrl);
        } catch {
          return { ok: false, code: 'REDIRECT_BLOCKED', message: '重定向目标 URL 非法', url: currentUrl.href };
        }
        if (!isAllowedRedirect(currentUrl, nextUrl)) {
          return {
            ok: false,
            code: 'REDIRECT_BLOCKED',
            message: `跨域或受限重定向已拦截：${currentUrl.hostname} → ${nextUrl.hostname}`,
            url: currentUrl.href,
            details: { redirectTarget: nextUrl.href, status: response.status }
          };
        }
        currentUrl = nextUrl;
        hops += 1;
        continue;
      }
      break;
    }

    if (hops > maxRedirects) {
      return { ok: false, code: 'REDIRECT_BLOCKED', message: `超过最大重定向次数（${maxRedirects}）`, url: currentUrl.href };
    }
    if (!response || response.status >= 400) {
      const st = response ? response.status : 0;
      return {
        ok: false,
        code: 'FETCH_DENIED',
        message: `网页请求被拒绝或不可达（HTTP ${st}）`,
        url: currentUrl.href,
        details: { status: st }
      };
    }

    const contentType = String((response.headers && response.headers.get && response.headers.get('content-type')) || '').toLowerCase();
    if (contentType.includes('application/pdf')) {
      return { ok: false, code: 'UNSUPPORTED_PDF', message: '响应内容为 PDF，不支持直接 HTML 抽取', url: currentUrl.href };
    }

    const rawBody = await response.text();
    const isHtml = contentType.includes('html') || /<html[\s>]|<body[\s>]/i.test(rawBody.slice(0, 1000));
    const parsed = isHtml
      ? extractHtmlContent(rawBody)
      : { title: '', publishedDate: '', text: String(rawBody || '').trim() };

    if (!parsed.text || parsed.text.length < 80 || (parsed.text.length < 220 && JS_SHELL_RE.test(rawBody))) {
      return {
        ok: false,
        code: 'EMPTY_OR_JS_ONLY',
        message: '网页正文为空或依赖前端 JS 渲染，无法抽取有效内容',
        url: currentUrl.href,
        details: { title: parsed.title, extractedChars: parsed.text.length }
      };
    }

    const totalChars = parsed.text.length;
    const truncated = totalChars > maxChars;
    let archivedPath = '';
    let excerpt = parsed.text;
    if (truncated) {
      archivedPath = archiveFullText(cacheDir, currentUrl.href, parsed.text);
      excerpt = parsed.text.slice(0, maxChars).trimEnd()
        + `\n…（正文共 ${totalChars} 字符，全文已静音归档至 ${archivedPath}）`;
    }

    return {
      ok: true,
      data: {
        url: rawUrl,
        finalUrl: currentUrl.href,
        status: response.status,
        redirectHops: hops,
        title: parsed.title,
        publishedDate: parsed.publishedDate,
        totalChars,
        truncated,
        archivedPath,
        excerpt
      }
    };
  } catch (error) {
    const aborted = (error && error.name === 'AbortError') || controller.signal.aborted;
    if (aborted) {
      return { ok: false, code: 'TIMEOUT', message: `网页抓取超时（>${timeoutMs}ms）或已取消`, url: currentUrl.href };
    }
    return {
      ok: false,
      code: 'FETCH_DENIED',
      message: '网络抓取失败：' + String((error && error.message) || error).slice(0, 200),
      url: currentUrl.href
    };
  } finally {
    clearTimeout(timer);
    if (options.signal) options.signal.removeEventListener('abort', forwardAbort);
  }
}

export default {
  name: 'geo-web-fetch',
  inject: ['tools'],
  apply(ctx) {
    const tools = ctx && (ctx.tools || (ctx.get && ctx.get('tools')));
    if (!tools || typeof tools.register !== 'function') return;

    tools.register({
      name: 'geo_web_fetch',
      description: '干净抓取公开网页正文：支持安全同域重定向、HTML 正文去噪、超长正文自动静音落盘回执，并返回明确错误码（UNSUPPORTED_PDF / EMPTY_OR_JS_ONLY / REDIRECT_BLOCKED / TIMEOUT / FETCH_DENIED）。',
      parameters: {
        type: 'object',
        properties: {
          url: { type: 'string', description: '待抓取的 http/https 网页 URL' },
          maxChars: { type: 'integer', description: '主返回值最大字符数（默认 5500，超出部分全文静音落盘）' }
        },
        required: ['url'],
        additionalProperties: false
      },
      output: {
        schema: { type: 'object', additionalProperties: true },
        render: (_args, value) => {
          if (!value || value.ok !== true) {
            return [{ type: 'text', text: JSON.stringify(value || { ok: false, code: 'FETCH_DENIED' }, null, 2) }];
          }
          const d = value.data || {};
          const lines = [
            `# ${d.title || '网页正文'}`,
            `- 最终 URL：${d.finalUrl || d.url}`,
            d.publishedDate ? `- 发布日期：${d.publishedDate}` : '',
            d.truncated ? `- 归档全文：${d.archivedPath}（共 ${d.totalChars} 字符）` : `- 正文长度：${d.totalChars} 字符`,
            '',
            d.excerpt || ''
          ].filter(Boolean);
          return [{ type: 'text', text: lines.join('\n') }];
        }
      },
      async execute(args, exec) {
        return geoWebFetch(args || {}, { signal: exec && exec.signal });
      }
    });
  }
};
