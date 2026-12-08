/**
 * Trellis Board Frontend (Zero-dependency vanilla JS, strictly read-only)
 */
(function () {
  const POLL_WORKER_ACTIVE_MS = 2000;
  const POLL_NORMAL_MS = 5000;
  const POLL_HIDDEN_MS = 60000;

  const state = {
    activeTab: 'tasks',
    taskFilter: 'active',      // 'active' | 'risk' | 'archived'
    staleDays: 7,
    taskSearch: '',
    focusedTaskDir: '',
    resolvedFocusedDir: '',
    focusMenuOpen: false,
    toggledStages: new Map(),  // `${taskDir}:${stageIndex}` -> boolean
    expandedSteps: new Set(),  // `${taskDir}:${stageIndex}:${sgIdx}:${order}`
    showCompletedChildren: false,
    showCompletedShelf: false,
    showStaleShelf: false,
    showAllDirtyFiles: false,
    expandedTasks: new Set(),
    expandedMsgs: new Set(),
    expandedThreads: new Set(),
    kindFilter: 'messages',    // 'messages' | 'all' | 'alerts'
    boardSearch: '',
    boardActor: null,
    followBoard: true,
    hideTerminalWorkers: false,
    graphMode: 'graph',        // 'graph' | 'threads'
    hideTerminalGraph: false,
    hostWorkspaces: [],
    manualWorkspace: '',
    selectedChannelId: '',
    etag: '',
    data: null,
    pollTimer: null,
    toastTimer: null,
    inFlight: false,
  };

  const $ = (id) => document.getElementById(id);

  // -------------------------------------------------------------------------
  // Theme detection from Antigravity host CSS variables (--background)
  // -------------------------------------------------------------------------
  function parseRgb(str) {
    if (!str) return null;
    const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(str.trim());
    if (hex) {
      let h = hex[1];
      if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
      return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
    }
    const rgb = /rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)/i.exec(str);
    if (rgb) return [Number(rgb[1]), Number(rgb[2]), Number(rgb[3])];
    return null;
  }

  function syncThemeFromRoot() {
    const bg = getComputedStyle(document.documentElement).getPropertyValue('--background').trim();
    const rgb = parseRgb(bg);
    if (!rgb) {
      const dark = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
      document.documentElement.dataset.theme = dark ? 'dark' : 'light';
      return;
    }
    const lum = (0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2]) / 255;
    document.documentElement.dataset.theme = lum < 0.5 ? 'dark' : 'light';
  }

  new MutationObserver(syncThemeFromRoot).observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['style'],
  });
  syncThemeFromRoot();

  // -------------------------------------------------------------------------
  // Utilities
  // -------------------------------------------------------------------------
  const ICONS = {
    check: '<svg class="svg-ic" viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="6" stroke-opacity="0.35"/><path d="M5.5 8.2 7.2 10 10.7 6.2"/></svg>',
    current: '<svg class="svg-ic" viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="6" stroke-opacity="0.35"/><circle cx="8" cy="8" r="2.6" fill="currentColor" stroke="none"/></svg>',
    pending: '<svg class="svg-ic" viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="5.5" stroke-opacity="0.45"/></svg>',
    partial: '<svg class="svg-ic" viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="5.5" stroke-opacity="0.45"/><path d="M8 2.5A5.5 5.5 0 0 1 8 13.5Z" fill="currentColor" stroke="none" opacity="0.65"/></svg>',
    chevDown: '<svg class="svg-ic svg-ic-xs" viewBox="0 0 16 16" aria-hidden="true"><path d="M4.5 6.2 8 9.8l3.5-3.6"/></svg>',
    chevRight: '<svg class="svg-ic svg-ic-xs" viewBox="0 0 16 16" aria-hidden="true"><path d="M6.2 4.5 9.8 8l-3.6 3.5"/></svg>',
    chevLeft: '<svg class="svg-ic svg-ic-xs" viewBox="0 0 16 16" aria-hidden="true"><path d="M9.8 4.5 6.2 8l3.6 3.5"/></svg>',
    arrowUp: '<svg class="svg-ic svg-ic-xs" viewBox="0 0 16 16" aria-hidden="true"><path d="M8 12.5V3.5M4.5 7 8 3.5 11.5 7"/></svg>',
    doc: '<svg class="svg-ic svg-ic-xs" viewBox="0 0 16 16" aria-hidden="true"><path d="M4.5 2.5h5l2.5 2.5v8.5h-7.5zM9.5 2.5V5H12"/></svg>',
  };

  function esc(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  // Safe inline markdown renderer (escapes HTML first, then formats `code` and **bold** only)
  function renderInlineMd(str) {
    return esc(str)
      .replace(/`([^`\n]{1,120})`/g, '<code class="inline-code">$1</code>')
      .replace(/\*\*([^*\n]{1,120})\*\*/g, '<strong>$1</strong>');
  }

  function syncStickyOffsets() {
    const header = document.querySelector('.header');
    const frozen = $('frozen-summary');
    const headerH = header ? Math.round(header.getBoundingClientRect().height) : 88;
    document.documentElement.style.setProperty('--tb-header-h', `${headerH}px`);
    const frozenVisible = frozen && !frozen.classList.contains('hidden');
    const frozenH = frozenVisible ? Math.round(frozen.getBoundingClientRect().height) : 0;
    const stageTop = headerH + frozenH;
    const openStageHead = document.querySelector('.stage-box.is-open > .stage-header');
    const stageHeadH = openStageHead ? Math.round(openStageHead.getBoundingClientRect().height) : 38;
    const subTop = stageTop + stageHeadH;
    document.documentElement.style.setProperty('--tb-sticky-stage-top', `${stageTop}px`);
    document.documentElement.style.setProperty('--tb-sticky-sub-top', `${subTop}px`);
    return { headerH, frozenH, stageTop, stageHeadH, subTop };
  }

  function findByAttr(root, attr, value) {
    if (!root) return null;
    const nodes = root.querySelectorAll(`[${attr}]`);
    for (const node of nodes) {
      if (node.getAttribute(attr) === value) return node;
    }
    return null;
  }

  function getScopeDescriptor(el) {
    if (!el) return { kind: 'doc', taskRel: '' };
    if (el.closest('#active-focus-card')) return { kind: 'focus', taskRel: '' };
    const card = el.closest('.task-card[data-task-rel]');
    if (card) return { kind: 'card', taskRel: card.getAttribute('data-task-rel') || '' };
    return { kind: 'doc', taskRel: '' };
  }

  function resolveScopeRoot(scope) {
    if (scope.kind === 'focus') return $('active-focus-card');
    if (scope.kind === 'card') return findByAttr($('tasks-content'), 'data-task-rel', scope.taskRel);
    return document;
  }

  // Keeps the clicked toggle/header visually anchored across innerHTML re-renders,
  // preventing viewport jumps when collapsing a sticky stage header or long expanded item.
  function preserveAnchorScroll(anchorEl, findAfterEl, renderFn, getMinVisibleTop) {
    if (!anchorEl) {
      renderFn();
      return;
    }
    const beforeTop = anchorEl.getBoundingClientRect().top;
    const wasFocusVisible =
      document.activeElement === anchorEl &&
      typeof anchorEl.matches === 'function' &&
      anchorEl.matches(':focus-visible');

    renderFn();
    const metrics = syncStickyOffsets();
    const afterEl = findAfterEl();
    if (!afterEl) return;

    const minTop = typeof getMinVisibleTop === 'function'
      ? getMinVisibleTop(metrics)
      : metrics.stageTop;
    const targetTop = Math.max(beforeTop, minTop);
    const afterTop = afterEl.getBoundingClientRect().top;
    const delta = afterTop - targetTop;
    if (Math.abs(delta) > 1) {
      window.scrollTo({
        top: Math.max(0, window.scrollY + delta),
        left: window.scrollX,
        behavior: 'instant',
      });
    }
    if (wasFocusVisible && typeof afterEl.focus === 'function') {
      afterEl.focus({ preventScroll: true });
    }
  }

  function showToast(msg) {
    const el = $('toast');
    if (!el) return;
    el.textContent = msg;
    el.classList.remove('hidden');
    clearTimeout(state.toastTimer);
    state.toastTimer = setTimeout(() => el.classList.add('hidden'), 2200);
  }

  async function copyText(text, label) {
    try {
      await navigator.clipboard.writeText(text);
      showToast(label || '已复制到剪贴板');
    } catch {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      try {
        document.execCommand('copy');
        showToast(label || '已复制到剪贴板');
      } catch {
        showToast('复制失败，请手动复制');
      }
      document.body.removeChild(ta);
    }
  }

  function openFileInHost(uri, fallbackName) {
    if (!uri) return;
    if (window.sidecar?.ui?.toggleAuxPane) {
      window.sidecar.ui.toggleAuxPane({ tabType: 'fileView', uri });
      showToast(`已打开 ${fallbackName || '文件'}`);
    } else {
      copyText(uri, '已复制文件 URI');
    }
  }

  function formatRelativeTime(isoOrMs) {
    if (!isoOrMs) return '未知';
    const ms = typeof isoOrMs === 'number' ? isoOrMs : Date.parse(isoOrMs);
    if (!Number.isFinite(ms)) return '未知';
    const diff = Math.max(0, Date.now() - ms);
    const min = Math.floor(diff / 60000);
    if (min < 1) return '刚刚';
    if (min < 60) return `${min} 分钟前`;
    const hr = Math.floor(min / 60);
    if (hr < 24) return `${hr} 小时前`;
    const day = Math.floor(hr / 24);
    return `${day} 天前`;
  }

  function formatClock(iso) {
    if (!iso) return '';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    const now = new Date();
    const sameDay = d.toDateString() === now.toDateString();
    const hh = String(d.getHours()).padStart(2, '0');
    const mm = String(d.getMinutes()).padStart(2, '0');
    if (sameDay) return `${hh}:${mm}`;
    return `${d.getMonth() + 1}/${d.getDate()} ${hh}:${mm}`;
  }

  function formatDurationSince(iso) {
    if (!iso) return '';
    const ms = Date.parse(iso);
    if (!Number.isFinite(ms)) return '';
    const sec = Math.max(0, Math.floor((Date.now() - ms) / 1000));
    if (sec < 60) return `${sec}s`;
    const min = Math.floor(sec / 60);
    if (min < 60) return `${min}m ${sec % 60}s`;
    const hr = Math.floor(min / 60);
    return `${hr}h ${min % 60}m`;
  }

  function formatPhaseLabel(phase) {
    switch (phase) {
      case 'plan': return 'Plan';
      case 'implement': return 'Implement';
      case 'review': return 'Review';
      case 'completed': return 'Completed';
      case 'archived': return 'Archived';
      default: return phase || 'Unknown';
    }
  }

  function highlightMentions(text) {
    return esc(text).replace(/(^|\s)(@[A-Za-z0-9._-]+)/g, '$1<span class="mention-pill">$2</span>');
  }

  function isTaskFlowing(task, focusedDir = '') {
    if (!task || task.archived) return false;
    const st = String(task.status || '').toLowerCase();
    if (task.phase === 'plan' || st === 'planning' || st === 'plan' || st === 'todo' || st === 'draft') return false;
    if (st === 'completed' || st === 'done' || task.freshness === 'completed_unarchived') return false;
    if (task.activeSessions && task.activeSessions.length > 0) return true;
    if (task.dirtyRelatedFiles && task.dirtyRelatedFiles.length > 0 && task.freshness !== 'stale') return true;
    if (focusedDir && task.dirName === focusedDir) {
      return st === 'in_progress' || st === 'in-progress' || st === 'review' || st === 'in_review' || task.freshness === 'active' || task.freshness === 'fresh';
    }
    return false;
  }

  function renderProgressTrackHtml(pct, { flowing = false, hero = false } = {}) {
    const clamped = Math.max(0, Math.min(100, Number(pct) || 0));
    const isComplete = clamped >= 100;
    const isActiveFlow = flowing && !isComplete;
    const isZeroFlow = isActiveFlow && clamped === 0;
    const trackCls = [
      'progress-track',
      hero ? 'is-hero' : '',
      isActiveFlow ? 'is-flowing' : '',
      isZeroFlow ? 'is-flowing-zero' : '',
    ].filter(Boolean).join(' ');
    const fillCls = [
      'progress-fill',
      isComplete ? 'is-complete' : '',
      isActiveFlow && clamped > 0 ? 'is-flowing' : '',
    ].filter(Boolean).join(' ');
    return `<div class="${trackCls}"><div class="${fillCls}" style="width:${clamped}%"></div></div>`;
  }

  // -------------------------------------------------------------------------
  // Polling & API fetch
  // -------------------------------------------------------------------------
  async function fetchState({ force = false, refresh = false } = {}) {
    if (state.inFlight) return;
    state.inFlight = true;
    try {
      const params = new URLSearchParams();
      params.set('staleDays', String(state.staleDays));
      if (state.hostWorkspaces.length > 0) {
        params.set('workspaces', JSON.stringify(state.hostWorkspaces));
      }
      if (state.manualWorkspace) {
        params.set('workspace', state.manualWorkspace);
      }
      if (state.selectedChannelId) {
        params.set('channel', state.selectedChannelId);
      }
      if (refresh) {
        params.set('refresh', '1');
      }
      if (!force && !refresh && state.etag) {
        params.set('etag', state.etag);
      }

      const fetcher = window.sidecar?.fetch ? window.sidecar.fetch : window.fetch.bind(window);
      const resp = await fetcher(`/api/state?${params.toString()}`, { method: 'GET' });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const json = await resp.json();

      $('live-indicator').classList.remove('warn');
      $('live-label').textContent = 'Live';

      if (json.unchanged) return;
      state.etag = json.etag || '';
      state.data = json;
      if (json.channels?.selectedId && !state.selectedChannelId) {
        state.selectedChannelId = json.channels.selectedId;
      }

      $('loading').classList.add('hidden');
      $('app').classList.remove('hidden');
      renderAll();
    } catch (err) {
      $('live-indicator').classList.add('warn');
      $('live-label').textContent = 'Reconnecting';
      if (!state.data) {
        $('loading').querySelector('.loading-text').textContent = `连接失败：${err.message || err}`;
      }
    } finally {
      state.inFlight = false;
      schedulePoll();
    }
  }

  function schedulePoll() {
    clearTimeout(state.pollTimer);
    let delay = POLL_NORMAL_MS;
    if (document.hidden) {
      delay = POLL_HIDDEN_MS;
    } else if ((state.data?.channels?.midTurnWorkerTotal || 0) > 0) {
      delay = POLL_WORKER_ACTIVE_MS;
    }
    state.pollTimer = setTimeout(() => fetchState(), delay);
  }

  // -------------------------------------------------------------------------
  // Rendering: Header & Tabs
  // -------------------------------------------------------------------------
  function renderHeader() {
    const d = state.data;
    if (!d) return;
    const proj = d.project;
    const ch = d.channels;

    $('project-title').textContent = proj?.projectName ? `${proj.projectName} · Trellis` : 'Trellis Board';

    const branchEl = $('git-branch');
    if (proj?.found && proj.git?.isGit && proj.git.branch) {
      branchEl.textContent = proj.git.branch;
      branchEl.classList.remove('hidden');
    } else {
      branchEl.classList.add('hidden');
    }

    const parts = [];
    if (proj?.found) {
      const s = proj.summary;
      parts.push(`${s.totalActive} 个活跃任务`);
      if (s.dirtyFileCount > 0) parts.push(`正在改动 ${s.dirtyFileCount} 个文件`);
      if (s.staleCount > 0) parts.push(`${s.staleCount} 个严重过时`);
      if (s.agingCount > 0) parts.push(`${s.agingCount} 个待跟进`);
      if (proj.developer) parts.push(`开发者 ${proj.developer}`);
    } else {
      parts.push('当前目录无 .trellis');
    }
    parts.push(`${ch.total} 个频道`);
    if (ch.activeWorkerTotal > 0) {
      parts.push(`${ch.midTurnWorkerTotal}/${ch.activeWorkerTotal} Worker 执行中`);
    }
    $('header-meta').textContent = parts.join(' · ');

    // Tab counts
    const tasksBadge = $('badge-tasks');
    const staleBadge = $('badge-stale');
    if (proj?.found && proj.summary.totalActive > 0) {
      tasksBadge.textContent = String(proj.summary.totalActive);
      tasksBadge.classList.remove('hidden');
    } else {
      tasksBadge.classList.add('hidden');
    }

    const riskTotal = proj?.found ? (proj.summary.staleCount + proj.summary.agingCount) : 0;
    if (riskTotal > 0) {
      staleBadge.textContent = proj.summary.staleCount > 0 ? `${proj.summary.staleCount} 过时` : `${proj.summary.agingCount} 预警`;
      staleBadge.classList.remove('hidden');
    } else {
      staleBadge.classList.add('hidden');
    }

    const detail = ch.detail;
    const boardBadge = $('badge-board');
    if (detail && detail.totalEvents > 0) {
      boardBadge.textContent = String(detail.totalEvents);
      boardBadge.classList.remove('hidden');
    } else {
      boardBadge.classList.add('hidden');
    }

    const workersBadge = $('badge-workers');
    if (detail && detail.workers.length > 0) {
      workersBadge.textContent = String(detail.workers.length);
      workersBadge.classList.remove('hidden');
    } else {
      workersBadge.classList.add('hidden');
    }

    const isForum = detail?.meta?.type === 'forum';
    $('tab-label-graph').textContent = isForum ? 'Threads / Graph' : 'Graph';
    const graphBadge = $('badge-graph');
    if (isForum && detail.threads.length > 0) {
      graphBadge.textContent = String(detail.threads.length);
      graphBadge.classList.remove('hidden');
    } else {
      graphBadge.classList.add('hidden');
    }

    const docsCount = proj?.found ? (proj.specs.length + proj.journals.length + (proj.workflowUri ? 1 : 0)) : 0;
    const docsBadge = $('badge-docs');
    if (docsCount > 0) {
      docsBadge.textContent = String(docsCount);
      docsBadge.classList.remove('hidden');
    } else {
      docsBadge.classList.add('hidden');
    }

    // Workspace candidates inside drawer
    const candWrap = $('ws-candidates');
    const activePath = d.workspaces?.activePath || '';
    const cands = d.workspaces?.candidates || [];
    if (cands.length > 0) {
      candWrap.innerHTML = cands
        .map((c) => {
          const isCur = c.path.toLowerCase() === activePath.toLowerCase();
          const tag = c.hasTrellis ? '✓ .trellis' : '无 .trellis';
          return `<button type="button" class="ws-chip ${isCur ? 'active' : ''}" data-pick-ws="${esc(c.path)}" title="${esc(c.path)}">${esc(c.path)} (${tag})</button>`;
        })
        .join('');
    } else {
      candWrap.innerHTML = '<span class="muted-text">输入包含 .trellis/ 的本地目录路径即可预览其任务与过时雷达。</span>';
    }
  }

  // -------------------------------------------------------------------------
  // Rendering: Ordered Execution Plan & Ordered Children Pipeline
  // -------------------------------------------------------------------------
  function renderExecutionPlanHtml(task, { omitSummaryHeader = false } = {}) {
    const plan = task.executionPlan;
    if (!plan || !plan.stages || plan.stages.length === 0) return '';

    const orderHtml = !omitSummaryHeader && plan.orderNote
      ? `<div class="focus-order-strip"><strong>执行顺序：</strong>${esc(plan.orderNote)}</div>`
      : '';

    const nextHtml = plan.nextStep
      ? `<div class="focus-next-strip"><span class="focus-next-badge">下一步</span><span class="focus-next-text">阶段 ${plan.nextStep.stageIndex}${plan.nextStep.subgroupTitle ? ` · ${esc(plan.nextStep.subgroupTitle)}` : ''} #${plan.nextStep.itemOrder}：${renderInlineMd(plan.nextStep.text)}</span></div>`
      : `<div class="focus-next-strip"><span class="focus-next-badge">已完成</span><span class="focus-next-text">${esc(plan.sourceFile)} 中全部 ${plan.total} 项步骤均已勾选完成</span></div>`;

    const stagesHtml = plan.stages.map((st) => {
      const toggleKey = `${task.dirName}:${st.index}`;
      const defaultOpen = st.status === 'current';
      const isOpen = state.toggledStages.has(toggleKey) ? state.toggledStages.get(toggleKey) : defaultOpen;

      const icon =
        st.status === 'done' ? ICONS.check :
        st.status === 'current' ? ICONS.current :
        st.status === 'in_progress' ? ICONS.partial : ICONS.pending;
      const iconCls =
        st.status === 'done' ? 'st-done' :
        st.status === 'current' ? 'st-current' :
        st.status === 'in_progress' ? 'st-progress' : 'st-pending';
      const boxCls = [
        st.status === 'current' ? 'is-current' : '',
        st.status === 'done' ? 'is-done' : '',
        isOpen ? 'is-open' : '',
      ].filter(Boolean).join(' ');

      const commitsHtml = (st.commits || []).slice(0, 2).map((h) => `<span class="pill pill-mono">${esc(h)}</span>`).join('');

      let bodyHtml = '';
      if (isOpen) {
        bodyHtml = `<div class="stage-body">${st.subgroups.map((sg, sgIdx) => {
          const sgHead = sg.title
            ? `<div class="subgroup-title"><span>${renderInlineMd(sg.title)}</span><span class="muted-text">${sg.done}/${sg.total}</span></div>`
            : '';
          const itemsHtml = sg.items.map((it) => {
            const stepKey = `${task.dirName}:${st.index}:${sgIdx}:${it.order}`;
            const stepExpanded = state.expandedSteps.has(stepKey);
            const hasExtra = (it.notes && it.notes.length > 0) || (it.fullText && it.fullText.length > 68);
            const rowCls = [
              it.done ? 'is-done' : it.isNext ? 'is-next' : '',
              stepExpanded ? 'is-step-expanded' : '',
            ].filter(Boolean).join(' ');
            const checkIcon = it.done ? ICONS.check : it.isNext ? ICONS.current : ICONS.pending;
            const displayText = stepExpanded ? (it.fullText || it.text) : it.text;
            const notesHtml = stepExpanded
              ? (it.notes || []).map((n) => `<div class="step-subnote">${renderInlineMd(n)}</div>`).join('')
              : '';
            const extraTag = hasExtra
              ? `<span class="step-more-tag">${stepExpanded ? '收起' : it.notes?.length ? `+${it.notes.length} 补充` : '全文'}</span>`
              : '';
            return `
              <div class="step-row ${rowCls}" data-toggle-step="${esc(stepKey)}" title="${stepExpanded ? '点击收起' : '点击展开完整内容'}">
                <span class="step-check">${checkIcon}<span class="step-num">${it.order}.</span></span>
                <div class="step-content">
                  <div class="step-headline-row">
                    <div class="step-text">${renderInlineMd(displayText)}</div>
                    ${extraTag}
                  </div>
                  ${notesHtml}
                </div>
              </div>
            `;
          }).join('');
          return `<div>${sgHead}<div class="step-items">${itemsHtml}</div></div>`;
        }).join('')}</div>`;
      }

      return `
        <div class="stage-box ${boxCls}">
          <button type="button" class="stage-header" data-toggle-stage="${esc(toggleKey)}" data-default-open="${defaultOpen ? '1' : '0'}" aria-expanded="${isOpen ? 'true' : 'false'}">
            <span class="stage-icon ${iconCls}">${icon}</span>
            <span class="stage-title" title="${esc(st.title)}">${st.index}. ${esc(st.title)}</span>
            ${commitsHtml}
            <span class="stage-meta">${st.done}/${st.total} ${isOpen ? ICONS.chevDown : ICONS.chevRight}</span>
          </button>
          ${bodyHtml}
        </div>
      `;
    }).join('');

    const progressHeaderHtml = omitSummaryHeader
      ? ''
      : `
      <div class="progress-block">
        <div class="progress-head">
          <span>${esc(plan.sourceFile)} 执行步骤 · 阶段 ${plan.completedStages}/${plan.totalStages} 完成（${plan.done}/${plan.total} 项）</span>
          <span>${plan.percent}%</span>
        </div>
        ${renderProgressTrackHtml(plan.percent, { flowing: isTaskFlowing(task, state.resolvedFocusedDir) })}
      </div>`;

    return `
      ${progressHeaderHtml}
      ${orderHtml}
      ${nextHtml}
      <div class="stage-list">${stagesHtml}</div>
    `;
  }

  function renderOrderedChildrenHtml(task) {
    const all = task.orderedChildren || [];
    if (all.length === 0) return '';
    const sp = task.subtaskProgress;
    const shown = state.showCompletedChildren
      ? all
      : all.filter((c) => !c.archived && c.status !== 'completed' && c.status !== 'done');
    const hiddenDoneCount = all.length - shown.length;

    const rowsHtml = shown.length > 0
      ? shown.map((c) => {
          const isDone = c.archived || c.status === 'completed' || c.status === 'done';
          const icon = isDone ? ICONS.check : c.phase === 'implement' || c.phase === 'review' ? ICONS.current : ICONS.pending;
          const iconCls = isDone ? 'st-done' : c.phase === 'implement' || c.phase === 'review' ? 'st-current' : 'st-pending';
          const progTag = c.progress ? `<span class="pill pill-mono">${c.progress.done}/${c.progress.total}</span>` : '';
          const stageTag = c.currentStageTitle ? `<span class="pill" title="当前阶段">${esc(c.currentStageTitle.slice(0, 18))}</span>` : '';
          const actionBtn = !c.archived && c.status !== 'missing'
            ? `<button type="button" class="mini-btn" data-focus-task="${esc(c.dirName)}" title="切到顶部查看此子任务的详细步骤">查看</button>`
            : c.primaryDocUri
              ? `<button type="button" class="mini-btn" data-open-uri="${esc(c.primaryDocUri)}" data-open-name="${esc(c.primaryDocName || c.dirName)}">文档</button>`
              : '';
          return `
            <div class="child-row ${isDone ? 'is-done' : ''}">
              <span class="child-order">#${c.order}</span>
              <span class="stage-icon ${iconCls}">${icon}</span>
              <span class="child-title" title="${esc(c.dirName)} · ${esc(c.title)}">${esc(c.title)}</span>
              ${stageTag}
              ${progTag}
              <span class="pill">${esc(c.archived ? '已归档' : c.status)}</span>
              ${actionBtn}
            </div>
          `;
        }).join('')
      : `<div class="muted-text">全部 ${all.length} 个子任务均已完成或归档。</div>`;

    return `
      <div class="children-box">
        <div class="children-head">
          <span>有序子任务（${sp ? `${sp.done}/${sp.total} 完成` : all.length}）</span>
          <button type="button" class="mini-btn" data-toggle-completed-children="1">
            ${state.showCompletedChildren ? '仅看未完成' : `显示全部 ${all.length} 项${hiddenDoneCount > 0 ? `（含 ${hiddenDoneCount} 已完）` : ''}`}
          </button>
        </div>
        <div class="children-list">${rowsHtml}</div>
      </div>
    `;
  }

  function renderFrozenSummary(focused) {
    const el = $('frozen-summary');
    if (!el) return;
    if (!focused) {
      el.classList.add('hidden');
      syncStickyOffsets();
      return;
    }

    const plan = focused.executionPlan;
    const sp = focused.subtaskProgress;
    const hasProgress = Boolean((plan && plan.total > 0) || (sp && sp.total > 0));
    if (!hasProgress) {
      el.classList.add('hidden');
      syncStickyOffsets();
      return;
    }

    el.classList.remove('hidden');

    let pct = 0;
    let statText = '';
    let subLine = '';

    if (sp && sp.total > 0 && (!plan || focused.orderedChildren?.length > 0)) {
      pct = sp.percent ?? 0;
      statText = `子任务 ${sp.done}/${sp.total} (${pct}%)`;
      subLine = `<span>进行中 ${sp.inProgress} · 待开始 ${sp.pending} · 已完成 ${sp.done}</span>`;
    } else if (plan) {
      pct = plan.percent ?? 0;
      statText = `阶段 ${plan.completedStages}/${plan.totalStages} · ${plan.done}/${plan.total} (${pct}%)`;
      const curStage = plan.currentStageTitle
        ? `<span class="frozen-stage-name" title="当前阶段 ${plan.currentStageIndex}：${esc(plan.currentStageTitle)}">当前：阶段 ${plan.currentStageIndex} · ${esc(plan.currentStageTitle)}</span>`
        : `<span class="frozen-stage-name">全部步骤已完成</span>`;
      subLine = curStage;
    }

    const orderLine = plan?.orderNote
      ? `<div class="frozen-order" title="${esc(plan.orderNote)}"><strong>顺序：</strong>${esc(plan.orderNote)}</div>`
      : '';

    const isFocusedFlowing = isTaskFlowing(focused, focused.dirName);

    el.innerHTML = `
      <div class="frozen-top">
        <span class="frozen-title" title="${esc(focused.dirName)} · ${esc(focused.title)}">${esc(focused.title)}</span>
        <span class="frozen-stat"><strong>${pct}%</strong> · ${esc(statText.replace(/\s*\(\d+%\)$/, ''))}</span>
        <div class="frozen-actions">
          <button type="button" class="ghost-btn is-icon-only" data-scroll-top="1" aria-label="回到顶部" title="回到顶部">${ICONS.arrowUp}</button>
        </div>
      </div>
      ${renderProgressTrackHtml(pct, { flowing: isFocusedFlowing, hero: true })}
      <div class="frozen-subrow">${subLine}</div>
      ${orderLine}
    `;

    syncStickyOffsets();
    requestAnimationFrame(syncStickyOffsets);
  }

  function renderActiveFocusCard() {
    const el = $('active-focus-card');
    const proj = state.data?.project;
    if (!proj || !proj.found) {
      state.resolvedFocusedDir = '';
      el.classList.add('hidden');
      renderFrozenSummary(null);
      return;
    }

    const hasNewBackend = Array.isArray(proj.focusCandidates);
    const candidateDirs = hasNewBackend
      ? proj.focusCandidates
      : (proj.tasks || [])
          .filter((t) => t.status === 'in_progress' || t.status === 'review' || (t.activeSessions && t.activeSessions.length > 0))
          .slice(0, 8)
          .map((t) => t.dirName);

    const candidates = candidateDirs
      .map((dir) => proj.tasks.find((t) => t.dirName === dir))
      .filter(Boolean);

    if (candidates.length === 0) {
      state.resolvedFocusedDir = '';
      el.classList.add('hidden');
      renderFrozenSummary(null);
      return;
    }

    let focused = state.focusedTaskDir
      ? proj.tasks.find((t) => t.dirName === state.focusedTaskDir)
      : null;
    if (!focused) {
      focused = candidates[0];
    }

    state.resolvedFocusedDir = focused.dirName;
    renderFrozenSummary(focused);
    el.classList.remove('hidden');

    const formatProgTag = (c) => {
      if (c.subtaskProgress && c.subtaskProgress.total > 0) return `${c.subtaskProgress.done}/${c.subtaskProgress.total} 子项`;
      if (c.executionPlan) return `${c.executionPlan.done}/${c.executionPlan.total}`;
      return '';
    };

    const listForSelect = candidates.some((c) => c.dirName === focused.dirName)
      ? candidates
      : [focused, ...candidates];

    const sessionGroup = listForSelect.filter((c) => c.activeSessions && c.activeSessions.length > 0);
    const otherGroup = listForSelect.filter((c) => !c.activeSessions || c.activeSessions.length === 0);

    const renderPickerOption = (c) => {
      const selected = c.dirName === focused.dirName;
      const roleTag = c.orderedChildren && c.orderedChildren.length > 0 ? '父任务' : c.parent ? '子任务' : c.priority;
      const prog = formatProgTag(c);
      return `
        <button type="button" class="picker-option ${selected ? 'is-selected' : ''}" data-pick-focus="${esc(c.dirName)}" role="option" aria-selected="${selected ? 'true' : 'false'}">
          <span class="group-dot ${c.activeSessions?.length ? 'dot-active' : 'dot-fresh'}"></span>
          <span class="picker-opt-main">
            <span class="picker-opt-title">${esc(c.title)}</span>
            <span class="picker-opt-sub"><span>${esc(roleTag)}</span><span>${esc(c.dirName)}</span><span>${esc(formatRelativeTime(c.lastActivityMs))}</span></span>
          </span>
          ${prog ? `<span class="picker-opt-prog">${esc(prog)}</span>` : ''}
        </button>
      `;
    };

    let menuBody = '';
    if (sessionGroup.length > 0 && otherGroup.length > 0) {
      menuBody = `
        <div class="picker-group-label">当前会话活跃 (${sessionGroup.length})</div>
        ${sessionGroup.map(renderPickerOption).join('')}
        <div class="picker-group-label">其他进行中 (${otherGroup.length})</div>
        ${otherGroup.map(renderPickerOption).join('')}
      `;
    } else {
      menuBody = listForSelect.map(renderPickerOption).join('');
    }

    const curIdx = listForSelect.findIndex((c) => c.dirName === focused.dirName);
    const prevDir = curIdx > 0 ? listForSelect[curIdx - 1].dirName : '';
    const nextDir = curIdx >= 0 && curIdx < listForSelect.length - 1 ? listForSelect[curIdx + 1].dirName : '';
    const curProg = formatProgTag(focused);

    const docButtons = (focused.files || []).slice(0, 4).map((f) =>
      `<button type="button" class="doc-btn" data-open-uri="${esc(f.uri)}" data-open-name="${esc(f.relPath)}">${ICONS.doc}<span>${esc(f.relPath)}</span></button>`
    ).join('');

    let parentBarHtml = '';
    if (focused.parent) {
      const parentTask = proj.tasks.find((t) => t.dirName === focused.parent);
      const orderInfo = focused.childOrder && focused.parentChildTotal
        ? `第 ${focused.childOrder} / ${focused.parentChildTotal} 项子任务`
        : '子任务';
      parentBarHtml = `
        <div class="focus-parent-bar">
          <span>所属父任务：<strong>${esc(focused.parentTitle || focused.parent)}</strong>（${esc(orderInfo)}）</span>
          ${parentTask ? `<button type="button" class="ghost-btn" data-focus-task="${esc(parentTask.dirName)}">查看父任务顺序</button>` : ''}
        </div>
      `;
    }

    const reloadNotice = !hasNewBackend
      ? `<div class="notice-strip">后台 Sidecar 还在运行旧版本，请到「自定义 → 插件 → Trellis Board」关闭再重新开启一次，即可加载完整有序步骤树与父子任务顺序。</div>`
      : '';

    const frozenVisible = !$('frozen-summary').classList.contains('hidden');
    const planHtml = renderExecutionPlanHtml(focused, { omitSummaryHeader: frozenVisible });
    const childrenHtml = renderOrderedChildrenHtml(focused);
    const emptyPlanHint = hasNewBackend && !planHtml && !childrenHtml
      ? `<div class="muted-text">该任务目前暂无 <code>implement.md</code> 步骤清单或子任务列表。${focused.description ? `说明：${esc(focused.description)}` : ''}</div>`
      : '';

    el.innerHTML = `
      ${reloadNotice}
      <div class="focus-bar">
        <span class="focus-label">正在推进 (${listForSelect.length})</span>
        <div class="picker-wrap">
          <button type="button" class="picker-trigger" data-toggle-focus-menu="1" aria-haspopup="listbox" aria-expanded="${state.focusMenuOpen ? 'true' : 'false'}">
            <span class="group-dot ${focused.activeSessions?.length ? 'dot-active' : 'dot-fresh'}"></span>
            <span class="picker-trigger-text">${esc(focused.title)}</span>
            ${curProg ? `<span class="picker-trigger-meta">${esc(curProg)}</span>` : ''}
            ${ICONS.chevDown}
          </button>
          ${state.focusMenuOpen ? `<div class="picker-menu" role="listbox">${menuBody}</div>` : ''}
        </div>
        ${listForSelect.length > 1 ? `
          <div class="focus-nav-group">
            <button type="button" class="focus-nav-btn" data-focus-task="${esc(prevDir)}" ${prevDir ? '' : 'disabled'} title="上一个进行中任务">${ICONS.chevLeft}</button>
            <button type="button" class="focus-nav-btn" data-focus-task="${esc(nextDir)}" ${nextDir ? '' : 'disabled'} title="下一个进行中任务">${ICONS.chevRight}</button>
          </div>
        ` : ''}
      </div>
      ${parentBarHtml}
      <div class="focus-meta-row">
        <span><code>${esc(focused.dirName)}</code> · 更新于 ${esc(formatRelativeTime(focused.lastActivityMs))}</span>
        <div class="doc-pills">${docButtons}</div>
      </div>
      ${planHtml}
      ${childrenHtml}
      ${emptyPlanHint}
    `;
  }

  // -------------------------------------------------------------------------
  // Rendering: Tab 1 — Tasks + Stale Radar
  // -------------------------------------------------------------------------
  function renderTaskCard(task) {
    const isExpanded = state.expandedTasks.has(task.relDir);
    const freshnessClass =
      task.freshness === 'stale' ? 'is-stale' :
      task.freshness === 'aging' ? 'is-aging' :
      task.freshness === 'active' ? 'is-active' :
      task.freshness === 'completed_unarchived' || task.freshness === 'archived' ? 'is-done' : '';

    const badges = [];
    if (task.activeSessions.length > 0) {
      const platforms = [...new Set(task.activeSessions.map((s) => s.platform))].join('/');
      badges.push(`<span class="pill pill-primary" title="正在由 AI 会话推进">会话活跃 · ${esc(platforms)}</span>`);
    }
    if (task.freshness === 'stale') {
      badges.push(`<span class="pill pill-danger">沉睡 ${task.idleDays} 天</span>`);
    } else if (task.freshness === 'aging') {
      badges.push(`<span class="pill pill-warn">停滞 ${task.idleDays} 天</span>`);
    } else if (task.freshness === 'completed_unarchived') {
      badges.push(`<span class="pill pill-warn">已完成 · 待归档</span>`);
    } else if (!task.archived) {
      badges.push(`<span class="pill pill-ok">${task.idleDays === 0 ? '今日更新' : `${task.idleDays} 天前`}</span>`);
    } else if (task.archiveMonth) {
      badges.push(`<span class="pill pill-mono">${esc(task.archiveMonth)}</span>`);
    }

    if (task.dirtyRelatedFiles && task.dirtyRelatedFiles.length > 0 && !task.archived) {
      badges.push(`<span class="pill pill-ok" title="当前工作区正在修改该任务关联文件">正在编辑 ${task.dirtyRelatedFiles.length} 文件</span>`);
    }
    if (task.gitDrift?.commitsSinceLastActivity >= 5 && !task.archived) {
      badges.push(`<span class="pill ${task.gitDrift.commitsSinceLastActivity >= 20 ? 'pill-danger' : 'pill-warn'}">落后 +${task.gitDrift.commitsSinceLastActivity} commits</span>`);
    }
    badges.push(`<span class="pill">${esc(task.priority)}</span>`);
    badges.push(`<span class="pill">${esc(formatPhaseLabel(task.phase))}</span>`);

    // Task checklist / subtask progress bar
    const taskFlowing = isTaskFlowing(task, state.resolvedFocusedDir);
    let progressHtml = '';
    if (task.progress && task.progress.total > 0) {
      const pct = task.progress.percent ?? 0;
      const stageSummary = task.executionPlan?.currentStageTitle
        ? ` · 当前：阶段 ${task.executionPlan.currentStageIndex} ${task.executionPlan.currentStageTitle}`
        : '';
      const nextStepText = task.executionPlan?.nextStep?.text || task.progress.nextItems?.[0]?.text || '';
      progressHtml += `
        <div class="progress-block">
          <div class="progress-head">
            <span>${esc(task.progress.sourceFile || '清单')}进度 ${task.progress.done} / ${task.progress.total}${esc(stageSummary)}</span>
            <span>${pct}%</span>
          </div>
          ${renderProgressTrackHtml(pct, { flowing: taskFlowing })}
          ${nextStepText ? `<div class="next-items"><div class="next-item" title="${esc(nextStepText)}">${esc(nextStepText)}</div></div>` : ''}
        </div>
      `;
    }
    if (task.subtaskProgress && task.subtaskProgress.total > 0) {
      const spct = task.subtaskProgress.percent ?? 0;
      progressHtml += `
        <div class="progress-block">
          <div class="progress-head">
            <span>有序子任务 ${task.subtaskProgress.done} / ${task.subtaskProgress.total}（${task.subtaskProgress.inProgress} 进行中 · ${task.subtaskProgress.pending} 待开始）</span>
            <span>${spct}%</span>
          </div>
          ${renderProgressTrackHtml(spct, { flowing: taskFlowing })}
        </div>
      `;
    }

    const reasonsHtml = task.staleReasons && task.staleReasons.length > 0
      ? `<div class="stale-reasons">${task.staleReasons.map((r) => `<div class="stale-reason-item">${esc(r)}</div>`).join('')}</div>`
      : '';

    const docButtons = (task.files || []).slice(0, 8).map((f) =>
      `<button type="button" class="doc-btn" data-open-uri="${esc(f.uri)}" data-open-name="${esc(f.relPath)}" title="在 Antigravity 编辑器打开 ${esc(f.repoRelPath)}">${ICONS.doc}<span>${esc(f.relPath)}</span></button>`
    ).join('');

    const metaBits = [
      `<span>${esc(task.dirName)}</span>`,
      task.parentTitle ? `<span>属于：${esc(task.parentTitle)}</span>` : '',
      task.assignee ? `<span>@${esc(task.assignee)}</span>` : '',
      task.branch ? `<span>branch: ${esc(task.branch)}</span>` : '',
      `<span>最后改动 ${esc(formatRelativeTime(task.lastActivityMs))}</span>`,
    ].filter(Boolean).join('');

    let detailsHtml = '';
    if (isExpanded) {
      const blocks = [];
      if (task.executionPlan) {
        blocks.push(`<div>${renderExecutionPlanHtml(task)}</div>`);
      }
      if (task.orderedChildren && task.orderedChildren.length > 0) {
        blocks.push(`<div>${renderOrderedChildrenHtml(task)}</div>`);
      }
      if (task.description) {
        blocks.push(`<div><div class="detail-label">任务说明</div><div>${esc(task.description)}</div></div>`);
      }
      if (task.notes) {
        blocks.push(`<div><div class="detail-label">备注 Notes</div><div>${esc(task.notes)}</div></div>`);
      }
      if (task.progress?.byFile?.length > 0) {
        blocks.push(
          `<div><div class="detail-label">各文档清单进度</div><div class="doc-pills">${task.progress.byFile
            .map((bf) => `<span class="pill pill-mono">${esc(bf.file)}: ${bf.done}/${bf.total}</span>`)
            .join('')}</div></div>`
        );
      }
      if (task.dirtyRelatedFiles?.length > 0) {
        blocks.push(
          `<div><div class="detail-label">此刻正在编辑的关联文件</div><div class="live-files-wrap">${task.dirtyRelatedFiles
            .map((f) => f.uri
              ? `<button type="button" class="dirty-chip" data-open-uri="${esc(f.uri)}" data-open-name="${esc(f.path)}"><span class="dirty-code k-${esc(f.kind)}">${esc(f.code)}</span><span>${esc(f.path)}</span></button>`
              : `<span class="dirty-chip"><span class="dirty-code k-${esc(f.kind)}">${esc(f.code)}</span><span>${esc(f.path)}</span></span>`)
            .join('')}</div></div>`
        );
      }
      if (task.gitDrift?.relatedFilesChanged?.length > 0) {
        blocks.push(
          `<div><div class="detail-label">后续已被改动的相关文件</div><div class="commit-list">${task.gitDrift.relatedFilesChanged
            .map((c) => `<div class="commit-row"><span class="commit-hash">${esc(c.commit)}</span><span class="commit-subj">${esc(c.path)}</span></div>`)
            .join('')}</div></div>`
        );
      }
      if (task.gitDrift?.recentRepoCommits?.length > 0) {
        blocks.push(
          `<div><div class="detail-label">停滞期间仓库的新提交（最近 3 条）</div><div class="commit-list">${task.gitDrift.recentRepoCommits
            .map((c) => `<div class="commit-row"><span class="commit-hash">${esc(c.hash)}</span><span class="commit-subj">${esc(c.subject)}</span></div>`)
            .join('')}</div></div>`
        );
      }
      if (task.files.length > 8) {
        const extra = task.files.slice(8).map((f) =>
          `<button type="button" class="doc-btn" data-open-uri="${esc(f.uri)}" data-open-name="${esc(f.relPath)}">${esc(f.relPath)}</button>`
        ).join('');
        blocks.push(`<div><div class="detail-label">更多目录文件</div><div class="doc-pills">${extra}</div></div>`);
      }
      if (blocks.length === 0) {
        blocks.push(`<div class="muted-text">创建时间：${esc(task.createdAt || '未知')} · 路径：<code>${esc(task.relDir)}</code></div>`);
      }
      detailsHtml = `<div class="task-details">${blocks.join('')}</div>`;
    }

    const showInlineChildren = !task.archived && task.orderedChildren && task.orderedChildren.length > 0 && !isExpanded && (task.status === 'in_progress' || task.status === 'review');
    const inlineChildrenHtml = showInlineChildren ? renderOrderedChildrenHtml(task) : '';

    return `
      <article class="task-card ${freshnessClass}" data-task-rel="${esc(task.relDir)}">
        <div class="task-head">
          <div class="task-top">
            <h3 class="task-title">${esc(task.title)}</h3>
            <div class="task-badges">${badges.join('')}</div>
          </div>
          <div class="task-dir">${metaBits}</div>
        </div>
        ${progressHtml}
        ${inlineChildrenHtml}
        ${reasonsHtml}
        <div class="task-actions">
          <div class="action-group">
            ${!task.archived && (task.executionPlan || (task.orderedChildren && task.orderedChildren.length > 0)) ? `<button type="button" class="mini-btn mini-btn-accent" data-focus-task="${esc(task.dirName)}">置顶看步骤</button>` : ''}
            ${task.primaryDoc ? `<button type="button" class="mini-btn" data-open-uri="${esc(task.primaryDoc.uri)}" data-open-name="${esc(task.primaryDoc.relPath)}">${ICONS.doc}<span>${esc(task.primaryDoc.relPath)}</span></button>` : ''}
            ${isExpanded && !task.archived ? `<button type="button" class="mini-btn" data-copy="${esc(task.commands.reviewPrompt)}" data-copy-label="已复制复核提示词，可直接发给 Agent">复制复核词</button>` : ''}
            ${isExpanded && !task.archived ? `<button type="button" class="mini-btn" data-copy="${esc(task.commands.start)}" data-copy-label="已复制续做命令">start</button>` : ''}
            ${isExpanded && !task.archived ? `<button type="button" class="mini-btn" data-copy="${esc(task.commands.archive)}" data-copy-label="已复制归档命令">archive</button>` : ''}
          </div>
          <button type="button" class="mini-btn" data-toggle-task="${esc(task.relDir)}">${isExpanded ? '收起' : '详情'}</button>
        </div>
        ${isExpanded && docButtons ? `<div class="doc-pills">${docButtons}</div>` : ''}
        ${detailsHtml}
      </article>
    `;
  }

  function renderLiveNowCard() {
    const el = $('live-now-card');
    const proj = state.data?.project;
    const runningWorkers = state.data?.channels?.runningWorkers || [];
    const dirty = proj?.found ? proj.git?.workingTree : null;
    const hasDirty = Boolean(dirty && dirty.total > 0);
    const hasRunning = runningWorkers.length > 0;

    if (!hasRunning && !hasDirty) {
      el.classList.add('hidden');
      return;
    }

    el.classList.remove('hidden');
    const parts = [];

    if (hasRunning) {
      parts.push(`
        <div class="live-now-head">
          <span class="live-now-title"><span class="live-dot" aria-hidden="true"></span>正在执行的 Agent Worker (${runningWorkers.length})</span>
        </div>
        <div class="live-now-list">
          ${runningWorkers.map((w) => `
            <button type="button" class="live-worker-item" data-jump-channel="${esc(w.channelId)}" title="切换到该频道的 Workers 视图">
              <div class="live-worker-top">
                <strong>${esc(w.workerId)}</strong>
                ${w.provider ? `<span class="pill pill-mono">${esc(w.provider)}</span>` : ''}
                <span class="pill">${esc(w.channelTitle)}</span>
                ${w.activeTurnStartedAt ? `<span class="muted-text" style="margin-left:auto">已运行 ${esc(formatDurationSince(w.activeTurnStartedAt))}</span>` : ''}
              </div>
              <div class="worker-activity">${esc(w.currentActivity || '执行中…')}</div>
            </button>
          `).join('')}
        </div>
      `);
    }

    if (hasDirty) {
      const counts = [
        dirty.modified ? `${dirty.modified} 修改` : '',
        dirty.added ? `${dirty.added} 新增` : '',
        dirty.untracked ? `${dirty.untracked} 新文件` : '',
        dirty.deleted ? `${dirty.deleted} 删除` : '',
      ].filter(Boolean).join(' · ');

      const fileChips = state.showAllDirtyFiles
        ? (dirty.files || []).slice(0, 40).map((f) => {
            if (f.uri) {
              return `<button type="button" class="dirty-chip" data-open-uri="${esc(f.uri)}" data-open-name="${esc(f.path)}" title="点击打开 ${esc(f.path)}"><span class="dirty-code k-${esc(f.kind)}">${esc(f.code)}</span><span class="dirty-path">${esc(f.path)}</span></button>`;
            }
            return `<span class="dirty-chip"><span class="dirty-code k-${esc(f.kind)}">${esc(f.code)}</span><span class="dirty-path">${esc(f.path)}</span></span>`;
          }).join('')
        : '';

      parts.push(`
        <div class="live-now-head">
          <span class="live-now-title"><span class="live-dot" aria-hidden="true"></span>工作区正在改动 ${dirty.total} 个文件 <span class="muted-text" style="font-weight:400">(${esc(counts)})</span></span>
          <button type="button" class="mini-btn" data-toggle-dirty-files="1">${state.showAllDirtyFiles ? '收起文件' : '展开查看'}</button>
        </div>
        ${state.showAllDirtyFiles ? `<div class="live-files-wrap">${fileChips}</div>` : ''}
      `);
    }

    el.innerHTML = parts.join('');
  }

  function renderTasksTab() {
    renderActiveFocusCard();
    renderLiveNowCard();
    const proj = state.data?.project;
    const banner = $('stale-banner');
    const danglingEl = $('dangling-banner');
    const toolbar = $('tasks-toolbar');
    const searchWrap = $('tasks-search-wrap');
    const container = $('tasks-content');

    if (!proj || !proj.found) {
      banner.classList.add('hidden');
      danglingEl.classList.add('hidden');
      toolbar.classList.add('hidden');
      searchWrap.classList.add('hidden');
      const curPath = state.data?.workspaces?.activePath;
      container.innerHTML = `
        <div class="empty">
          <p class="empty-title">当前工作区未检测到 <code>.trellis/</code></p>
          <p class="empty-body">${curPath ? `当前路径：<code>${esc(curPath)}</code>。` : ''}你可以在此项目运行 <code>trellis init</code>，或点击右上角文件夹图标切换到已初始化 Trellis 的项目（仍可在 Board Tab 查看全局 Channels）。</p>
          <button type="button" class="btn btn-primary" id="empty-open-ws">指定本地 Trellis 项目路径</button>
        </div>
      `;
      const btn = $('empty-open-ws');
      if (btn) btn.addEventListener('click', () => toggleWorkspaceDrawer(true));
      return;
    }

    toolbar.classList.remove('hidden');
    searchWrap.classList.remove('hidden');

    // Stale Radar Alert Strip
    const s = proj.summary;
    const needsAttention = s.staleCount + s.agingCount + s.completedUnarchivedCount;
    if (needsAttention > 0) {
      banner.classList.remove('hidden');
      banner.classList.toggle('warn-only', s.staleCount === 0);
      const summaryParts = [];
      if (s.staleCount > 0) summaryParts.push(`<strong>${s.staleCount} 个严重过时</strong>（最久沉睡 ${s.oldestIdleDays} 天）`);
      if (s.agingCount > 0) summaryParts.push(`<strong>${s.agingCount} 个开始变凉</strong>`);
      if (s.completedUnarchivedCount > 0) summaryParts.push(`<strong>${s.completedUnarchivedCount} 个已完成未归档</strong>`);

      banner.innerHTML = `
        <div class="stale-banner-top">
          <div>
            <div class="stale-banner-title">过时任务雷达：发现 ${needsAttention} 项待处理提醒</div>
            <div class="stale-banner-sub">${summaryParts.join(' · ')}。建议核对文档决定继续推进或归档清理。</div>
          </div>
        </div>
        <div class="stale-banner-actions">
          <button type="button" class="btn ${state.taskFilter === 'risk' ? 'btn-primary' : ''}" data-quick-filter="risk">只看过时预警 (${s.staleCount + s.agingCount + s.completedUnarchivedCount})</button>
          ${state.taskFilter !== 'active' ? `<button type="button" class="btn" data-quick-filter="active">显示全部未完成 (${s.totalActive})</button>` : ''}
        </div>
      `;
    } else {
      banner.classList.add('hidden');
    }

    // Dangling session pointers
    if (proj.danglingSessions && proj.danglingSessions.length > 0) {
      danglingEl.classList.remove('hidden');
      danglingEl.innerHTML = `检测到 ${proj.danglingSessions.length} 个失效的会话任务指针（指向已删除或已归档目录）：${proj.danglingSessions
        .map((x) => `<code>${esc(x.platform)} → ${esc(x.currentTask)}</code>`)
        .join('、')}`;
    } else {
      danglingEl.classList.add('hidden');
    }

    const q = state.taskSearch.trim().toLowerCase();
    const matchQuery = (t) => {
      if (!q) return true;
      return (
        t.title.toLowerCase().includes(q) ||
        t.dirName.toLowerCase().includes(q) ||
        t.description.toLowerCase().includes(q) ||
        t.notes.toLowerCase().includes(q) ||
        (t.branch && t.branch.toLowerCase().includes(q))
      );
    };

    if (state.taskFilter === 'archived') {
      const list = (proj.archivedTasks || []).filter(matchQuery);
      if (list.length === 0) {
        container.innerHTML = `<div class="empty"><p class="empty-title">暂无已归档任务</p><p class="empty-body">使用 <code>python .trellis/scripts/task.py archive &lt;task-dir&gt;</code> 归档已完结或过时任务。</p></div>`;
        return;
      }
      container.innerHTML = `<div class="group-block"><div class="group-header"><span class="group-dot dot-done"></span>已归档 (${list.length})</div>${list.map(renderTaskCard).join('')}</div>`;
      return;
    }

    const activeDirSet = new Set((proj.tasks || []).map((t) => t.dirName));
    const focusedDir = state.resolvedFocusedDir || '';
    let excludedFocused = false;
    let list = (proj.tasks || []).filter(matchQuery);
    if (state.taskFilter === 'risk') {
      list = list.filter((t) => t.freshness === 'stale' || t.freshness === 'aging' || t.freshness === 'completed_unarchived');
    } else if (!q) {
      // In default view, collapse child tasks inside their active parent's ordered children list
      // and omit the task already pinned in #active-focus-card to avoid duplicating it on screen.
      list = list.filter((t) => {
        if (focusedDir && t.dirName === focusedDir) {
          excludedFocused = true;
          return false;
        }
        return !t.parent || !activeDirSet.has(t.parent);
      });
    }

    if (list.length === 0) {
      if (excludedFocused) {
        container.innerHTML = `<div class="muted-text" style="padding:2px 2px">当前活跃任务已在上方置顶展示。</div>`;
        return;
      }
      container.innerHTML = `
        <div class="empty">
          <p class="empty-title">${q ? '没有匹配搜索条件的任务' : state.taskFilter === 'risk' ? '太棒了，当前没有过时或遗忘任务' : '当前项目暂无活跃任务'}</p>
          <p class="empty-body">${q ? '尝试清空搜索词或切换筛选。' : '你的 .trellis/tasks/ 很干净。'}</p>
        </div>
      `;
      return;
    }

    const isInProgressStatus = (t) => t.status === 'in_progress' || t.status === 'review';
    const ongoingItems = list.filter((t) =>
      t.freshness === 'active' || t.freshness === 'fresh' || (isInProgressStatus(t) && t.freshness !== 'completed_unarchived' && t.idleDays < proj.thresholds.staleDays)
    );
    const ongoingSet = new Set(ongoingItems.map((t) => t.dirName));
    const staleItems = list.filter((t) => !ongoingSet.has(t.dirName) && (t.freshness === 'stale' || t.freshness === 'aging'));
    const completedUnarchived = list.filter((t) => t.freshness === 'completed_unarchived');

    let html = '';

    // 1. Always render In-Progress Parent + Child tasks right on top
    if (ongoingItems.length > 0 && state.taskFilter !== 'risk') {
      const ongoingTitle = excludedFocused
        ? `其他进行中 · 父任务与活跃任务 (${ongoingItems.length})`
        : `正在进行中 · 父任务与活跃任务 (${ongoingItems.length})`;
      html += `
        <div class="group-block">
          <div class="group-header"><span class="group-dot dot-active"></span>${ongoingTitle}</div>
          ${ongoingItems.map(renderTaskCard).join('')}
        </div>
      `;
    }

    // 2. Render Stale / Forgotten tasks below ongoing work (collapsed when ongoing tasks exist in default view, always expanded in "只看过时预警" or search)
    const hasOngoing = ongoingItems.length > 0 || excludedFocused;
    if (staleItems.length > 0) {
      const staleExpanded = state.taskFilter === 'risk' || Boolean(q) || !hasOngoing || state.showStaleShelf;
      if (state.taskFilter === 'risk' || Boolean(q) || !hasOngoing) {
        html += `
          <div class="group-block">
            <div class="group-header"><span class="group-dot dot-stale"></span>过时 / 待跟进提醒 (${staleItems.length})</div>
            ${staleItems.map(renderTaskCard).join('')}
          </div>
        `;
      } else {
        html += `
          <div class="group-block">
            <button type="button" class="shelf-toggle" data-toggle-stale-shelf="1" aria-expanded="${staleExpanded ? 'true' : 'false'}">
              <span class="shelf-left"><span class="group-dot dot-stale"></span><span>疑似过时 / 久未更新 (${staleItems.length})</span></span>
              <span class="shelf-left">${staleExpanded ? `<span>收起</span>${ICONS.chevDown}` : `<span>展开检查</span>${ICONS.chevRight}`}</span>
            </button>
            ${staleExpanded ? staleItems.map(renderTaskCard).join('') : ''}
          </div>
        `;
      }
    }

    // 3. Collapsible Completed-Unarchived shelf at bottom
    if (completedUnarchived.length > 0) {
      const shelfOpen = state.showCompletedShelf || Boolean(q);
      html += `
        <div class="group-block">
          <button type="button" class="shelf-toggle" data-toggle-completed-shelf="1" aria-expanded="${shelfOpen ? 'true' : 'false'}">
            <span class="shelf-left"><span class="group-dot dot-done"></span><span>已完成待归档 (${completedUnarchived.length})</span></span>
            <span class="shelf-left">${shelfOpen ? `<span>收起</span>${ICONS.chevDown}` : `<span>展开</span>${ICONS.chevRight}`}</span>
          </button>
          ${shelfOpen ? completedUnarchived.map(renderTaskCard).join('') : ''}
        </div>
      `;
    }

    container.innerHTML = html;
  }

  // -------------------------------------------------------------------------
  // Rendering: Channel Selector (shared by Board / Workers / Graph)
  // -------------------------------------------------------------------------
  function renderChannelBar(targetId) {
    const el = $(targetId);
    const ch = state.data?.channels;
    if (!el || !ch || ch.list.length === 0) {
      if (el) el.classList.add('hidden');
      return;
    }
    el.classList.remove('hidden');
    const selectedId = ch.selectedId || state.selectedChannelId;
    const cur = ch.list.find((c) => c.id === selectedId) || ch.list[0];

    const options = ch.list.map((c) => {
      const scopeTag = c.scope === 'project' ? '[本项目]' : c.scope === 'global' ? '[全局]' : `[${c.bucket.slice(-18)}]`;
      const activeTag = c.activeWorkers > 0 ? ` · ${c.activeWorkers} active` : '';
      return `<option value="${esc(c.id)}" ${c.id === cur.id ? 'selected' : ''}>${esc(scopeTag)} ${esc(c.title)} (${c.type}${activeTag})</option>`;
    }).join('');

    const badges = [
      `<span class="pill">${esc(cur.type)}</span>`,
      cur.task ? `<span class="pill pill-mono">task: ${esc(cur.task)}</span>` : '',
      cur.matchesWorkspace ? `<span class="pill pill-primary">当前项目</span>` : '',
    ].filter(Boolean).join('');

    el.innerHTML = `
      <select class="channel-select" data-channel-select aria-label="选择 Trellis 频道">${options}</select>
      ${badges}
    `;
  }

  function emptyChannelsHtml() {
    const cmd = 'trellis channel create dev-room --description "多 Agent 协作频道"';
    return `
      <div class="empty">
        <p class="empty-title">暂无 Trellis Multi-Agent 频道</p>
        <p class="empty-body">当你在终端或由 Agent 运行 <code>trellis channel</code> 启动多 Agent 协作时，频道消息、Worker 状态和交互拓扑会自动出现在这里。</p>
        <div class="empty-code">${esc(cmd)}</div>
        <button type="button" class="btn" data-copy="${esc(cmd)}" data-copy-label="已复制创建频道命令">复制创建命令</button>
      </div>
    `;
  }

  // -------------------------------------------------------------------------
  // Rendering: Tab 2 — Channels Board
  // -------------------------------------------------------------------------
  function renderBoardTab() {
    renderChannelBar('channel-bar');
    const detail = state.data?.channels?.detail;
    const toolbar = $('board-toolbar');
    const actorBar = $('board-actor-filter');
    const feed = $('board-feed');

    if (!detail) {
      toolbar.classList.add('hidden');
      actorBar.classList.add('hidden');
      feed.innerHTML = emptyChannelsHtml();
      return;
    }

    toolbar.classList.remove('hidden');

    if (state.boardActor) {
      actorBar.classList.remove('hidden');
      actorBar.innerHTML = `
        <span>正在按成员筛选：<strong>${esc(state.boardActor)}</strong></span>
        <button type="button" class="mini-btn" id="clear-actor-filter">清除筛选</button>
      `;
      $('clear-actor-filter').addEventListener('click', () => {
        state.boardActor = null;
        renderBoardTab();
      });
    } else {
      actorBar.classList.add('hidden');
    }

    const q = state.boardSearch.trim().toLowerCase();
    const alertKinds = new Set(['error', 'killed', 'interrupted', 'interrupt_requested', 'undeliverable', 'supervisor_warning']);

    const filtered = detail.events.filter((ev) => {
      if (state.kindFilter === 'messages' && ev.kind !== 'message' && ev.kind !== 'thread') return false;
      if (state.kindFilter === 'alerts' && !alertKinds.has(ev.kind)) return false;
      if (state.boardActor) {
        const involved = ev.by === state.boardActor || ev.worker === state.boardActor || (ev.to || []).includes(state.boardActor);
        if (!involved) return false;
      }
      if (q) {
        const hay = `#${ev.seq} ${ev.by} ${(ev.to || []).join(' ')} ${ev.text} ${ev.kind} ${ev.thread || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    if (filtered.length === 0) {
      feed.innerHTML = `<div class="empty"><p class="empty-title">没有符合条件的频道事件</p><p class="empty-body">试试切换到「全部事件」或清空搜索词。</p></div>`;
      return;
    }

    const rows = [];
    if (detail.truncatedCount > 0) {
      rows.push(`<div class="muted-text" style="padding:4px 10px">已显示最新 ${detail.events.length} 条（前面省略 ${detail.truncatedCount} 条早期事件）</div>`);
    }

    for (const ev of filtered) {
      if (ev.kind === 'message' || ev.kind === 'thread') {
        const toHtml = ev.to && ev.to.length > 0
          ? `<span class="msg-to">→ ${ev.to.map((t) => `@${esc(t)}`).join(' ')}</span>`
          : '';
        const threadBadge = ev.kind === 'thread' && ev.thread
          ? `<span class="pill pill-mono">${esc(ev.action || 'thread')}: ${esc(ev.thread)}</span>`
          : '';
        const isLong = ev.text.length > 420 || ev.text.split('\n').length > 8;
        const expanded = state.expandedMsgs.has(ev.seq);
        rows.push(`
          <div class="msg-group" data-seq="${ev.seq}">
            <div class="msg-head">
              <span class="msg-sender">${esc(ev.by)}</span>
              ${toHtml}
              ${threadBadge}
              <span class="msg-time" title="#${ev.seq} · ${esc(ev.ts || '')}">#${ev.seq} · ${esc(formatClock(ev.ts))}</span>
            </div>
            <div class="msg-body ${isLong && !expanded ? 'clamped' : ''}">${highlightMentions(ev.text || '(空内容)')}</div>
            ${isLong ? `<button type="button" class="msg-more" data-toggle-msg="${ev.seq}">${expanded ? '收起' : '展开全部'}</button>` : ''}
          </div>
        `);
      } else {
        const isAlert = alertKinds.has(ev.kind);
        const target = ev.worker ? ` ${ev.worker}` : '';
        const extra = [ev.provider, ev.agent, ev.outcome, ev.reason, ev.text].filter(Boolean).join(' · ');
        rows.push(`
          <div class="sys-event ${isAlert ? 'is-alert' : ''}" data-seq="${ev.seq}">
            <span class="sys-kind">${esc(ev.kind)}</span>
            <span><strong>${esc(ev.by)}</strong>${esc(target)}${extra ? ` — ${esc(extra)}` : ''}</span>
            <span class="msg-time">#${ev.seq} · ${esc(formatClock(ev.ts))}</span>
          </div>
        `);
      }
    }

    feed.innerHTML = `<div class="feed">${rows.join('')}</div>`;
    if (state.followBoard) {
      const last = feed.querySelector('[data-seq]:last-child');
      if (last && document.visibilityState === 'visible') {
        last.scrollIntoView({ block: 'nearest' });
      }
    }
  }

  // -------------------------------------------------------------------------
  // Rendering: Tab 3 — Workers
  // -------------------------------------------------------------------------
  function renderWorkersTab() {
    renderChannelBar('workers-channel-bar');
    const detail = state.data?.channels?.detail;
    const toolbar = $('workers-toolbar');
    const listEl = $('workers-list');

    if (!detail) {
      toolbar.classList.add('hidden');
      listEl.innerHTML = emptyChannelsHtml();
      return;
    }

    toolbar.classList.remove('hidden');
    const allWorkers = detail.workers || [];
    const activeCount = allWorkers.filter((w) => !w.terminal).length;
    const midTurnCount = allWorkers.filter((w) => !w.terminal && w.activity === 'mid-turn').length;
    $('workers-summary').textContent = `共 ${allWorkers.length} 个 Worker · ${midTurnCount} 运行中 · ${activeCount - midTurnCount} 空闲`;

    const shown = state.hideTerminalWorkers ? allWorkers.filter((w) => !w.terminal) : allWorkers;
    if (shown.length === 0) {
      listEl.innerHTML = `<div class="empty"><p class="empty-title">当前频道暂无显示的 Worker</p><p class="empty-body">使用 <code>trellis channel spawn ${esc(detail.name)} --as worker-1</code> 注册 Worker。</p></div>`;
      return;
    }

    listEl.innerHTML = `<div class="worker-list">${shown.map((w) => {
      const dotClass =
        w.lifecycle === 'error' || w.lifecycle === 'crashed' ? 'error' :
        w.terminal ? 'terminal' :
        w.activity === 'mid-turn' ? 'mid-turn' : 'idle';
      const statusText = w.terminal
        ? w.lifecycle
        : w.activity === 'mid-turn' ? 'working (mid-turn)' : 'idle (waiting)';

      const isWorking = !w.terminal && w.activity === 'mid-turn';
      const elapsed = isWorking && w.activeTurnStartedAt ? formatDurationSince(w.activeTurnStartedAt) : '';
      const stepsHtml = (w.recentSteps && w.recentSteps.length > 0)
        ? `<div class="worker-steps">${w.recentSteps.map((st) => `
            <div class="worker-step-row ${st.failed ? 'is-failed' : ''}">
              <span>#${st.seq}</span>
              <span class="worker-step-text" title="${esc(st.label)}">${esc(st.label)}</span>
              <span class="msg-time">${esc(formatClock(st.ts))}</span>
            </div>
          `).join('')}</div>`
        : '';

      return `
        <div class="worker-row">
          <div class="worker-top">
            <span class="worker-dot ${dotClass}"></span>
            <span class="worker-name ${w.terminal ? 'struck' : ''}">${esc(w.workerId)}</span>
            <span class="pill ${isWorking ? 'pill-ok' : ''}">${esc(statusText)}${elapsed ? ` · ${esc(elapsed)}` : ''}</span>
            ${w.provider ? `<span class="pill pill-mono">${esc(w.provider)}</span>` : ''}
            ${w.agent ? `<span class="pill pill-mono">${esc(w.agent)}</span>` : ''}
            ${w.pendingMessageCount > 0 ? `<span class="pill pill-warn">${w.pendingMessageCount} 待读</span>` : ''}
            <button type="button" class="mini-btn" style="margin-left:auto" data-filter-actor="${esc(w.workerId)}">看消息</button>
          </div>
          ${w.activeInputPreview && isWorking ? `<div class="worker-input" title="${esc(w.activeInputPreview)}">正在处理：${esc(w.activeInputPreview)}</div>` : ''}
          ${isWorking && w.currentActivity ? `<div class="worker-activity" title="${esc(w.currentActivity)}">${esc(w.currentActivity)}</div>` : ''}
          ${!isWorking && w.lastStepSummary ? `<div class="muted-text" title="${esc(w.lastStepSummary)}">最近一步：${esc(w.lastStepSummary)}</div>` : ''}
          <div class="worker-meta">
            <span>Turns: ${w.turnCount}</span>
            <span>发言: ${w.messageCount}</span>
            <span>收件策略: ${esc(w.inboxPolicy)}</span>
            <span>最近活动: ${esc(formatRelativeTime(w.updatedAt))}</span>
            ${w.reason ? `<span>原因: ${esc(w.reason)}</span>` : ''}
          </div>
          ${stepsHtml}
          ${w.error ? `<div class="worker-error">${esc(w.error)}</div>` : ''}
        </div>
      `;
    }).join('')}</div>`;
  }

  // -------------------------------------------------------------------------
  // Rendering: Tab 4 — Graph & Forum Threads
  // -------------------------------------------------------------------------
  function renderGraphSvg(graph) {
    let nodes = graph.nodes || [];
    if (state.hideTerminalGraph) {
      nodes = nodes.filter((n) => !n.terminal);
    }
    const visibleIds = new Set(nodes.map((n) => n.id));
    const edges = (graph.edges || []).filter((e) => visibleIds.has(e.from) && visibleIds.has(e.to));

    if (nodes.length === 0) {
      return `<div class="empty"><p class="empty-title">暂无协作拓扑节点</p><p class="empty-body">当频道产生 Worker 或定向消息（<code>--to</code>）后会自动绘制交互关系图。</p></div>`;
    }

    const W = 560;
    const H = Math.max(270, Math.min(400, 180 + nodes.length * 24));
    const cx = W / 2;
    const cy = H / 2;
    const rx = Math.min(200, W * 0.36);
    const ry = Math.min(130, H * 0.34);

    const pos = new Map();
    nodes.forEach((n, i) => {
      if (nodes.length === 1) {
        pos.set(n.id, { x: cx, y: cy });
      } else {
        const angle = -Math.PI / 2 + (2 * Math.PI * i) / nodes.length;
        pos.set(n.id, { x: cx + rx * Math.cos(angle), y: cy + ry * Math.sin(angle) });
      }
    });

    const maxWeight = Math.max(1, ...edges.map((e) => e.count));
    const edgePaths = edges.map((e) => {
      const a = pos.get(e.from);
      const b = pos.get(e.to);
      if (!a || !b) return '';
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const dist = Math.hypot(dx, dy) || 1;
      const pad = 28;
      const sx = a.x + (dx / dist) * pad;
      const sy = a.y + (dy / dist) * pad;
      const ex = b.x - (dx / dist) * pad;
      const ey = b.y - (dy / dist) * pad;
      // Gentle curve offset so bidirectional edges don't overlap
      const mx = (sx + ex) / 2 - (dy / dist) * 16;
      const my = (sy + ey) / 2 + (dx / dist) * 16;
      const strokeW = (1.2 + (e.count / maxWeight) * 2.4).toFixed(1);
      return `
        <path d="M ${sx.toFixed(1)} ${sy.toFixed(1)} Q ${mx.toFixed(1)} ${my.toFixed(1)} ${ex.toFixed(1)} ${ey.toFixed(1)}"
              fill="none" stroke="var(--tb-fg-muted)" stroke-opacity="0.55" stroke-width="${strokeW}" marker-end="url(#tb-arrow)"/>
        <text x="${mx.toFixed(1)}" y="${(my - 3).toFixed(1)}" text-anchor="middle" font-size="10" fill="var(--tb-fg-muted)">${e.count}</text>
      `;
    }).join('');

    const nodeEls = nodes.map((n) => {
      const p = pos.get(n.id);
      const label = n.id.length > 16 ? `${n.id.slice(0, 15)}…` : n.id;
      const w = Math.max(76, label.length * 7.4 + 28);
      const dotColor =
        n.lifecycle === 'error' || n.lifecycle === 'crashed' ? 'var(--tb-danger)' :
        n.terminal ? 'var(--tb-fg-faint)' :
        n.activity === 'mid-turn' ? 'var(--tb-ok)' : 'var(--tb-primary)';
      return `
        <g class="graph-node" data-filter-actor="${esc(n.id)}" style="cursor:pointer">
          <rect x="${(p.x - w / 2).toFixed(1)}" y="${(p.y - 15).toFixed(1)}" width="${w.toFixed(1)}" height="30" rx="15"
                fill="var(--tb-bg)" stroke="var(--tb-card-border)" stroke-width="1.2"/>
          <circle cx="${(p.x - w / 2 + 13).toFixed(1)}" cy="${p.y.toFixed(1)}" r="4" fill="${dotColor}"/>
          <text x="${(p.x + 6).toFixed(1)}" y="${(p.y + 4).toFixed(1)}" text-anchor="middle" font-size="11.5" font-weight="500" fill="var(--tb-fg)">${esc(label)}</text>
        </g>
      `;
    }).join('');

    return `
      <div class="graph-box">
        <svg class="graph-svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="Agent 交互关系图">
          <defs>
            <marker id="tb-arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
              <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="var(--tb-fg-muted)" fill-opacity="0.75"/>
            </marker>
          </defs>
          ${edgePaths}
          ${nodeEls}
        </svg>
        <div class="graph-hint">点击任意节点可跳转到 Board 并过滤该成员的消息（边上数字为定向消息次数）。</div>
      </div>
    `;
  }

  function renderForumThreads(threads) {
    if (!threads || threads.length === 0) {
      return `<div class="empty"><p class="empty-title">该 Forum 频道暂无主题帖</p><p class="empty-body">使用 <code>trellis channel post &lt;channel&gt; opened --thread ...</code> 发布结构化主题。</p></div>`;
    }
    return `<div class="thread-list">${threads.map((t) => {
      const open = state.expandedThreads.has(t.id);
      return `
        <div class="thread-card">
          <div class="task-top">
            <div class="task-title-wrap">
              <h3 class="task-title">${esc(t.title)}</h3>
              <div class="task-dir">
                <span>${esc(t.id)}</span>
                <span>by ${esc(t.openedBy)}</span>
                <span>${t.commentCount} 条评论</span>
                <span>更新于 ${esc(formatRelativeTime(t.updatedAt))}</span>
              </div>
            </div>
            <div class="task-badges">
              <span class="pill ${t.status === 'open' ? 'pill-primary' : 'pill-ok'}">${esc(t.status)}</span>
              ${t.labels.map((l) => `<span class="pill">${esc(l)}</span>`).join('')}
            </div>
          </div>
          ${t.summary ? `<div class="muted-text">${esc(t.summary)}</div>` : ''}
          <div>
            <button type="button" class="mini-btn" data-toggle-thread="${esc(t.id)}">${open ? '收起时间线' : `展开时间线 (${t.timeline.length})`}</button>
          </div>
          ${open ? `<div class="thread-timeline">${t.timeline.map((item) => `
            <div class="thread-entry">
              <strong>${esc(item.by)}</strong> <span class="pill pill-mono">${esc(item.action)}</span>
              <span class="muted-text">#${item.seq} · ${esc(formatClock(item.ts))}</span>
              ${item.text ? `<div>${esc(item.text)}</div>` : ''}
            </div>
          `).join('')}</div>` : ''}
        </div>
      `;
    }).join('')}</div>`;
  }

  function renderGraphTab() {
    renderChannelBar('graph-channel-bar');
    const detail = state.data?.channels?.detail;
    const modeBar = $('graph-mode-bar');
    const canvas = $('graph-canvas');

    if (!detail) {
      modeBar.classList.add('hidden');
      canvas.innerHTML = emptyChannelsHtml();
      return;
    }

    const isForum = detail.meta?.type === 'forum';
    modeBar.classList.remove('hidden');
    if (!isForum && state.graphMode === 'threads') {
      state.graphMode = 'graph';
    }
    modeBar.querySelectorAll('[data-graph-mode]').forEach((btn) => {
      const mode = btn.getAttribute('data-graph-mode');
      btn.classList.toggle('hidden', mode === 'threads' && !isForum);
      btn.classList.toggle('active', mode === state.graphMode);
    });
    $('graph-hide-wrap').classList.toggle('hidden', state.graphMode !== 'graph');

    if (state.graphMode === 'threads' && isForum) {
      canvas.innerHTML = renderForumThreads(detail.threads);
    } else {
      canvas.innerHTML = renderGraphSvg(detail.graph);
    }
  }

  // -------------------------------------------------------------------------
  // Rendering: Tab 5 — Docs (Workflow / Specs / Journals)
  // -------------------------------------------------------------------------
  function renderDocsTab() {
    const proj = state.data?.project;
    const container = $('docs-content');
    if (!proj || !proj.found) {
      container.innerHTML = `<div class="empty"><p class="empty-title">当前工作区未检测到 <code>.trellis/</code></p><p class="empty-body">切换到已初始化 Trellis 的项目即可浏览规范与开发日志。</p></div>`;
      return;
    }

    const sections = [];

    if (proj.workflowUri) {
      sections.push(`
        <div class="docs-section">
          <div class="group-header"><span class="group-dot dot-active"></span>工作流入口</div>
          <button type="button" class="doc-row" data-open-uri="${esc(proj.workflowUri)}" data-open-name="workflow.md">
            <span class="doc-row-path">.trellis/workflow.md</span>
            <span class="doc-row-meta">打开文档</span>
          </button>
        </div>
      `);
    }

    if (proj.journals.length > 0) {
      sections.push(`
        <div class="docs-section">
          <div class="group-header"><span class="group-dot dot-fresh"></span>开发日志 Journals (${proj.journals.length})</div>
          ${proj.journals.map((f) => `
            <button type="button" class="doc-row" data-open-uri="${esc(f.uri)}" data-open-name="${esc(f.relPath)}">
              <span class="doc-row-path">${esc(f.relPath)}</span>
              <span class="doc-row-meta">${esc(formatRelativeTime(f.mtimeMs))}</span>
            </button>
          `).join('')}
        </div>
      `);
    }

    if (proj.specs.length > 0) {
      sections.push(`
        <div class="docs-section">
          <div class="group-header"><span class="group-dot dot-done"></span>项目规范 Specs (${proj.specs.length})</div>
          ${proj.specs.map((f) => `
            <button type="button" class="doc-row" data-open-uri="${esc(f.uri)}" data-open-name="${esc(f.relPath)}">
              <span class="doc-row-path">${esc(f.relPath)}</span>
              <span class="doc-row-meta">${esc(f.category)} · ${esc(formatRelativeTime(f.mtimeMs))}</span>
            </button>
          `).join('')}
        </div>
      `);
    }

    if (sections.length === 0) {
      container.innerHTML = `<div class="empty"><p class="empty-title">暂无规范或日志文件</p><p class="empty-body">可在 <code>.trellis/spec/</code> 下补充项目规范文档。</p></div>`;
      return;
    }

    container.innerHTML = sections.join('');
  }

  function renderAll() {
    renderHeader();
    if (state.activeTab === 'tasks') renderTasksTab();
    else if (state.activeTab === 'board') renderBoardTab();
    else if (state.activeTab === 'workers') renderWorkersTab();
    else if (state.activeTab === 'graph') renderGraphTab();
    else if (state.activeTab === 'docs') renderDocsTab();
  }

  // -------------------------------------------------------------------------
  // Navigation & Event Binding
  // -------------------------------------------------------------------------
  function switchTab(tabName) {
    state.activeTab = tabName;
    document.querySelectorAll('[role="tab"]').forEach((btn) => {
      const active = btn.getAttribute('data-tab') === tabName;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-selected', active ? 'true' : 'false');
      btn.tabIndex = active ? 0 : -1;
    });
    document.querySelectorAll('[role="tabpanel"]').forEach((panel) => {
      panel.classList.toggle('hidden', panel.id !== `panel-${tabName}`);
    });
    renderAll();
  }

  function toggleWorkspaceDrawer(forceOpen) {
    const drawer = $('ws-drawer');
    const toggle = $('ws-toggle');
    const nextOpen = typeof forceOpen === 'boolean' ? forceOpen : drawer.classList.contains('hidden');
    drawer.classList.toggle('hidden', !nextOpen);
    toggle.classList.toggle('active', nextOpen);
    toggle.setAttribute('aria-expanded', nextOpen ? 'true' : 'false');
    if (nextOpen) {
      $('ws-input').value = state.manualWorkspace || state.data?.workspaces?.activePath || '';
      $('ws-input').focus();
    }
  }

  function bindEvents() {
    // Tab click & keyboard arrow navigation
    const tabButtons = [...document.querySelectorAll('[role="tab"]')];
    tabButtons.forEach((btn, idx) => {
      btn.addEventListener('click', () => switchTab(btn.getAttribute('data-tab')));
      btn.addEventListener('keydown', (e) => {
        if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
          e.preventDefault();
          const next = tabButtons[(idx + (e.key === 'ArrowRight' ? 1 : -1) + tabButtons.length) % tabButtons.length];
          next.focus();
          switchTab(next.getAttribute('data-tab'));
        }
      });
    });

    $('ws-toggle').addEventListener('click', () => toggleWorkspaceDrawer());
    $('refresh-btn').addEventListener('click', () => {
      state.etag = '';
      fetchState({ force: true, refresh: true });
      showToast('已强制刷新');
    });

    $('ws-apply').addEventListener('click', () => {
      state.manualWorkspace = $('ws-input').value.trim();
      state.focusedTaskDir = '';
      state.etag = '';
      toggleWorkspaceDrawer(false);
      fetchState({ force: true });
    });
    $('ws-input').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') $('ws-apply').click();
    });
    $('ws-reset').addEventListener('click', () => {
      state.manualWorkspace = '';
      state.focusedTaskDir = '';
      state.etag = '';
      toggleWorkspaceDrawer(false);
      fetchState({ force: true });
    });

    // Tasks filters & threshold
    document.querySelectorAll('[data-task-filter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.taskFilter = btn.getAttribute('data-task-filter');
        document.querySelectorAll('[data-task-filter]').forEach((b) =>
          b.classList.toggle('active', b.getAttribute('data-task-filter') === state.taskFilter)
        );
        renderTasksTab();
      });
    });

    document.querySelectorAll('[data-stale-days]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.staleDays = Number(btn.getAttribute('data-stale-days')) || 7;
        document.querySelectorAll('[data-stale-days]').forEach((b) =>
          b.classList.toggle('active', Number(b.getAttribute('data-stale-days')) === state.staleDays)
        );
        state.etag = '';
        fetchState({ force: true });
      });
    });

    $('tasks-search').addEventListener('input', (e) => {
      state.taskSearch = e.target.value;
      renderTasksTab();
    });

    // Board controls
    $('board-search').addEventListener('input', (e) => {
      state.boardSearch = e.target.value;
      renderBoardTab();
    });
    document.querySelectorAll('[data-kind-filter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.kindFilter = btn.getAttribute('data-kind-filter');
        document.querySelectorAll('[data-kind-filter]').forEach((b) =>
          b.classList.toggle('active', b.getAttribute('data-kind-filter') === state.kindFilter)
        );
        renderBoardTab();
      });
    });
    $('board-follow').addEventListener('click', (e) => {
      state.followBoard = !state.followBoard;
      e.currentTarget.classList.toggle('active', state.followBoard);
    });

    // Workers & Graph controls
    $('workers-hide-terminal').addEventListener('change', (e) => {
      state.hideTerminalWorkers = e.target.checked;
      renderWorkersTab();
    });
    $('graph-hide-terminal').addEventListener('change', (e) => {
      state.hideTerminalGraph = e.target.checked;
      renderGraphTab();
    });
    document.querySelectorAll('[data-graph-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.graphMode = btn.getAttribute('data-graph-mode');
        renderGraphTab();
      });
    });

    // Delegated click & change handlers
    document.addEventListener('click', (e) => {
      if (e.target.closest('[data-toggle-focus-menu]')) {
        state.focusMenuOpen = !state.focusMenuOpen;
        renderActiveFocusCard();
        return;
      }

      const pickFocus = e.target.closest('[data-pick-focus]');
      if (pickFocus) {
        state.focusedTaskDir = pickFocus.getAttribute('data-pick-focus');
        state.focusMenuOpen = false;
        renderTasksTab();
        return;
      }

      if (state.focusMenuOpen && !e.target.closest('.picker-wrap')) {
        state.focusMenuOpen = false;
        renderActiveFocusCard();
      }

      const openBtn = e.target.closest('[data-open-uri]');
      if (openBtn) {
        openFileInHost(openBtn.getAttribute('data-open-uri'), openBtn.getAttribute('data-open-name'));
        return;
      }

      const copyBtn = e.target.closest('[data-copy]');
      if (copyBtn) {
        copyText(copyBtn.getAttribute('data-copy'), copyBtn.getAttribute('data-copy-label'));
        return;
      }

      if (e.target.closest('[data-scroll-top]')) {
        window.scrollTo({ top: 0, behavior: 'smooth' });
        return;
      }

      const toggleStepRow = e.target.closest('[data-toggle-step]');
      if (toggleStepRow) {
        const key = toggleStepRow.getAttribute('data-toggle-step');
        const scope = getScopeDescriptor(toggleStepRow);
        const hasSubgroup = Boolean(toggleStepRow.closest('.stage-body')?.querySelector('.subgroup-title'));
        preserveAnchorScroll(
          toggleStepRow,
          () => findByAttr(resolveScopeRoot(scope), 'data-toggle-step', key),
          () => {
            if (state.expandedSteps.has(key)) state.expandedSteps.delete(key);
            else state.expandedSteps.add(key);
            renderTasksTab();
          },
          (m) => (hasSubgroup ? m.subTop + 34 : m.subTop + 4)
        );
        return;
      }

      const toggleStageBtn = e.target.closest('[data-toggle-stage]');
      if (toggleStageBtn) {
        const key = toggleStageBtn.getAttribute('data-toggle-stage');
        const defOpen = toggleStageBtn.getAttribute('data-default-open') === '1';
        const curOpen = state.toggledStages.has(key) ? state.toggledStages.get(key) : defOpen;
        const scope = getScopeDescriptor(toggleStageBtn);
        preserveAnchorScroll(
          toggleStageBtn,
          () => findByAttr(resolveScopeRoot(scope), 'data-toggle-stage', key),
          () => {
            state.toggledStages.set(key, !curOpen);
            renderTasksTab();
          },
          (m) => m.stageTop
        );
        return;
      }

      const focusTaskBtn = e.target.closest('[data-focus-task]');
      if (focusTaskBtn) {
        const nextDir = focusTaskBtn.getAttribute('data-focus-task');
        if (!nextDir) return;
        state.focusedTaskDir = nextDir;
        renderTasksTab();
        window.scrollTo({ top: 0, behavior: 'smooth' });
        return;
      }

      const toggleCompletedChildrenBtn = e.target.closest('[data-toggle-completed-children]');
      if (toggleCompletedChildrenBtn) {
        const scope = getScopeDescriptor(toggleCompletedChildrenBtn);
        preserveAnchorScroll(
          toggleCompletedChildrenBtn,
          () => resolveScopeRoot(scope)?.querySelector('[data-toggle-completed-children]'),
          () => {
            state.showCompletedChildren = !state.showCompletedChildren;
            renderTasksTab();
          },
          (m) => m.stageTop + 8
        );
        return;
      }

      const toggleStaleShelfBtn = e.target.closest('[data-toggle-stale-shelf]');
      if (toggleStaleShelfBtn) {
        preserveAnchorScroll(
          toggleStaleShelfBtn,
          () => document.querySelector('[data-toggle-stale-shelf]'),
          () => {
            state.showStaleShelf = !state.showStaleShelf;
            renderTasksTab();
          },
          (m) => m.stageTop + 8
        );
        return;
      }

      const toggleCompletedShelfBtn = e.target.closest('[data-toggle-completed-shelf]');
      if (toggleCompletedShelfBtn) {
        preserveAnchorScroll(
          toggleCompletedShelfBtn,
          () => document.querySelector('[data-toggle-completed-shelf]'),
          () => {
            state.showCompletedShelf = !state.showCompletedShelf;
            renderTasksTab();
          },
          (m) => m.stageTop + 8
        );
        return;
      }

      const toggleDirtyBtn = e.target.closest('[data-toggle-dirty-files]');
      if (toggleDirtyBtn) {
        preserveAnchorScroll(
          toggleDirtyBtn,
          () => document.querySelector('[data-toggle-dirty-files]'),
          () => {
            state.showAllDirtyFiles = !state.showAllDirtyFiles;
            renderLiveNowCard();
          },
          (m) => m.stageTop + 8
        );
        return;
      }

      const toggleTaskBtn = e.target.closest('[data-toggle-task]');
      if (toggleTaskBtn) {
        const key = toggleTaskBtn.getAttribute('data-toggle-task');
        preserveAnchorScroll(
          toggleTaskBtn,
          () => findByAttr($('tasks-content'), 'data-toggle-task', key),
          () => {
            if (state.expandedTasks.has(key)) state.expandedTasks.delete(key);
            else state.expandedTasks.add(key);
            renderTasksTab();
          },
          (m) => m.stageTop + 8
        );
        return;
      }

      const quickFilter = e.target.closest('[data-quick-filter]');
      if (quickFilter) {
        state.taskFilter = quickFilter.getAttribute('data-quick-filter');
        document.querySelectorAll('[data-task-filter]').forEach((b) =>
          b.classList.toggle('active', b.getAttribute('data-task-filter') === state.taskFilter)
        );
        renderTasksTab();
        return;
      }

      const pickWs = e.target.closest('[data-pick-ws]');
      if (pickWs) {
        state.manualWorkspace = pickWs.getAttribute('data-pick-ws');
        state.etag = '';
        toggleWorkspaceDrawer(false);
        fetchState({ force: true });
        return;
      }

      const toggleMsg = e.target.closest('[data-toggle-msg]');
      if (toggleMsg) {
        const seq = Number(toggleMsg.getAttribute('data-toggle-msg'));
        if (state.expandedMsgs.has(seq)) state.expandedMsgs.delete(seq);
        else state.expandedMsgs.add(seq);
        renderBoardTab();
        return;
      }

      const toggleThread = e.target.closest('[data-toggle-thread]');
      if (toggleThread) {
        const id = toggleThread.getAttribute('data-toggle-thread');
        if (state.expandedThreads.has(id)) state.expandedThreads.delete(id);
        else state.expandedThreads.add(id);
        renderGraphTab();
        return;
      }

      const jumpCh = e.target.closest('[data-jump-channel]');
      if (jumpCh) {
        state.selectedChannelId = jumpCh.getAttribute('data-jump-channel');
        state.boardActor = null;
        state.etag = '';
        switchTab('workers');
        fetchState({ force: true });
        return;
      }

      const filterActor = e.target.closest('[data-filter-actor]');
      if (filterActor) {
        state.boardActor = filterActor.getAttribute('data-filter-actor');
        switchTab('board');
      }
    });

    document.addEventListener('change', (e) => {
      const focusSel = e.target.closest('[data-focus-select]');
      if (focusSel) {
        state.focusedTaskDir = focusSel.value;
        renderTasksTab();
        return;
      }

      const sel = e.target.closest('[data-channel-select]');
      if (sel) {
        state.selectedChannelId = sel.value;
        state.boardActor = null;
        state.etag = '';
        fetchState({ force: true });
      }
    });

    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) fetchState();
      else schedulePoll();
    });

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && state.focusMenuOpen) {
        state.focusMenuOpen = false;
        renderActiveFocusCard();
      }
    });

    window.addEventListener('resize', () => syncStickyOffsets());
    const headerEl = document.querySelector('.header');
    const frozenEl = $('frozen-summary');
    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(() => syncStickyOffsets());
      if (headerEl) ro.observe(headerEl);
      if (frozenEl) ro.observe(frozenEl);
    }
  }

  // -------------------------------------------------------------------------
  // Bootstrap
  // -------------------------------------------------------------------------
  async function init() {
    bindEvents();

    const params = new URLSearchParams(window.location.search);
    const urlWs = params.get('workspace');
    if (urlWs) state.manualWorkspace = urlWs;

    if (window.sidecar?.onWorkspaceChange) {
      window.sidecar.onWorkspaceChange((uris) => {
        if (Array.isArray(uris)) {
          state.hostWorkspaces = uris;
          if (!state.manualWorkspace) {
            state.etag = '';
            fetchState({ force: true });
          }
        }
      });
    }

    if (window.sidecar?.getWorkspaceUris) {
      try {
        const uris = await Promise.race([
          window.sidecar.getWorkspaceUris(),
          new Promise((resolve) => setTimeout(() => resolve([]), 600)),
        ]);
        if (Array.isArray(uris) && uris.length > 0) {
          state.hostWorkspaces = uris;
        }
      } catch {
        // continue with fallback
      }
    }

    await fetchState({ force: true });
  }

  init();
})();
