/**
 * geospark-ai-host · 托管隔离子会话运行器（2A-2）
 *
 * 统一封装：preset 预检 → startActivation(delivery:'caller', signal) → finally dispose →
 * stopReason / CONTENT_REFUSED 分类，供讲题盲做、课程构思、隔离调研共用。
 */

export function textOfBlocks(blocks) {
  return (Array.isArray(blocks) ? blocks : [])
    .filter((block) => block && block.type === 'text')
    .map((block) => block.text || '')
    .join('\n')
    .trim();
}

export async function checkPresetAvailable(agentPresets, presetId) {
  if (!agentPresets || typeof agentPresets.resolve !== 'function') {
    return { ok: false, message: '缺少 agentPresets 服务' };
  }
  let info = null;
  try {
    info = await agentPresets.resolve(presetId);
  } catch (error) {
    return { ok: false, message: `预设 ${presetId} 不可用：` + ((error && error.message) || String(error)) };
  }
  if (!info) return { ok: false, message: `预设 ${presetId} 未声明` };
  if (info.broken) return { ok: false, message: `预设 ${presetId} 挂载失败：${info.broken}` };
  return { ok: true, presetId };
}

export async function runIsolatedSubagent({
  subagents,
  agentPresets,
  parentAgent,
  presetId,
  label = '隔离任务',
  prompt,
  signal,
  maxTextChars = 24000,
  unavailableCode = 'SUBAGENT_UNAVAILABLE',
  failedCode = 'SUBAGENT_RUN_FAILED'
}) {
  if (!subagents || typeof subagents.startActivation !== 'function') {
    return { ok: false, code: unavailableCode, message: '宿主缺少 subagents 服务' };
  }
  if (!parentAgent) {
    return { ok: false, code: unavailableCode, message: '缺少调用方 Agent，无法启动隔离子会话' };
  }
  const preset = await checkPresetAvailable(agentPresets, presetId);
  if (!preset.ok) {
    return { ok: false, code: unavailableCode, message: preset.message };
  }

  const promptBlocks = Array.isArray(prompt)
    ? prompt
    : [{ type: 'text', text: String(prompt || '') }];
  const fallbackAbort = signal ? null : new AbortController();
  const effectiveSignal = signal || (fallbackAbort ? fallbackAbort.signal : undefined);

  let activation = null;
  try {
    activation = await subagents.startActivation({
      provider: 'spawn',
      label,
      prompt: promptBlocks,
      parent: parentAgent,
      agentPreset: preset.presetId,
      signal: effectiveSignal,
      delivery: 'caller'
    });
  } catch (error) {
    return {
      ok: false,
      code: failedCode,
      message: `${label}子会话启动失败：` + ((error && error.message) || String(error))
    };
  }

  let result = null;
  let runError = null;
  try {
    result = await activation.result;
  } catch (error) {
    runError = error;
  } finally {
    try {
      await activation.dispose();
    } catch { /* ignore */ }
  }

  if (runError || !result || result.stopReason !== 'completed') {
    const rawReason = (result && result.stopReason) || (runError ? 'error' : 'unknown');
    const code = rawReason === 'refusal' ? 'CONTENT_REFUSED' : failedCode;
    return {
      ok: false,
      code,
      message: rawReason === 'refusal'
        ? `${label}子会话被模型拒答（CONTENT_REFUSED）`
        : `${label}子会话未完成（stopReason=${rawReason}）`,
      details: {
        stopReason: String(rawReason),
        diagnostic: String((result && result.diagnostic) || (runError && runError.message) || '').slice(0, 300)
      }
    };
  }

  const text = textOfBlocks(result.output).slice(0, maxTextChars);
  if (!text) {
    return { ok: false, code: failedCode, message: `${label}子会话返回空文本` };
  }
  return {
    ok: true,
    text,
    childId: (activation && activation.childId) || '',
    sessionId: (result && result.sessionId) || ''
  };
}
