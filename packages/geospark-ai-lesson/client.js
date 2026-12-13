// geospark-ai-lesson —— 课程蓝图卡片（浏览器端，回合末尾内联）
//
// 落点：conversation.chat.turnTail（list / session）。宿主在每轮回答结束后渲染该槽位，
// 因此卡片出现在 AI 本轮回复的下方，而不是输入框附近。
// 产品约束：蓝图由 AI 根据教师对话中的自然语言要求生成，卡片只做“展示 + 确认/修改”，
// 不提供课题/案例/年级/课时表单，也不要求教师在这里写提示词。
// 数据来源：GET /geo/lesson/task?sessionId=...（按 sourceTurn 只在本轮渲染）
//           POST /geo/lesson/action（confirm / revise / cancel，带 requestId 与 expectedRevision）
window.__ModuleLoader__.load({
  id: 'geospark-ai-lesson',
  factory: (require) => {
    const React = require('react');
    const h = React.createElement;

    const TASK_ENDPOINT = '/geo/lesson/task';
    const ACTION_ENDPOINT = '/geo/lesson/action';
    const STYLE_ID = 'geo-lesson-card-styles';

    const CSS = [
      '.geo-lesson-card{margin:8px 0 4px;padding:12px 14px;border:1px solid var(--dsw-alias-border-l1);border-radius:12px;',
      'background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);font-size:12.5px;line-height:1.5}',
      '.geo-lesson-card .gl-head{display:flex;align-items:center;gap:8px;margin-bottom:6px}',
      '.geo-lesson-card .gl-title{font-weight:600;font-size:13.5px}',
      '.geo-lesson-card .gl-badge{margin-left:auto;font-size:11px;padding:1px 8px;border-radius:99px;',
      'border:1px solid var(--dsw-alias-border-l1);color:var(--dsw-alias-label-secondary)}',
      '.geo-lesson-card .gl-meta{color:var(--dsw-alias-label-secondary);font-size:11.5px;margin-bottom:8px}',
      '.geo-lesson-card .gl-row{padding:7px 0;border-top:1px dashed var(--dsw-alias-border-l1)}',
      '.geo-lesson-card .gl-row-title{font-weight:600;margin-bottom:2px}',
      '.geo-lesson-card .gl-row-q{color:var(--dsw-alias-label-secondary)}',
      '.geo-lesson-card .gl-intent{margin-top:2px}',
      '.geo-lesson-card .gl-actions{display:flex;flex-wrap:wrap;gap:8px;margin-top:10px}',
      '.geo-lesson-card button{height:28px;padding:0 12px;border-radius:8px;border:1px solid var(--dsw-alias-border-l1);',
      'background:transparent;color:var(--dsw-alias-label-primary);font-size:12px;cursor:pointer}',
      '.geo-lesson-card button.gl-primary{border-color:var(--dsw-alias-brand-primary);color:var(--dsw-alias-brand-primary)}',
      '.geo-lesson-card button:hover{background:var(--dsw-alias-bg-layer-2)}',
      '.geo-lesson-card textarea{width:100%;box-sizing:border-box;margin-top:6px;padding:5px 8px;border-radius:8px;',
      'border:1px solid var(--dsw-alias-border-l1);background:transparent;color:var(--dsw-alias-label-primary);font-size:12px}',
      '.geo-lesson-card .gl-err{color:var(--dsw-alias-danger-primary, #c0392b);margin-top:6px}',
      '.geo-lesson-card .gl-note{color:var(--dsw-alias-label-secondary);font-size:11px;margin-top:6px}'
    ].join('');

    function ensureStyles() {
      if (typeof document === 'undefined' || !document.head) return;
      if (document.getElementById(STYLE_ID)) return;
      const tag = document.createElement('style');
      tag.id = STYLE_ID;
      tag.textContent = CSS;
      document.head.appendChild(tag);
    }

    function newRequestId() {
      try {
        if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return 'ui-' + crypto.randomUUID();
      } catch { /* ignore */ }
      return 'ui-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
    }

    async function postJson(url, body) {
      const response = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify(body)
      });
      let payload = null;
      try { payload = await response.json(); } catch { payload = null; }
      if (!response.ok) {
        const error = new Error((payload && payload.message) || ('HTTP ' + response.status));
        error.payload = payload;
        error.status = response.status;
        throw error;
      }
      return payload;
    }

    const PHASE_LABELS = {
      planning: '构思中',
      awaiting_confirmation: '待你确认',
      researching: '已确认·查证中',
      awaiting_evidence_decision: '缺证据·待你决策',
      drafting: '创作中',
      building: '构建校验中',
      delivered: '已交付',
      cancelled: '已取消'
    };

    function resolveTurnNumber(turnProp) {
      if (typeof turnProp === 'number') return turnProp;
      if (turnProp && typeof turnProp === 'object' && turnProp.turn !== undefined) {
        return Number(turnProp.turn);
      }
      return Number(turnProp);
    }

    function BlueprintCard(props) {
      const sessionId = props.sessionId;
      const turn = resolveTurnNumber(props.turn);
      const seq = props.seq;
      const preset = typeof props.useProjection === 'function' ? props.useProjection('agentPreset') : undefined;
      const [task, setTask] = React.useState(null);
      const [error, setError] = React.useState('');
      const [busy, setBusy] = React.useState(false);
      const [revising, setRevising] = React.useState(false);
      const [feedback, setFeedback] = React.useState('');

      const refresh = React.useCallback(async () => {
        if (!sessionId) return null;
        try {
          const response = await fetch(TASK_ENDPOINT + '?sessionId=' + encodeURIComponent(sessionId), { credentials: 'same-origin' });
          const payload = await response.json();
          if (payload && payload.ok) {
            const next = payload.data || null;
            setTask(next);
            return next;
          }
        } catch (err) { /* 网络抖动不打断界面 */ }
        return null;
      }, [sessionId]);

      // 回合末尾加载任务；若刚结束时仍在落盘窗口，温和补拉一次，不做持续轮询。
      React.useEffect(function () {
        let cancelled = false;
        let retryTimer = null;
        refresh().then(function (data) {
          if (cancelled) return;
          if (!data || data.phase === 'planning') {
            retryTimer = setTimeout(function () {
              if (!cancelled) refresh();
            }, 350);
          }
        });
        return function () {
          cancelled = true;
          if (retryTimer !== null) clearTimeout(retryTimer);
        };
      }, [refresh, seq]);

      if (preset !== undefined && preset !== 'geo-teacher' && preset !== 'geo-lesson-planner') return null;
      if (!task || task.sourceTurn === null || task.sourceTurn === undefined) return null;
      if (!Number.isFinite(turn) || Number(task.sourceTurn) !== turn) return null;

      async function act(action, extra) {
        if (busy || !task) return;
        setBusy(true);
        setError('');
        try {
          const payload = await postJson(ACTION_ENDPOINT, Object.assign({
            taskId: task.taskId,
            sessionId,
            action,
            requestId: newRequestId(),
            expectedRevision: task.revision,
            blueprintVersion: task.blueprintVersion
          }, extra || {}));
          if (payload && payload.ok) {
            if (payload.data) setTask(payload.data);
            setRevising(false);
            setFeedback('');
          }
        } catch (err) {
          if (err.status === 409) {
            try { await refresh(); } catch { /* ignore */ }
            setError('版本已更新，已刷新到当前蓝图，请重新操作');
          } else setError(err.message || '操作失败');
        } finally { setBusy(false); }
      }

      const blueprint = task.blueprint;
      const phase = task.phase;
      if (!blueprint) {
        return h('div', { className: 'geo-lesson-card' },
          h('div', { className: 'gl-head' }, h('span', { className: 'gl-title' }, '课程方案'), h('span', { className: 'gl-badge' }, PHASE_LABELS[phase] || phase)),
          h('div', { className: 'gl-meta' }, '任务 ' + task.taskId + ' 尚无可用蓝图，请在对话中补充备课要求。'),
          error ? h('div', { className: 'gl-err' }, error) : null);
      }

      const head = h('div', { className: 'gl-head' },
        h('span', { className: 'gl-title' }, '课程蓝图 · AI 生成 · 待审议'),
        h('span', { className: 'gl-badge' }, PHASE_LABELS[phase] || phase));

      const basisLine = task.basisRef
        ? h('div', { className: 'gl-meta', key: 'basis' },
            '真依据：' + task.basisRef.module
            + (task.basisRef.standardCode ? ' · 课标 ' + task.basisRef.standardCode : '')
            + ' · ' + task.basisRef.sectionTitle
            + '（图件 ' + (task.basisRef.figureCount || 0) + ' 幅'
            + (task.basisRef.hasInterpretation ? ' · 含逆向解读' : '') + '）')
        : null;

      const body = [
        h('div', { className: 'gl-meta', key: 'meta' },
          '课题：' + (task.brief && task.brief.topic) + '｜' + (task.brief && task.brief.grade) + '｜' + (task.brief && task.brief.duration) + '｜蓝图 v' + task.blueprintVersion + '｜revision ' + task.revision),
        basisLine,
        h('div', { className: 'gl-meta', key: 'boundary' }, '课时边界：' + blueprint.lessonBoundary.scope + '｜主案例：' + blueprint.mainCase),
        h('div', { className: 'gl-meta', key: 'mechanism' }, '核心机理：' + blueprint.coreMechanism),
        ...blueprint.rows.map((row) => h('div', { className: 'gl-row', key: row.stepId },
          h('div', { className: 'gl-row-title' }, row.stage),
          h('div', null, '问题：' + row.questions),
          h('div', { className: 'gl-row-q' }, '知识：' + row.content + '｜素养：' + row.competencies),
          h('div', { className: 'gl-row-q' }, '图件/活动/产出：' + row.artifacts),
          h('div', { className: 'gl-intent' }, '设计意图：' + row.designIntent),
          (row.openQuestions || []).length ? h('div', { className: 'gl-row-q' }, '待查：' + row.openQuestions.join('；')) : null)),
        (blueprint.openQuestions || []).length
          ? h('div', { className: 'gl-row', key: 'open' }, h('div', { className: 'gl-row-title' }, '仍须查证 / 由你决定'), blueprint.openQuestions.map((q, i) => h('div', { key: i }, '· ' + q)))
          : null
      ];

      const evidenceBlock = phase === 'awaiting_evidence_decision' && Array.isArray(task.unresolvedGaps) && task.unresolvedGaps.length
        ? h('div', { className: 'gl-row', key: 'unresolved-gaps' },
            h('div', { className: 'gl-row-title' }, '关键材料未取得（需你决策）'),
            task.unresolvedGaps.map((g, idx) => h('div', { key: g.gapId || idx, className: 'gl-row-q' },
              '· [' + (g.gapId || idx + 1) + '] ' + (g.question || '') + ' — ' + (g.reason || '未取得可读原页'))))
        : null;

      const deliveryBlock = phase === 'delivered' && task.currentDelivery && Array.isArray(task.currentDelivery.files)
        ? h('div', { className: 'gl-row', key: 'delivery-files' },
            h('div', { className: 'gl-row-title' }, '已交付成品（v' + task.currentDelivery.blueprintVersion + ' · ' + task.currentDelivery.format + '）'),
            task.currentDelivery.files.map((f, idx) => h('div', { key: f.name || idx, className: 'gl-row-q' },
              '· ' + f.relativePath + '（' + f.bytes + ' B）')))
        : null;

      const actions = phase === 'awaiting_confirmation' ? [
        h('div', { className: 'gl-actions', key: 'confirm' },
          h('button', { className: 'gl-primary', disabled: busy, onClick: () => act('confirm') }, busy ? '提交中…' : '按此蓝图继续'),
          h('button', { disabled: busy, onClick: () => setRevising(!revising) }, revising ? '收起修改意见' : '修改蓝图'),
          h('button', { disabled: busy, onClick: () => act('cancel') }, '取消本次任务')),
        revising ? h('div', { key: 'revise' },
          h('textarea', { rows: 3, value: feedback, placeholder: '用一句话说明要改什么，例如：主案例换成黄土高原淤地坝，第二节压缩到 12 分钟', onChange: (e) => setFeedback(e.target.value) }),
          h('div', { className: 'gl-actions' },
            h('button', { className: 'gl-primary', disabled: busy || !feedback.trim(), onClick: () => act('revise', { feedback }) }, busy ? '提交中…' : '提交修改意见并重新生成'))) : null
      ] : phase === 'awaiting_evidence_decision' ? [
        h('div', { className: 'gl-actions', key: 'evidence-decision' },
          h('button', { className: 'gl-primary', disabled: busy, onClick: () => act('evidence_decision', { feedback: 'supplement' }) }, '我已补充材料，继续创作'),
          h('button', { disabled: busy, onClick: () => act('evidence_decision', { feedback: 'retry_research' }) }, '继续换源查找'),
          h('button', { disabled: busy, onClick: () => act('evidence_decision', { feedback: 'replan' }) }, '调整主线重新构思'))
      ] : [
        h('div', { className: 'gl-actions', key: 'state' }, h('button', { disabled: busy, onClick: refresh }, '刷新状态'))
      ];

      return h('div', { className: 'geo-lesson-card', 'data-geo-lesson-card': 'card' },
        head, body, evidenceBlock, deliveryBlock, actions,
        error ? h('div', { className: 'gl-err' }, error) : null,
        h('div', { className: 'gl-note' }, '蓝图来自 AI 对本次对话要求的理解；确认或修改都会记录任务版本。未确认前不会生成教案 / 学案 / 逐字稿。'));
    }

    return {
      name: 'geo-lesson-client',
      inject: ['slots'],
      apply(ctx) {
        ensureStyles();
        ctx.effect(function () {
          const dispose = ctx.slots.inject('conversation.chat.turnTail', function () {
            return ctx.slots.register(
              {
                name: 'conversation.chat.turnTail',
                id: 'geo-lesson-blueprint',
                order: 20,
                inject: function (sessionId) { return { sessionId: sessionId }; }
              },
              BlueprintCard
            );
          });
          return function () { if (typeof dispose === 'function') dispose(); };
        }, 'geo-lesson:blueprint-card');
        ctx.effect(function () {
          return function () {
            if (typeof document === 'undefined') return;
            const tag = document.getElementById(STYLE_ID);
            if (tag && tag.parentNode) tag.parentNode.removeChild(tag);
          };
        }, 'geo-lesson:styles');
      }
    };
  }
});
