// geospark-ai-lesson —— 课程蓝图卡片（浏览器端）
//
// 落点：conversation.composer.dock（list / session，宿主已分配空间）。
// 产品约束：蓝图由 AI 根据教师对话中的自然语言要求生成，卡片只负责“展示 + 确认/修改”，
// 不提供任何课题/案例/年级/课时表单，也不要求教师在这里写提示词。
// 仅在 agentPreset === 'geo-lesson-planner' 的会话显示；数据来源：
//   GET  /geo/lesson/task?sessionId=...   读取 AI 生成并落盘的任务
//   POST /geo/lesson/action               confirm / revise / cancel（教师事件，带 requestId 与 expectedRevision）
window.__ModuleLoader__.load({
  id: 'geospark-ai-lesson',
  factory: (require) => {
    const React = require('react');
    const h = React.createElement;

    const PRESET_ID = 'geo-lesson-planner';
    const TASK_ENDPOINT = '/geo/lesson/task';
    const ACTION_ENDPOINT = '/geo/lesson/action';
    const STYLE_ID = 'geo-lesson-card-styles';

    const CSS = [
      '.geo-lesson-card{margin:0 0 8px;padding:12px 14px;border:1px solid var(--dsw-alias-border-l1);border-radius:12px;',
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
      '.geo-lesson-card .gl-note{color:var(--dsw-alias-label-secondary);font-size:11px;margin-top:6px}',
      '.geo-lesson-hint{margin:0 0 8px;padding:8px 12px;border:1px dashed var(--dsw-alias-border-l1);border-radius:10px;',
      'color:var(--dsw-alias-label-secondary);font-size:11.5px}'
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
      researching: '已确认·待查证',
      drafting: '草稿',
      building: '构建中',
      delivered: '已交付',
      cancelled: '已取消'
    };

    function BlueprintCard(props) {
      const sessionId = props.sessionId;
      const preset = typeof props.useProjection === 'function' ? props.useProjection('agentPreset') : undefined;
      const [task, setTask] = React.useState(null);
      const [loaded, setLoaded] = React.useState(false);
      const [error, setError] = React.useState('');
      const [busy, setBusy] = React.useState(false);
      const [revising, setRevising] = React.useState(false);
      const [feedback, setFeedback] = React.useState('');

      const refresh = React.useCallback(async () => {
        if (!sessionId) return;
        try {
          const response = await fetch(TASK_ENDPOINT + '?sessionId=' + encodeURIComponent(sessionId), { credentials: 'same-origin' });
          const payload = await response.json();
          if (payload && payload.ok) {
            setTask(payload.data || null);
            setLoaded(true);
          }
        } catch (err) { /* 网络抖动不打断界面 */ }
      }, [sessionId]);

      React.useEffect(function () {
        if (preset !== PRESET_ID) return undefined;
        refresh();
        const timer = window.setInterval(refresh, 4000);
        return function () { window.clearInterval(timer); };
      }, [preset, sessionId, refresh]);

      if (preset !== PRESET_ID) return null;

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

      // 没有任务时不渲染输入表单：蓝图只能由 AI 在对话中生成。
      if (!task) {
        if (!loaded) return null;
        return h('div', { className: 'geo-lesson-hint' },
          '直接在下方用一句话说明课题、年级、课时与案例方向，AI 会生成课程蓝图并在这里等待你确认。');
      }

      const blueprint = task.blueprint;
      const phase = task.phase;
      if (!blueprint) {
        return h('div', { className: 'geo-lesson-card' },
          h('div', { className: 'gl-head' }, h('span', { className: 'gl-title' }, '课程方案'), h('span', { className: 'gl-badge' }, PHASE_LABELS[phase] || phase)),
          h('div', { className: 'gl-meta' }, '任务 ' + task.taskId + ' 尚无可用蓝图，请在对话中说明备课要求。'),
          error ? h('div', { className: 'gl-err' }, error) : null);
      }

      const head = h('div', { className: 'gl-head' },
        h('span', { className: 'gl-title' }, '课程蓝图 · AI 生成 · 待审议'),
        h('span', { className: 'gl-badge' }, PHASE_LABELS[phase] || phase));

      const body = [
        h('div', { className: 'gl-meta', key: 'meta' },
          '课题：' + (task.brief && task.brief.topic) + '｜' + (task.brief && task.brief.grade) + '｜' + (task.brief && task.brief.duration) + '｜蓝图 v' + task.blueprintVersion + '｜revision ' + task.revision),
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

      const actions = phase === 'awaiting_confirmation' ? [
        h('div', { className: 'gl-actions', key: 'confirm' },
          h('button', { className: 'gl-primary', disabled: busy, onClick: () => act('confirm') }, busy ? '提交中…' : '按此蓝图继续'),
          h('button', { disabled: busy, onClick: () => setRevising(!revising) }, revising ? '收起修改意见' : '修改蓝图'),
          h('button', { disabled: busy, onClick: () => act('cancel') }, '取消本次任务')),
        revising ? h('div', { key: 'revise' },
          h('textarea', { rows: 3, value: feedback, placeholder: '用一句话说明要改什么，例如：主案例换成黄土高原淤地坝，第二节压缩到 12 分钟', onChange: (e) => setFeedback(e.target.value) }),
          h('div', { className: 'gl-actions' },
            h('button', { className: 'gl-primary', disabled: busy || !feedback.trim(), onClick: () => act('revise', { feedback }) }, busy ? '提交中…' : '提交修改意见并重新生成'))) : null
      ] : [
        h('div', { className: 'gl-actions', key: 'state' }, h('button', { disabled: busy, onClick: refresh }, '刷新状态'))
      ];

      return h('div', { className: 'geo-lesson-card', 'data-geo-lesson-card': 'card' },
        head, body, actions,
        error ? h('div', { className: 'gl-err' }, error) : null,
        h('div', { className: 'gl-note' }, '蓝图来自 AI 对本次对话要求的理解；确认或修改都会记录任务版本。未确认前不会生成教案 / 学案 / 逐字稿。'));
    }

    return {
      name: 'geo-lesson-client',
      inject: ['slots'],
      apply(ctx) {
        ensureStyles();
        ctx.effect(function () {
          const dispose = ctx.slots.inject('conversation.composer.dock', function () {
            return ctx.slots.register(
              { name: 'conversation.composer.dock', id: 'geo-lesson-blueprint', order: 20, label: '课程蓝图' },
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
