// geospark-ai-host · 通用无进展编辑护栏（2A-3：edit-progress）
//
// 借鉴 LobsterAI edit-progress.mjs：仅关注文件编辑执行态（SHA256 前后指纹），
// 不碰任何领域文案；当同一会话对同一路径连续多次写入无变化或震荡循环时，
// 通过 tools.guard 返回简明收敛提示，防止模型陷入无效反复 edit 死循环。

import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';

const WRITE_TOOLS = new Set(['write', 'edit', 'apply_patch', 'write_file', 'edit_file']);

function fileSha256(targetPath) {
  if (!targetPath || typeof targetPath !== 'string' || !existsSync(targetPath)) return 'MISSING';
  try {
    return createHash('sha256').update(readFileSync(targetPath)).digest('hex').slice(0, 16);
  } catch {
    return 'UNREADABLE';
  }
}

function targetPathOf(execution) {
  const args = execution && execution.arguments;
  if (!args || typeof args !== 'object') return '';
  return String(args.path || args.filePath || args.file_path || args.target || '').trim();
}

function sessionIdOf(execution) {
  const agent = execution && execution.agent;
  return (agent && agent.session && agent.session.id)
    || (agent && agent.id)
    || (execution && typeof execution.sessionId === 'string' ? execution.sessionId : 'default');
}

export function createEditProgressGuard({ maxStagnant = 3, maxSessions = 128 } = {}) {
  // key = sessionId + '\0' + path → { hashes: string[], stagnantCount: number }
  const tracker = new Map();

  function touchKey(key, entry) {
    if (tracker.has(key)) tracker.delete(key);
    tracker.set(key, entry);
    while (tracker.size > maxSessions * 4) {
      const oldest = tracker.keys().next().value;
      if (oldest === undefined) break;
      tracker.delete(oldest);
    }
  }

  return function editProgressGuard(execution) {
    const toolName = execution && typeof execution.name === 'string' ? execution.name : '';
    if (!WRITE_TOOLS.has(toolName)) return undefined;
    const filePath = targetPathOf(execution);
    if (!filePath) return undefined;

    const key = sessionIdOf(execution) + '\0' + filePath;
    const currentHash = fileSha256(filePath);
    const prev = tracker.get(key) || { hashes: [], stagnantCount: 0 };

    const lastHash = prev.hashes.length ? prev.hashes[prev.hashes.length - 1] : null;
    const secondLast = prev.hashes.length >= 2 ? prev.hashes[prev.hashes.length - 2] : null;
    const oscillating = secondLast !== null && secondLast === currentHash && lastHash !== currentHash;

    if (lastHash === currentHash || oscillating) {
      prev.stagnantCount += 1;
    } else {
      prev.stagnantCount = 0;
    }
    prev.hashes.push(currentHash);
    if (prev.hashes.length > 6) prev.hashes.shift();
    touchKey(key, prev);

    if (prev.stagnantCount >= maxStagnant) {
      return `检测到对 ${filePath} 连续 ${prev.stagnantCount} 次编辑无实质进展或内容震荡（SHA256=${currentHash}）。请暂停重复修改，先检查错误根因或向教师汇报当前阻塞。`;
    }
    return undefined;
  };
}

export default {
  name: 'geo-edit-progress',
  inject: ['tools'],
  apply(ctx) {
    const tools = ctx && (ctx.tools || (ctx.get && ctx.get('tools')));
    if (!tools || typeof tools.guard !== 'function') return;
    const registerEffect = typeof ctx.effect === 'function' ? (fn) => ctx.effect(fn) : (fn) => fn();
    registerEffect(() => tools.guard(createEditProgressGuard()));
  }
};
