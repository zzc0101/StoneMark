(() => {
  'use strict';

  const ui = document.querySelector('.c-ui');
  const appShell = document.querySelector('.c-app');
  const sidebarEl = document.querySelector('.c-sidebar');
  const sidebarToggleBtn = document.querySelector('[data-sidebar-toggle]');
  const SIDEBAR_STORAGE_KEY = 'stonemark-sidebar-collapsed';

  // 左侧导航栏折叠 / 展开与持久化
  function applySidebarCollapsed(collapsed, persist) {
    if (!appShell) return;
    const isCollapsed = Boolean(collapsed);
    appShell.classList.toggle('c-sidebar-collapsed', isCollapsed);
    if (sidebarToggleBtn) {
      sidebarToggleBtn.setAttribute('aria-expanded', String(!isCollapsed));
      const label = isCollapsed ? '展开侧边栏' : '收起侧边栏';
      sidebarToggleBtn.setAttribute('aria-label', label);
      sidebarToggleBtn.setAttribute('title', label);
    }
    if (persist) {
      try { localStorage.setItem(SIDEBAR_STORAGE_KEY, String(isCollapsed)); } catch { /* ignore */ }
    }
    window.dispatchEvent(new CustomEvent('stonemark:sidebar-toggle', { detail: { collapsed: isCollapsed } }));
  }

  if (appShell && sidebarEl) {
    let savedCollapsed = false;
    try {
      savedCollapsed = localStorage.getItem(SIDEBAR_STORAGE_KEY) === 'true';
    } catch { /* ignore */ }
    applySidebarCollapsed(savedCollapsed, false);
    sidebarToggleBtn?.addEventListener('click', () => {
      const next = !appShell.classList.contains('c-sidebar-collapsed');
      applySidebarCollapsed(next, true);
    });
  }

  // 主题持久化同步
  function applyTheme(mode) {
    if (!ui) return;
    const dark = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
    const actual = mode === 'system' ? (dark ? 'dark' : 'light') : mode;
    ui.dataset.theme = actual;
    ui.dataset.themePreference = mode;
    ui.style.colorScheme = actual;
    try { localStorage.setItem('stonemark-ui-design-theme', mode); } catch { /* ignore */ }
  }

  try {
    const saved = localStorage.getItem('stonemark-ui-design-theme');
    if (saved === 'light' || saved === 'dark' || saved === 'system') applyTheme(saved);
  } catch { /* ignore */ }

  // 主题切换按钮（设置页）
  document.querySelectorAll('[data-theme-mode]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const mode = btn.dataset.themeMode || 'light';
      applyTheme(mode);
      document.querySelectorAll('[data-theme-mode]').forEach((other) => {
        other.setAttribute('aria-pressed', String(other === btn));
      });
      showToast(`已切换主题：${btn.textContent.trim()}`);
    });
  });

  // 通用 Toast 提示
  function showToast(text) {
    if (!ui) return;
    ui.querySelectorAll('.c-toast').forEach((node) => node.remove());
    const toast = document.createElement('div');
    toast.className = 'c-toast';
    toast.setAttribute('role', 'status');
    toast.textContent = text;
    ui.append(toast);
    requestAnimationFrame(() => toast.classList.add('c-show'));
    setTimeout(() => {
      toast.classList.remove('c-show');
      setTimeout(() => toast.remove(), 220);
    }, 2200);
  }

  // 通用页签切换：[data-tab-group] + [data-tab-target] + [data-tab-panel]
  document.querySelectorAll('[data-tab-group]').forEach((group) => {
    const groupId = group.dataset.tabGroup;
    const buttons = group.querySelectorAll('[data-tab-target]');
    const panels = document.querySelectorAll(`[data-tab-panel-group="${groupId}"]`);
    buttons.forEach((btn) => {
      btn.addEventListener('click', () => {
        const target = btn.dataset.tabTarget;
        buttons.forEach((item) => {
          const active = item === btn;
          item.classList.toggle('c-on', active);
          item.setAttribute('aria-selected', String(active));
          item.setAttribute('aria-pressed', String(active));
        });
        panels.forEach((panel) => {
          panel.hidden = panel.dataset.tabPanel !== target;
        });
      });
    });
  });

  // 问题看板：批量选择切换 & 快捷查看抽屉
  const boardRoot = document.querySelector('[data-board-root]');
  if (boardRoot) {
    const batchBtn = boardRoot.querySelector('[data-toggle-batch]');
    const batchBar = boardRoot.querySelector('[data-batch-bar]');
    const cancelBatch = boardRoot.querySelector('[data-cancel-batch]');
    const countNode = boardRoot.querySelector('[data-batch-count]');
    const syncBatch = () => {
      const checked = boardRoot.querySelectorAll('.c-pick:checked').length;
      if (countNode) countNode.textContent = String(checked);
    };
    batchBtn?.addEventListener('click', () => {
      const active = boardRoot.classList.toggle('c-batch');
      if (batchBar) batchBar.hidden = !active;
      batchBtn.textContent = active ? '结束批量选择' : '批量选择';
      syncBatch();
    });
    cancelBatch?.addEventListener('click', () => {
      boardRoot.classList.remove('c-batch');
      if (batchBar) batchBar.hidden = true;
      if (batchBtn) batchBtn.textContent = '批量选择';
      boardRoot.querySelectorAll('.c-pick').forEach((input) => { input.checked = false; });
      syncBatch();
    });
    boardRoot.querySelectorAll('.c-pick').forEach((input) => {
      input.addEventListener('change', syncBatch);
    });
    const drawer = boardRoot.querySelector('[data-quick-drawer]');
    boardRoot.querySelectorAll('[data-open-drawer]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (boardRoot.classList.contains('c-batch')) return;
        if (drawer && typeof drawer.showModal === 'function') drawer.showModal();
      });
    });
    boardRoot.querySelectorAll('[data-close-drawer]').forEach((btn) => {
      btn.addEventListener('click', () => drawer?.close());
    });
  }

  // 验收对比：并排 / 叠加切换与透明度滑块
  const compareGrid = document.querySelector('[data-compare-grid]');
  if (compareGrid) {
    const overlayControl = document.querySelector('[data-overlay-control]');
    const afterPanel = document.querySelector('[data-after-panel]');
    const opacityInput = document.querySelector('[data-overlay-opacity]');
    const overlayImg = document.querySelector('[data-overlay-layer]');
    document.querySelectorAll('[data-compare-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const isOverlay = btn.dataset.compareMode === 'overlay';
        compareGrid.classList.toggle('c-overlay', isOverlay);
        if (afterPanel) afterPanel.hidden = isOverlay;
        if (overlayControl) overlayControl.hidden = !isOverlay;
        if (overlayImg) overlayImg.hidden = !isOverlay;
        document.querySelectorAll('[data-compare-mode]').forEach((item) => {
          item.setAttribute('aria-pressed', String(item === btn));
        });
      });
    });
    opacityInput?.addEventListener('input', () => {
      if (overlayImg) overlayImg.style.opacity = opacityInput.value;
    });
  }

  // 工作台：画布缩放 / 抓手模式 / 浮动画板 / 底部状态栏
  const wbStage = document.querySelector('[data-wb-stage]');
  const wbCanvas = wbStage?.querySelector('[data-wb-canvas]');
  const wbSlot = wbStage?.querySelector('[data-wb-canvas-slot]');
  const wbFrame = wbStage?.querySelector('[data-wb-artboard-frame]');
  const wbPage = wbStage?.querySelector('[data-wb-artboard-page]');
  if (wbStage && wbCanvas && wbSlot && wbFrame && wbPage) {
    const MIN_SCALE = 0.25;
    const MAX_SCALE = 3;
    const ZOOM_PRESETS = [0.25, 0.33, 0.5, 0.67, 0.75, 0.85, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3];
    const OVERFLOW_PAN_MARGIN = 64;

    const zoomOutBtn = document.querySelector('[data-canvas-zoom="out"]');
    const zoomValueBtn = document.querySelector('[data-canvas-zoom="reset"]');
    const zoomInBtn = document.querySelector('[data-canvas-zoom="in"]');
    const handBtn = document.querySelector('[data-canvas-hand]');
    const vpSelect = document.querySelector('[data-wb-viewport-select]');
    const barMeta = wbStage.querySelector('[data-wb-canvas-meta]');
    const barHint = wbStage.querySelector('[data-wb-canvas-hint]');
    const barResetBtn = wbStage.querySelector('[data-canvas-reset-bar]');

    const state = {
      mode: vpSelect?.value || 'responsive',
      customScale: null,
      displayScale: 0.72,
      panX: 0,
      panY: 0,
      handMode: false,
      spaceHeld: false,
    };

    const getLogicalSize = () => (state.mode === 'mobile' ? { width: 390, height: 844 } : { width: 1440, height: 900 });
    const getViewportCaption = () => {
      const { width, height } = getLogicalSize();
      return state.mode === 'mobile' ? `手机 ${width} × ${height}` : `桌面 ${width} × ${height}`;
    };
    const effectiveMinScale = (fit) => Math.max(0.1, Math.min(MIN_SCALE, Number.isFinite(fit) && fit > 0 ? fit : MIN_SCALE));
    const clampScale = (scale, fit) => {
      const lower = effectiveMinScale(fit);
      if (!Number.isFinite(scale) || scale <= 0) return lower;
      return Math.max(lower, Math.min(MAX_SCALE, Math.round(scale * 10000) / 10000));
    };
    const computeFitScale = (stageW, stageH, targetW, targetH) => {
      if (!(stageW > 0 && stageH > 0 && targetW > 0 && targetH > 0)) return 0.72;
      const padX = stageW > 120 ? 32 : 0;
      const padY = stageH > 120 ? 32 : 0;
      return Math.max(0.1, Math.min((stageW - padX) / targetW, (stageH - padY) / targetH, 1));
    };
    const clampPan = (stageW, stageH, boardW, boardH, panX, panY) => {
      const safeStageW = Math.max(1, Math.round(stageW));
      const safeStageH = Math.max(1, Math.round(stageH));
      const safeBoardW = Math.max(1, Math.round(boardW));
      const safeBoardH = Math.max(1, Math.round(boardH));
      const maxPanX = Math.ceil(Math.abs(safeBoardW - safeStageW) / 2) + (safeBoardW > safeStageW ? OVERFLOW_PAN_MARGIN : 0);
      const maxPanY = Math.ceil(Math.abs(safeBoardH - safeStageH) / 2) + (safeBoardH > safeStageH ? OVERFLOW_PAN_MARGIN : 0);
      return {
        panX: Math.round(Math.max(-maxPanX, Math.min(maxPanX, Number.isFinite(panX) ? panX : 0))),
        panY: Math.round(Math.max(-maxPanY, Math.min(maxPanY, Number.isFinite(panY) ? panY : 0))),
      };
    };
    const stageSize = () => {
      const rect = wbSlot.getBoundingClientRect();
      return { width: Math.max(1, Math.round(rect.width)), height: Math.max(1, Math.round(rect.height)) };
    };

    const renderCanvas = () => {
      const { width: stageW, height: stageH } = stageSize();
      const { width: targetW, height: targetH } = getLogicalSize();
      const fit = computeFitScale(stageW, stageH, targetW, targetH);
      const scale = state.customScale !== null ? clampScale(state.customScale, fit) : fit;
      state.displayScale = scale;

      const boardW = Math.max(1, Math.round(targetW * scale));
      const boardH = Math.max(1, Math.round(targetH * scale));
      const clamped = clampPan(stageW, stageH, boardW, boardH, state.panX, state.panY);
      state.panX = clamped.panX;
      state.panY = clamped.panY;

      const left = Math.floor((stageW - boardW) / 2) + state.panX;
      const top = Math.floor((stageH - boardH) / 2) + state.panY;

      wbFrame.style.left = `${left}px`;
      wbFrame.style.top = `${top}px`;
      wbFrame.style.width = `${boardW}px`;
      wbFrame.style.height = `${boardH}px`;

      wbPage.style.width = `${targetW}px`;
      wbPage.style.height = `${targetH}px`;
      wbPage.style.transform = `scale(${scale})`;
      wbPage.classList.toggle('sm-viewport-mobile', state.mode === 'mobile');

      const pct = `${Math.max(10, Math.round(scale * 100))}%`;
      const isCustomZoom = state.customScale !== null;
      const isPanned = state.panX !== 0 || state.panY !== 0;
      const isAdjusted = isCustomZoom || isPanned;

      wbCanvas.classList.toggle('c-hand-mode', state.handMode);
      wbCanvas.classList.toggle('c-space-pan', state.spaceHeld && !state.handMode);

      if (zoomValueBtn) {
        zoomValueBtn.textContent = pct;
        zoomValueBtn.classList.toggle('c-is-custom', isAdjusted);
      }
      if (zoomOutBtn) zoomOutBtn.disabled = scale <= effectiveMinScale(fit) + 0.001 && isCustomZoom;
      if (zoomInBtn) zoomInBtn.disabled = scale >= MAX_SCALE - 0.001;
      if (handBtn) {
        handBtn.classList.toggle('c-on', state.handMode);
        handBtn.setAttribute('aria-pressed', String(state.handMode));
      }
      if (barMeta) {
        const scaleTag = isAdjusted ? `${pct}${isPanned ? ' · 已平移' : ''}` : `${pct} · 适应窗口`;
        barMeta.textContent = `${getViewportCaption()} · ${scaleTag}`;
      }
      if (barHint) {
        barHint.textContent = state.handMode
          ? '抓手模式：滚轮直接缩放 · 左键拖动画布 · 按 Esc 退出'
          : 'Ctrl+滚轮或空白处滚轮缩放 · 空格/中键拖动画布 · 双击空白处复位';
      }
      if (barResetBtn) barResetBtn.hidden = !isAdjusted;
    };

    const stepZoom = (action) => {
      if (action === 'reset') {
        state.customScale = null;
        state.panX = 0;
        state.panY = 0;
        renderCanvas();
        return;
      }
      const { width: stageW, height: stageH } = stageSize();
      const { width: targetW, height: targetH } = getLogicalSize();
      const fit = computeFitScale(stageW, stageH, targetW, targetH);
      const lower = effectiveMinScale(fit);
      const current = state.displayScale;
      const epsilon = 0.005;
      let next = current;
      if (action === 'in') {
        next = MAX_SCALE;
        for (const preset of ZOOM_PRESETS) {
          if (preset > current + epsilon) {
            next = Math.min(MAX_SCALE, preset);
            break;
          }
        }
      } else if (action === 'out') {
        next = lower;
        for (let i = ZOOM_PRESETS.length - 1; i >= 0; i -= 1) {
          if (ZOOM_PRESETS[i] < current - epsilon) {
            next = Math.max(lower, ZOOM_PRESETS[i]);
            break;
          }
        }
      }
      const ratio = current > 0 ? next / current : 1;
      state.panX = Math.round(state.panX * ratio);
      state.panY = Math.round(state.panY * ratio);
      state.customScale = next;
      renderCanvas();
    };

    const zoomByWheel = (deltaY, deltaMode, anchorX, anchorY) => {
      const { width: stageW, height: stageH } = stageSize();
      const { width: targetW, height: targetH } = getLogicalSize();
      const fit = computeFitScale(stageW, stageH, targetW, targetH);
      const lower = effectiveMinScale(fit);
      const oldScale = state.displayScale;
      const normalized = deltaMode === 1 ? deltaY * 33 : deltaMode === 2 ? deltaY * 300 : deltaY;
      if (!Number.isFinite(normalized) || normalized === 0) return;
      const clampedDelta = Math.max(-240, Math.min(240, normalized));
      const factor = Math.exp(-clampedDelta * 0.0012);
      let nextScale = Math.round(oldScale * factor * 100) / 100;
      if (Math.abs(nextScale - oldScale) < 0.01) {
        nextScale = Math.round((oldScale + (clampedDelta < 0 ? 0.01 : -0.01)) * 100) / 100;
      }
      nextScale = Math.max(lower, Math.min(MAX_SCALE, nextScale));
      const ratio = oldScale > 0 ? nextScale / oldScale : 1;
      const ax = Number.isFinite(anchorX) ? anchorX : stageW / 2;
      const ay = Number.isFinite(anchorY) ? anchorY : stageH / 2;
      state.panX = Math.round((ax - stageW / 2) * (1 - ratio) + state.panX * ratio);
      state.panY = Math.round((ay - stageH / 2) * (1 - ratio) + state.panY * ratio);
      state.customScale = nextScale;
      renderCanvas();
    };

    const setHandMode = (active) => {
      state.handMode = Boolean(active);
      renderCanvas();
    };

    zoomOutBtn?.addEventListener('click', () => stepZoom('out'));
    zoomValueBtn?.addEventListener('click', () => stepZoom('reset'));
    zoomInBtn?.addEventListener('click', () => stepZoom('in'));
    barResetBtn?.addEventListener('click', () => stepZoom('reset'));
    handBtn?.addEventListener('click', () => setHandMode(!state.handMode));

    vpSelect?.addEventListener('change', () => {
      state.mode = vpSelect.value || 'responsive';
      state.customScale = null;
      state.panX = 0;
      state.panY = 0;
      renderCanvas();
    });

    wbStage.addEventListener('wheel', (event) => {
      if (event.target instanceof Element && event.target.closest('.c-canvas-bar')) return;
      if (!Number.isFinite(event.deltaY) || event.deltaY === 0) return;
      const ctrlOrMeta = (event.ctrlKey || event.metaKey) && !event.altKey;
      const altOnly = event.altKey && !event.ctrlKey && !event.metaKey;
      const onBackdrop = event.target === wbCanvas || event.target === wbSlot || event.target === wbStage;
      if (!ctrlOrMeta && !altOnly && !onBackdrop && !state.handMode) return;
      event.preventDefault();
      const rect = wbSlot.getBoundingClientRect();
      zoomByWheel(event.deltaY, event.deltaMode || 0, event.clientX - rect.left, event.clientY - rect.top);
    }, { passive: false });

    let panDrag = null;
    const stopPan = () => {
      if (!panDrag) return;
      panDrag = null;
      wbCanvas.classList.remove('c-panning');
    };

    wbCanvas.addEventListener('pointerdown', (event) => {
      const isMiddle = event.button === 1;
      const isLeft = event.button === 0;
      const onBackdrop = event.target === wbCanvas || event.target === wbSlot;
      const canPan = isMiddle || (isLeft && (state.handMode || state.spaceHeld || onBackdrop));
      if (!canPan) return;
      event.preventDefault();
      panDrag = {
        pointerId: event.pointerId ?? null,
        startX: event.clientX,
        startY: event.clientY,
        originPanX: state.panX,
        originPanY: state.panY,
      };
      wbCanvas.classList.add('c-panning');
      if (panDrag.pointerId !== null && typeof wbCanvas.setPointerCapture === 'function') {
        try { wbCanvas.setPointerCapture(panDrag.pointerId); } catch { /* ignore */ }
      }
    });

    wbCanvas.addEventListener('pointermove', (event) => {
      if (!panDrag) return;
      if (panDrag.pointerId !== null && event.pointerId !== undefined && event.pointerId !== panDrag.pointerId) return;
      event.preventDefault();
      state.panX = panDrag.originPanX + Math.round(event.clientX - panDrag.startX);
      state.panY = panDrag.originPanY + Math.round(event.clientY - panDrag.startY);
      renderCanvas();
    });

    wbCanvas.addEventListener('pointerup', stopPan);
    wbCanvas.addEventListener('pointercancel', stopPan);

    wbCanvas.addEventListener('dblclick', (event) => {
      const onBackdrop = event.target === wbCanvas || event.target === wbSlot;
      if (!onBackdrop && !state.handMode) return;
      stepZoom('reset');
    });

    const isEditableTarget = (target) => {
      if (!(target instanceof Element)) return false;
      const tag = target.tagName;
      return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable;
    };

    window.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && state.handMode) {
        event.preventDefault();
        setHandMode(false);
        return;
      }
      if (isEditableTarget(event.target)) return;
      if (event.code === 'Space' && !event.ctrlKey && !event.metaKey && !event.altKey) {
        if (!state.spaceHeld) {
          state.spaceHeld = true;
          renderCanvas();
        }
        event.preventDefault();
        return;
      }
      if (event.ctrlKey || event.metaKey) {
        if (event.key === '=' || event.key === '+') {
          event.preventDefault();
          stepZoom('in');
        } else if (event.key === '-') {
          event.preventDefault();
          stepZoom('out');
        } else if (event.key === '0') {
          event.preventDefault();
          stepZoom('reset');
        }
      }
    });

    window.addEventListener('keyup', (event) => {
      if (event.code === 'Space' && state.spaceHeld) {
        state.spaceHeld = false;
        renderCanvas();
      }
    });

    window.addEventListener('blur', () => {
      stopPan();
      if (state.spaceHeld) {
        state.spaceHeld = false;
        renderCanvas();
      }
    });

    if (typeof ResizeObserver === 'function') {
      new ResizeObserver(() => renderCanvas()).observe(wbSlot);
    }
    if (sidebarEl) {
      sidebarEl.addEventListener('transitionend', (event) => {
        if (event.propertyName === 'width') renderCanvas();
      });
    }
    window.addEventListener('stonemark:sidebar-toggle', () => {
      renderCanvas();
      requestAnimationFrame(() => renderCanvas());
      setTimeout(() => renderCanvas(), 210);
    });
    window.addEventListener('resize', renderCanvas);
    renderCanvas();
  }

  // 工作台：勾选问题统计
  const wbIssues = document.querySelectorAll('[data-wb-issue-check]');
  if (wbIssues.length) {
    const note = document.querySelector('[data-wb-selection-note]');
    const sendBtn = document.querySelector('[data-wb-send-btn]');
    const hostSelect = document.querySelector('[data-wb-host-select]');
    const syncWb = () => {
      const checked = [...wbIssues].filter((i) => i.checked).length;
      const hostName = hostSelect?.selectedOptions?.[0]?.textContent || 'Codex';
      if (note) note.textContent = checked ? `已选择 ${checked} 条问题` : '尚未选择问题';
      if (sendBtn) {
        sendBtn.textContent = `交给 ${hostName}（${checked}）`;
        sendBtn.disabled = checked === 0;
      }
    };
    wbIssues.forEach((input) => input.addEventListener('change', syncWb));
    hostSelect?.addEventListener('change', syncWb);
    syncWb();
  }

  // 标注页：标注目标类型切换
  document.querySelectorAll('[data-annotate-kind]').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('[data-annotate-kind]').forEach((item) => item.classList.toggle('c-on', item === btn));
      const hint = document.querySelector('[data-annotate-hint]');
      if (hint) hint.textContent = `当前标注模式：${btn.textContent.trim()}（可在截图上直接操作或标注修改建议）。`;
    });
  });

  // 侧栏「分享」弹窗预览（存在弹窗则打开弹窗，否则按相对链接打开 share-viewer.html）
  const shareModal = document.querySelector('[data-share-modal]');
  document.querySelectorAll('[data-share-trigger]').forEach((trigger) => {
    trigger.addEventListener('click', (event) => {
      if (shareModal) {
        event.preventDefault();
        shareModal.hidden = false;
      }
    });
  });
  document.querySelectorAll('[data-close-modal]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const mask = btn.closest('.c-modal-mask');
      if (mask) mask.hidden = true;
    });
  });

  // 侧栏底部「更多」弹出菜单（向上/向右智能定位，避免视口或侧栏裁切）
  const moreBtn = document.querySelector('[data-more]');
  if (moreBtn && ui) {
    let popover = null;

    const positionPopover = () => {
      if (!popover) return;
      const rect = moreBtn.getBoundingClientRect();
      const popW = popover.offsetWidth || 180;
      const popH = popover.offsetHeight || 152;
      const margin = 8;
      const collapsed = Boolean(appShell?.classList.contains('c-sidebar-collapsed'));

      let left;
      let top;
      if (collapsed) {
        const railRight = sidebarEl ? sidebarEl.getBoundingClientRect().right : rect.right;
        left = Math.max(rect.right + 10, railRight + 8);
        top = rect.bottom - popH;
      } else {
        left = rect.left;
        top = rect.top - popH - 8;
      }

      if (left + popW > window.innerWidth - margin) {
        left = window.innerWidth - popW - margin;
      }
      if (left < margin) {
        left = margin;
      }
      if (top < margin) {
        top = Math.min(window.innerHeight - popH - margin, rect.bottom + 8);
      }
      if (top + popH > window.innerHeight - margin) {
        top = Math.max(margin, window.innerHeight - popH - margin);
      }

      popover.style.left = `${Math.round(left)}px`;
      popover.style.top = `${Math.round(top)}px`;
    };

    const closePopover = () => {
      if (!popover) return;
      popover.remove();
      popover = null;
      moreBtn.setAttribute('aria-expanded', 'false');
    };

    const openPopover = () => {
      closePopover();
      const statesHref = moreBtn.getAttribute('data-states-href') || '../07-设置与状态/states.html';
      const homeHref = moreBtn.getAttribute('data-home-href') || '../01-首页与入口/home.html';
      const isDark = ui.dataset.theme === 'dark';

      const menu = document.createElement('div');
      menu.className = 'c-sidebar-popover';
      menu.setAttribute('role', 'menu');
      menu.setAttribute('aria-label', '更多操作');
      menu.setAttribute('data-sidebar-popover', '');

      const statesLink = document.createElement('a');
      statesLink.className = 'c-sidebar-popover-item';
      statesLink.setAttribute('role', 'menuitem');
      statesLink.href = statesHref;
      statesLink.innerHTML = '<span>状态与异常</span><span class="c-sidebar-popover-meta">诊断</span>';

      const themeBtn = document.createElement('button');
      themeBtn.className = 'c-sidebar-popover-item';
      themeBtn.type = 'button';
      themeBtn.setAttribute('role', 'menuitem');
      themeBtn.innerHTML = `<span>切换主题</span><span class="c-sidebar-popover-meta">${isDark ? '浅色' : '深色'}</span>`;
      themeBtn.addEventListener('click', () => {
        const nextMode = ui.dataset.theme === 'dark' ? 'light' : 'dark';
        applyTheme(nextMode);
        showToast(`已切换主题：${nextMode === 'dark' ? '深色' : '浅色'}`);
        closePopover();
      });

      const keysBtn = document.createElement('button');
      keysBtn.className = 'c-sidebar-popover-item';
      keysBtn.type = 'button';
      keysBtn.setAttribute('role', 'menuitem');
      keysBtn.innerHTML = '<span>键盘快捷键</span><span class="c-sidebar-popover-meta">?</span>';
      keysBtn.addEventListener('click', () => {
        showToast('快捷键：Ctrl+K 全局搜索 · Ctrl+滚轮 缩放画布 · 空格 拖动画布');
        closePopover();
      });

      const sep = document.createElement('div');
      sep.className = 'c-sidebar-popover-sep';
      sep.setAttribute('role', 'separator');

      const homeLink = document.createElement('a');
      homeLink.className = 'c-sidebar-popover-item';
      homeLink.setAttribute('role', 'menuitem');
      homeLink.href = homeHref;
      homeLink.innerHTML = '<span>返回首页</span>';

      menu.append(statesLink, themeBtn, keysBtn, sep, homeLink);
      menu.style.visibility = 'hidden';
      ui.append(menu);
      popover = menu;
      positionPopover();
      menu.style.visibility = '';
      moreBtn.setAttribute('aria-expanded', 'true');
    };

    moreBtn.addEventListener('click', (event) => {
      event.stopPropagation();
      if (popover) closePopover();
      else openPopover();
    });

    document.addEventListener('click', (event) => {
      if (!popover) return;
      if (event.target instanceof Node && (popover.contains(event.target) || moreBtn.contains(event.target))) return;
      closePopover();
    });

    window.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && popover) {
        event.preventDefault();
        closePopover();
        moreBtn.focus();
      }
    });

    window.addEventListener('resize', () => {
      if (popover) positionPopover();
    });

    window.addEventListener('stonemark:sidebar-toggle', () => {
      if (popover) closePopover();
    });
  }

  // 全局搜索快捷键 Ctrl+K / Cmd+K
  window.addEventListener('keydown', (event) => {
    if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === 'k') {
      event.preventDefault();
      showToast('快捷键 Ctrl+K 可全局搜索页面与问题');
    }
  });

  // 演示提示按钮
  document.querySelectorAll('[data-toast]').forEach((btn) => {
    btn.addEventListener('click', () => showToast(btn.dataset.toast || '操作已触发'));
  });
})();
