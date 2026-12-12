import { h, button, confirmDeleteDrafts, formatDeleteDraftsToast, toast, getDefaultAIHost, hostDisplayName, hostSelectControl } from '../ui/components.js';
import { icon } from '../ui/icons.js';
import { navigate } from '../ui/router.js';
import { statusText } from './issue-data.js';
import { pageLabel, scenarioValue } from '../ui/labels.js';

const retainedDrafts = new Map();

function emptyFields() {
  return { expected: '', actual: '', severity: 'normal', reproduction: '' };
}

function cloneRetained(entry) {
  return {
    fields: { ...emptyFields(), ...(entry?.fields || {}) },
    selection: entry?.selection || null,
  };
}

function hasDraftContent(fields, selection) {
  return Boolean(
    selection
    || fields?.expected?.trim()
    || fields?.actual?.trim()
    || fields?.reproduction?.trim()
    || (fields?.severity && fields.severity !== 'normal'),
  );
}

function makePageKey(workspaceId, pageIdOrPath, reviewId) {
  return `${workspaceId || 'none'}:${pageIdOrPath || 'none'}:${reviewId || 'new'}`;
}

export async function mountAnnotate(root, params = {}, ctx = {}) {
  await window.stonemarkDesktop?.setProductSurface?.('workbench');
  if (!ctx.isCurrent?.()) return;
  const snapshot = window.stonemarkViewBridge?.snapshot?.() || {};
  const reviewId = ctx.search?.get('relocate') || null;
  let activePageId = snapshot.preview?.pageId || null;
  let pageKey = makePageKey(snapshot.workspaceId, activePageId || snapshot.preview?.pagePath, reviewId);
  let retained = cloneRetained(retainedDrafts.get(pageKey));
  let editor = null;
  let owner = Symbol('product-annotation');
  let canvasOwned = false;
  let saved = false;
  let savedCount = 0;
  let saving = false;
  let capturing = false;
  let switching = false;
  let exiting = false;
  let mode = 'element';
  let brushActive = false;
  let brushHasInk = false;
  let brushDrawing = false;
  let brushCanvas = null;
  let brushCtx = null;
  let delayedTimer = null;
  let selectedHost = getDefaultAIHost();
  let selectedCandidate = retained.selection?.candidateId || null;
  let regionStart = null;
  let selection = retained.selection || null;
  const frame = h('div', { class: 'c-annotate-view' });
  const header = h('header', { class: 'c-page-head c-workbench-head c-annotate-head' });
  const pageTabs = h('div', { class: 'c-tabstrip c-annotate-pages', role: 'tablist', 'aria-label': '页面标签' });
  const stage = h('section', { class: 'c-annotate-shot-stage' });
  const shot = h('div', { class: 'c-annotate-shot', role: 'group', 'aria-label': '取证画面' });
  const toolbar = h('div', { class: 'c-annotate-toolbar' });
  const footer = h('div', { class: 'c-workbench c-annotate-workbench' });
  const editorPane = h('section', { class: 'c-wb-left c-annotate-editor' });
  const queuePane = h('section', { class: 'c-wb-right c-annotate-queue' });
  const queueListHost = h('div', { class: 'c-annotate-queue-list' });
  const candidateHost = h('div', { class: 'c-annotate-candidates-host' });
  const body = h('div', { class: 'c-annotate-body' });
  queuePane.append(queueListHost, candidateHost);
  footer.append(editorPane, queuePane);
  stage.append(shot);
  body.append(stage, footer);
  const modeActions = h('div', { class: 'c-wb-toolbar-actions' }, [
    h('div', { class: 'c-wb-modes', role: 'group', 'aria-label': '工作台模式' }, [
      button('浏览', { 'aria-pressed': 'false', dataset: { modeBrowse: '' }, onClick: () => void exitAnnotate('/workbench') }),
      button('标注', { class: 'c-on', 'aria-pressed': 'true', dataset: { modeAnnotate: '' } }),
    ]),
  ]);
  header.append(h('div', { class: 'c-wb-nav-row' }, [pageTabs, modeActions]));
  frame.append(header, toolbar, body);
  root.replaceChildren(frame);
  const inputs = {};
  const setHint = (text) => { const hint = toolbar.querySelector('[data-hint]'); if (hint) hint.textContent = text; };
  const currentSnapshot = () => window.stonemarkViewBridge?.snapshot?.() || snapshot;
  const updateRetained = () => {
    const fields = {
      expected: inputs.expected?.value ?? retained.fields.expected ?? '',
      actual: inputs.actual?.value ?? retained.fields.actual ?? '',
      severity: inputs.severity?.value ?? retained.fields.severity ?? 'normal',
      reproduction: inputs.reproduction?.value ?? retained.fields.reproduction ?? '',
    };
    retained.fields = fields;
    retained.selection = selection;
    if (hasDraftContent(fields, selection)) retainedDrafts.set(pageKey, { fields: { ...fields }, selection });
    else retainedDrafts.delete(pageKey);
  };
  const drawSelection = () => {
    shot.querySelectorAll('.c-selection-outline').forEach((node) => node.remove());
    const candidate = editor?.candidates?.find((item) => item.id === selectedCandidate);
    const rect = mode === 'region' ? selection?.rect : candidate?.rect;
    if (!rect) return;
    shot.append(h('div', { class: 'c-selection-outline', style: { left: `${rect.x * 100}%`, top: `${rect.y * 100}%`, width: `${rect.width * 100}%`, height: `${rect.height * 100}%` }, 'aria-hidden': 'true' }));
  };
  const mountBrushLayer = () => {
    shot.querySelector('.c-annotate-brush')?.remove();
    brushCanvas = null;
    brushCtx = null;
    brushHasInk = false;
    if (!editor?.image?.width || !editor?.image?.height) return;
    brushCanvas = document.createElement('canvas');
    brushCanvas.className = `c-annotate-brush${brushActive ? ' c-active' : ''}`;
    brushCanvas.width = editor.image.width;
    brushCanvas.height = editor.image.height;
    brushCtx = brushCanvas.getContext('2d');
    if (brushCtx) {
      brushCtx.strokeStyle = '#C94A2A';
      brushCtx.lineWidth = Math.max(3, Math.round(editor.image.width * 0.0035));
      brushCtx.lineCap = 'round';
      brushCtx.lineJoin = 'round';
    }
    shot.append(brushCanvas);
  };
  const clearBrush = (announce = true) => {
    if (brushCanvas && brushCtx) brushCtx.clearRect(0, 0, brushCanvas.width, brushCanvas.height);
    brushHasInk = false;
    if (announce) {
      renderToolbar();
      setHint('已清除画笔涂鸦。');
    }
  };
  const buildAnnotatedImage = async () => {
    if (!brushHasInk || !brushCanvas || !editor?.image?.dataUrl) return undefined;
    const baseImg = await new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = reject;
      img.src = editor.image.dataUrl;
    });
    const merged = document.createElement('canvas');
    merged.width = editor.image.width;
    merged.height = editor.image.height;
    const ctx2d = merged.getContext('2d');
    ctx2d.drawImage(baseImg, 0, 0, merged.width, merged.height);
    ctx2d.drawImage(brushCanvas, 0, 0, merged.width, merged.height);
    return merged.toDataURL('image/png');
  };
  const chooseCandidate = (candidate) => {
    selectedCandidate = candidate.id;
    selection = { kind: candidate.kind, candidateId: candidate.id };
    mode = candidate.kind;
    brushActive = false;
    if (brushCanvas) brushCanvas.classList.remove('c-active');
    updateRetained();
    renderToolbar();
    setHint(`已选中：${candidate.label}`);
    drawSelection();
    renderEditor();
    candidateHost.querySelectorAll('[data-candidate]').forEach((node) => {
      const selected = node.dataset.candidate === candidate.id;
      node.classList.toggle('c-on', selected);
      node.setAttribute('aria-selected', String(selected));
    });
  };
  let attachments = [];
  const resetDraftForNext = () => {
    retained = { fields: emptyFields(), selection: null };
    retainedDrafts.delete(pageKey);
    if (inputs.expected) inputs.expected.value = '';
    if (inputs.actual) inputs.actual.value = '';
    if (inputs.severity) inputs.severity.value = 'normal';
    if (inputs.reproduction) inputs.reproduction.value = '';
    selectedCandidate = null;
    selection = null;
    regionStart = null;
    brushDrawing = false;
    brushActive = false;
    if (brushCanvas) brushCanvas.classList.remove('c-active');
    clearBrush(false);
    attachments = [];
    if (mode === 'page') mode = 'element';
    drawSelection();
  };
  const releaseActiveEditor = async () => {
    if (delayedTimer) { clearTimeout(delayedTimer); delayedTimer = null; }
    if (editor) {
      const old = editor;
      editor = null;
      window.__stonemarkAnnotateActive = false;
      await window.stonemarkDesktop?.endReview?.(old.editorId).catch(() => undefined);
    }
    brushActive = false;
    brushDrawing = false;
    brushHasInk = false;
    selectedCandidate = null;
    selection = null;
    regionStart = null;
    attachments = [];
  };
  const exitAnnotate = async (destination = '/workbench') => {
    if (exiting || saving) return;
    exiting = true;
    try {
      updateRetained();
      await releaseActiveEditor();
      await window.stonemarkViewBridge?.bindCanvas?.(null);
      if (canvasOwned) {
        canvasOwned = false;
        await window.stonemarkReviewCanvas?.restore?.(owner).catch(() => undefined);
      }
      navigate(destination);
    } finally {
      exiting = false;
    }
  };
  const renderPageTabs = () => {
    pageTabs.replaceChildren();
    const snap = currentSnapshot();
    const pageItems = snap.index?.pages?.filter((item) => item.status === 'present') || [];
    for (const page of pageItems.slice(0, 5)) {
      const isActive = page.pageId === (activePageId || snap.preview?.pageId);
      pageTabs.append(button(pageLabel(page, snap.index), {
        class: `c-tab${isActive ? ' c-on' : ''}`,
        role: 'tab',
        'aria-selected': String(isActive),
        dataset: { pageTab: page.pageId },
        onClick: () => void switchPage(page),
      }));
    }
    if (!pageItems.length) pageTabs.append(h('span', { class: 'c-tab c-on', text: '当前页面' }));
  };
  const renderEvidenceStrip = (dataUrl = '') => {
    editorPane.querySelector('.c-evidence-strip')?.remove();
    const strip = h('div', { class: 'c-evidence-strip', 'aria-label': '现场证据与附件' });
    const media = dataUrl
      ? h('img', { src: dataUrl, alt: '当前取证画面' })
      : h('div', { class: 'c-evidence-placeholder', role: 'img', 'aria-label': '取证画面未捕获' }, [
        h('span', { class: 'c-evidence-placeholder-icon', 'aria-hidden': 'true', text: '▧' }),
        h('span', { class: 'c-evidence-placeholder-text', text: '未捕获' }),
      ]);
    strip.append(h('figure', {}, [media, h('figcaption', { text: dataUrl ? '当前取证画面' : '等待捕获' })]));
    const attachBox = h('div', { class: 'c-annotate-attach' }, [
      button('＋ 添加附件', { size: 'sm', disabled: !editor, onClick: async () => {
        if (!editor || !window.stonemarkDesktop?.attachReviewFile) return;
        try {
          const added = await window.stonemarkDesktop.attachReviewFile(editor.editorId);
          if (added?.evidenceId) {
            attachments = [...attachments.filter((a) => a.evidenceId !== added.evidenceId), added];
            renderEvidenceStrip(editor.image.dataUrl);
            setHint(`已附加文件：${added.fileName || '附件'}`);
          }
        } catch { setHint('添加附件失败，请确认文件格式后重试。'); }
      } }),
      h('span', { class: 'c-muted', text: attachments.length ? `已附 ${attachments.map((a) => a.fileName || a.evidenceId).join('、')}` : '可附加日志或补充截图' }),
    ]);
    strip.append(attachBox);
    editorPane.prepend(strip);
  };
  const recapture = async () => {
    if (saving || capturing || switching || exiting) return;
    await releaseActiveEditor();
    shot.replaceChildren();
    if (canvasOwned) {
      canvasOwned = false;
      await window.stonemarkReviewCanvas?.restore?.(owner).catch(() => undefined);
    }
    renderToolbar();
    renderEditor();
    renderEvidenceStrip();
    renderCandidateList();
    setHint('正在重新捕获当前画面…');
    if (ctx.isCurrent?.()) await startCapture();
  };
  const switchPage = async (page) => {
    if (saving || capturing || switching || exiting) return;
    const snap = currentSnapshot();
    const currentId = activePageId || snap.preview?.pageId || null;
    if (page.pageId === currentId || !snap.workspaceId || !snap.preview?.revisionId) return;
    switching = true;
    try {
      updateRetained();
      activePageId = page.pageId;
      pageKey = makePageKey(snap.workspaceId, activePageId, reviewId);
      retained = cloneRetained(retainedDrafts.get(pageKey));
      renderPageTabs();
      await releaseActiveEditor();
      shot.replaceChildren();
      if (canvasOwned) {
        canvasOwned = false;
        await window.stonemarkReviewCanvas?.restore?.(owner).catch(() => undefined);
      }
      await window.stonemarkViewBridge?.bindCanvas?.(shot);
      await window.stonemarkViewBridge?.flushCanvasBounds?.();
      renderToolbar();
      renderEditor();
      renderEvidenceStrip();
      renderCandidateList();
      setHint(`正在切换到「${pageLabel(page, snap.index)}」并重新捕获…`);
      await window.stonemarkDesktop?.openPage?.(snap.workspaceId, snap.preview.revisionId, scenarioValue(snap.preview), page.pageId);
      if (!ctx.isCurrent?.()) return;
    } catch {
      setHint('切换页面失败，请稍后重试。');
      return;
    } finally {
      switching = false;
    }
    if (ctx.isCurrent?.()) await startCapture();
  };
  const triggerDelayedCapture = async () => {
    if (saving || capturing || switching || exiting) return;
    await releaseActiveEditor();
    shot.replaceChildren();
    if (canvasOwned) {
      canvasOwned = false;
      await window.stonemarkReviewCanvas?.restore?.(owner).catch(() => undefined);
    }
    await window.stonemarkViewBridge?.bindCanvas?.(shot);
    await window.stonemarkViewBridge?.flushCanvasBounds?.();
    renderToolbar();
    renderEditor();
    renderEvidenceStrip();
    renderCandidateList();
    setHint('2 秒后自动捕获当前画面，现在可在预览中悬停菜单或打开弹窗…');
    delayedTimer = setTimeout(() => {
      delayedTimer = null;
      if (ctx.isCurrent?.()) void startCapture();
    }, 2000);
  };
  const renderToolbar = () => {
    toolbar.replaceChildren(h('strong', { text: '标注目标' }));
    const kinds = [['element', '元素'], ['text', '文字'], ['region', '区域'], ['page', '整页']];
    for (const [kind, label] of kinds) toolbar.append(button(label, { class: `c-annotate-kind${!brushActive && mode === kind ? ' c-on' : ''}`, onClick: () => {
      mode = kind;
      brushActive = false;
      if (brushCanvas) brushCanvas.classList.remove('c-active');
      if (kind === 'page') { selection = { kind: 'page' }; selectedCandidate = null; setHint('已选择整页。'); }
      else if (kind === 'region') { selection = null; selectedCandidate = null; setHint('在截图上拖动，框出需要修改的区域。'); }
      else { selection = null; selectedCandidate = null; setHint(`从右侧候选列表选择${label}目标，或直接点截图中的区域。`); }
      updateRetained(); drawSelection(); renderToolbar();
      renderCandidateList();
      renderEditor();
    } }));
    toolbar.append(...[
      h('span', { class: 'c-wb-sep', 'aria-hidden': 'true' }),
      button('画笔', { class: `c-annotate-kind${brushActive ? ' c-on' : ''}`, disabled: !editor, title: '在取证画面上自由圈画批注，保存时合并进证据截图', onClick: () => {
        brushActive = !brushActive;
        if (brushCanvas) brushCanvas.classList.toggle('c-active', brushActive);
        if (brushActive && !selection) { selection = { kind: 'page' }; updateRetained(); renderEditor(); }
        renderToolbar();
        setHint(brushActive ? '画笔已开启：直接在截图上拖动圈画，保存时会自动合成到证据截图。' : '已关闭画笔。');
      } }),
      brushHasInk ? button('清除画笔', { size: 'sm', onClick: () => clearBrush(true) }) : null,
      button('延迟 2s 捕获', { size: 'sm', title: '恢复预览 2 秒后自动冻结取证，用于抓取悬停菜单或瞬时弹窗', onClick: () => void triggerDelayedCapture() }),
      h('span', { class: 'c-annotate-hint', dataset: { hint: '' }, role: 'status', text: editor ? '点选截图候选目标，或拖动框选/画笔批注。' : '正在捕获页面…' }),
    ].filter(Boolean));
  };
  const renderEditor = () => {
    const evidenceStrip = editorPane.querySelector('.c-evidence-strip');
    editorPane.replaceChildren(h('div', { class: 'c-head' }, [h('strong', { class: 'c-t', text: '想改成什么样' }), h('span', { class: 'c-target', text: selection?.kind === 'page' ? '整页' : selectedCandidate ? editor?.candidates?.find((item) => item.id === selectedCandidate)?.label || '已选择目标' : mode === 'region' ? '框选区域' : '请选一个目标' })]));
    const form = h('form', { class: 'c-annotate-form' });
    const field = (key, label, multiline = false) => {
      const input = h(multiline ? 'textarea' : 'input', { id: `c-annotate-${key}`, 'data-field': key, class: 'c-input', name: key, ...(multiline ? { rows: key === 'expected' ? 3 : 2 } : { type: 'text' }), placeholder: label, value: retained.fields[key] || '', required: key === 'expected', onInput: (event) => { retained.fields[key] = event.target.value; updateRetained(); } });
      inputs[key] = input;
      form.append(h('label', { class: 'c-annotate-field' }, [h('span', { text: label }), input]));
    };
    field('expected', '期望结果', true);
    const details = h('details', { class: 'c-annotate-details' }, [h('summary', { text: '更多字段' })]);
    field('actual', '实际情况');
    details.append(form.lastChild);
    const severity = h('select', { class: 'c-input', name: 'severity' }, [['low', '低'], ['normal', '普通'], ['high', '高'], ['blocking', '阻塞']].map(([value, label]) => h('option', { value, selected: retained.fields.severity === value, text: label })));
    inputs.severity = severity;
    const reproduction = h('textarea', { class: 'c-input', name: 'reproduction', rows: 2, placeholder: '复现步骤（可选）', value: retained.fields.reproduction || '', onInput: (event) => { retained.fields.reproduction = event.target.value; updateRetained(); } });
    inputs.reproduction = reproduction;
    details.append(h('label', { text: '严重程度' }), severity, h('label', { text: '复现步骤' }), reproduction); form.append(details);
    form.addEventListener('input', updateRetained);
    form.addEventListener('change', updateRetained);
    form.addEventListener('submit', (event) => { event.preventDefault(); void saveDraft(); });
    const isMac = window.stonemarkDesktop?.platform === 'darwin';
    const exitLabel = reviewId ? '取消' : (savedCount > 0 ? '完成标注' : '取消');
    const exitTarget = reviewId ? `/issues/${encodeURIComponent(reviewId)}` : '/workbench';
    const footerActions = h('div', { class: 'c-annotate-actions' }, [
      !reviewId ? h('span', { class: 'c-annotate-actions-hint', text: `${isMac ? '⌘↩' : 'Ctrl+Enter'} 保存并继续` }) : null,
      button(exitLabel, { dataset: { exitAnnotate: '' }, title: reviewId ? '取消重新定位并返回问题详情' : '退出标注并返回工作台，已保存的问题会保留在清单中', onClick: () => void exitAnnotate(exitTarget) }),
      button('保存', { tone: 'primary', dataset: { saveAnnotate: '' }, disabled: !selection || saving || !editor, onClick: () => void saveDraft() }),
    ].filter(Boolean));
    editorPane.append(form, footerActions);
    if (evidenceStrip) editorPane.prepend(evidenceStrip);
  };
  const handleDeleteDraft = async (item, trigger) => {
    const confirmed = await confirmDeleteDrafts({ count: 1, trigger });
    if (!confirmed || ctx.signal?.aborted) return;
    if (trigger) trigger.disabled = true;
    try {
      const res = await window.stonemarkDesktop.deleteReviewDrafts({ reviewIds: [item.reviewId] });
      const deletedIds = res?.deletedIds || [];
      const deletedCount = deletedIds.length;
      const skippedCount = res?.skippedIds?.length ?? 0;
      if (ctx.signal?.aborted) return;
      if (reviewId && deletedIds.includes(reviewId)) {
        saved = true;
        if (delayedTimer) { clearTimeout(delayedTimer); delayedTimer = null; }
        resetDraftForNext();
        editor = null;
        window.__stonemarkAnnotateActive = false;
        await window.stonemarkViewBridge?.bindCanvas?.(null);
        if (canvasOwned) {
          canvasOwned = false;
          await window.stonemarkReviewCanvas?.restore?.(owner).catch(() => undefined);
        }
        window.dispatchEvent(new Event('stonemark:issues-updated'));
        await window.stonemarkReview?.refresh?.();
        toast(formatDeleteDraftsToast(deletedCount, skippedCount));
        navigate('/board');
        return;
      }
      await renderQueue();
      window.dispatchEvent(new Event('stonemark:issues-updated'));
      await window.stonemarkReview?.refresh?.();
      toast(formatDeleteDraftsToast(deletedCount, skippedCount));
    } catch {
      if (trigger && trigger.isConnected) trigger.disabled = false;
      toast('删除草稿失败，请稍后重试。', { tone: 'error' });
    }
  };
  const renderQueue = async () => {
    queueListHost.replaceChildren(h('div', { class: 'c-qhead' }, h('strong', { text: '本次问题' })));
    const snap = currentSnapshot();
    if (!snap.workspaceId || snap.context?.kind !== 'workspace') {
      queueListHost.append(h('p', { class: 'c-muted', text: '请先打开已登记的工作区。' }), button(`交给 ${hostDisplayName(selectedHost)}（0）`, { class: 'c-annotate-ai-button', size: 'sm', disabled: true }));
      return;
    }
    try {
      const result = await window.stonemarkDesktop.listFeedbackIssues(null, 0);
      if (ctx.signal?.aborted) return;
      const drafts = (result.items || []).filter((item) => ['draft', 'returned'].includes(item.status));
      if (!drafts.length) queueListHost.append(h('p', { class: 'c-muted', text: '保存的问题会显示在这里。' }));
      for (const item of drafts) {
        const delBtn = item.status === 'draft'
          ? button(icon('close', '删除草稿').glyph, {
            class: 'c-ghost c-row-delete-btn',
            size: 'sm',
            title: '删除草稿',
            'aria-label': '删除草稿',
            dataset: { deleteDraft: item.reviewId },
            onClick: (event) => {
              event.preventDefault();
              event.stopPropagation();
              void handleDeleteDraft(item, event.currentTarget);
            },
          })
          : null;
        queueListHost.append(h('div', { class: 'c-annotate-issue', dataset: { reviewId: item.reviewId } }, [
          h('span', { class: 'c-status c-draft', text: statusText[item.status] || '待处理' }),
          h('span', { class: 'c-annotate-issue-title', text: item.draft.fields.expected || '未命名问题' }),
          delBtn,
        ]));
      }
      const sendBtn = button(`交给 ${hostDisplayName(selectedHost)}（${drafts.length}）`, { class: 'c-annotate-ai-button', size: 'sm', disabled: !drafts.length, onClick: async (event) => {
        event.currentTarget.disabled = true;
        try {
          const batch = await window.stonemarkDesktop.createFeedbackBatch({ requestId: crypto.randomUUID(), host: selectedHost, items: drafts.map((item) => ({ reviewId: item.reviewId, version: item.draft.version })) });
          navigate(`/handoff?batch=${encodeURIComponent(batch.batchId)}`);
        } catch { event.currentTarget.disabled = false; setHint('交给 AI 失败，请稍后重试。'); }
      } });
      const hostSelect = hostSelectControl({ value: selectedHost, onChange: (next) => { selectedHost = next; sendBtn.textContent = `交给 ${hostDisplayName(selectedHost)}（${drafts.length}）`; } });
      queueListHost.append(h('div', { class: 'c-annotate-queue-actions' }, [
        button('重新捕获画面', { size: 'sm', dataset: { recapture: '' }, title: '重新抓取当前预览画面以标注新状态或弹窗', onClick: () => void recapture() }),
        h('div', { class: 'c-annotate-host-group' }, [hostSelect, sendBtn]),
      ]));
    } catch { queueListHost.append(h('p', { class: 'c-error', text: '暂时无法读取问题清单，请稍后重试。' })); }
  };
  const renderCandidateList = () => {
    const wasOpen = candidateHost.querySelector('.c-candidate-details')?.open || false;
    candidateHost.replaceChildren();
    if (!editor) return;
    const list = h('div', { class: 'c-candidate-list', role: 'listbox', 'aria-label': '可定位目标' });
    for (const [index, candidate] of (editor.candidates || []).entries()) {
      if (mode === 'element' && candidate.kind !== 'element' || mode === 'text' && candidate.kind !== 'text') continue;
      const isSelected = candidate.id === selectedCandidate;
      const candidateButton = button(`${index + 1}. ${candidate.label || '页面目标'}`, { class: `c-candidate${isSelected ? ' c-on' : ''}`, dataset: { candidate: candidate.id }, role: 'option', 'aria-selected': String(isSelected), onClick: () => chooseCandidate(candidate) });
      list.append(candidateButton);
    }
    const details = h('details', { class: 'c-candidate-details', ...(wasOpen ? { open: true } : {}) }, [h('summary', { text: '选择目标' }), list]);
    candidateHost.append(details);
    list.addEventListener('keydown', (event) => {
      if (!['ArrowDown', 'ArrowUp'].includes(event.key)) return;
      event.preventDefault();
      const options = [...list.querySelectorAll('button')];
      const currentIndex = options.indexOf(document.activeElement);
      options[Math.max(0, Math.min(options.length - 1, currentIndex + (event.key === 'ArrowDown' ? 1 : -1)))]?.focus();
    });
  };
  const applyCapturedEditor = async (captured, isQuick = false) => {
    editor = captured;
    window.__stonemarkAnnotateActive = true;
    if (!ctx.isCurrent?.()) { const stale = editor; editor = null; window.__stonemarkAnnotateActive = false; await window.stonemarkDesktop.endReview(stale.editorId).catch(() => undefined); await window.stonemarkViewBridge?.bindCanvas?.(null); return; }
    if (reviewId && editor.draft?.fields) { retained.fields = { ...emptyFields(), ...editor.draft.fields }; renderEditor(); }
    attachments = [...(editor.draft?.attachments || [])];
    canvasOwned = true;
    await window.stonemarkReviewCanvas?.suspend(owner);
    if (!ctx.isCurrent?.()) {
      const stale = editor;
      editor = null;
      window.__stonemarkAnnotateActive = false;
      if (stale) await window.stonemarkDesktop.endReview(stale.editorId).catch(() => undefined);
      await window.stonemarkViewBridge?.bindCanvas?.(null);
      if (canvasOwned) { canvasOwned = false; await window.stonemarkReviewCanvas?.restore(owner); }
      return;
    }
    shot.replaceChildren(h('img', { class: 'c-annotate-image', src: editor.image.dataUrl, alt: '标注时的页面截图', draggable: false }));
    mountBrushLayer();
    selectedCandidate = null;
    selection = isQuick ? { kind: 'page' } : null;
    renderToolbar();
    setHint(isQuick ? '快捷取证已捕获（默认整页，可直接保存或改选目标/画笔批注）。' : '点选截图候选目标，或拖动框选/画笔批注。');
    renderEditor();
    renderEvidenceStrip(editor.image.dataUrl);
    renderCandidateList();
    drawSelection();
    if (isQuick) inputs.expected?.focus();
  };
  const startCapture = async () => {
    if (editor || capturing || !window.stonemarkDesktop?.beginReview) return;
    capturing = true;
    try {
      const pending = window.__stonemarkPendingQuickCapture;
      if (pending) delete window.__stonemarkPendingQuickCapture;
      if (pending && !reviewId && pending.image?.dataUrl) {
        try {
          await applyCapturedEditor(pending, true);
          return;
        } catch {
          setHint('无法载入快捷取证画面，请重试。');
          if (editor) { const failed = editor; editor = null; window.__stonemarkAnnotateActive = false; await window.stonemarkDesktop.endReview(failed.editorId).catch(() => undefined); }
          await window.stonemarkViewBridge?.bindCanvas?.(null);
          if (canvasOwned) { canvasOwned = false; await window.stonemarkReviewCanvas?.restore(owner).catch(() => undefined); }
          return;
        }
      } else if (pending?.editorId) {
        void window.stonemarkDesktop.endReview?.(pending.editorId).catch(() => undefined);
      }
      try {
        const previewDeadline = Date.now() + 10000;
        let preview = window.stonemarkViewBridge?.snapshot?.().preview || null;
        while (ctx.isCurrent?.() && !preview && Date.now() < previewDeadline) {
          preview = await window.stonemarkDesktop.previewState?.().catch(() => null);
          await new Promise((resolve) => setTimeout(resolve, 100));
        }
        if (!ctx.isCurrent?.() || !preview) {
          setHint('预览仍在加载，请稍后重试。');
          return;
        }
        await window.stonemarkViewBridge?.bindCanvas?.(shot);
        await window.stonemarkViewBridge?.flushCanvasBounds?.();
        const viewDeadline = Date.now() + 5000;
        if (window.stonemarkDesktop.verifyCanvasState) {
          let canvasState = null;
          while (ctx.isCurrent?.() && Date.now() < viewDeadline) {
            canvasState = await window.stonemarkDesktop.verifyCanvasState().catch(() => null);
            if (canvasState?.viewVisible && canvasState.viewRect?.width > 0 && canvasState.viewRect?.height > 0) break;
            await window.stonemarkViewBridge?.flushCanvasBounds?.();
            await new Promise((resolve) => setTimeout(resolve, 120));
          }
          if (!canvasState?.viewVisible || !(canvasState.viewRect?.width > 0) || !(canvasState.viewRect?.height > 0)) {
            setHint('预览画布尚未准备好，请稍后重试。');
            return;
          }
        }
        if (!ctx.isCurrent?.()) { await window.stonemarkViewBridge?.bindCanvas?.(null); return; }
        const captured = await window.stonemarkDesktop.beginReview(reviewId ? 'relocate' : 'annotate', reviewId || undefined);
        await applyCapturedEditor(captured, false);
      } catch {
        setHint('无法捕获当前画面，请确认预览已打开后重试。');
        if (editor) { const failed = editor; editor = null; window.__stonemarkAnnotateActive = false; await window.stonemarkDesktop.endReview(failed.editorId).catch(() => undefined); }
        await window.stonemarkViewBridge?.bindCanvas?.(null);
        if (canvasOwned) { canvasOwned = false; await window.stonemarkReviewCanvas?.restore(owner).catch(() => undefined); }
      }
    } finally {
      capturing = false;
    }
  };
  const saveDraft = async () => {
    if (!editor || saving || exiting || !selection) return;
    await Promise.race([new Promise((resolve) => requestAnimationFrame(resolve)), new Promise((resolve) => setTimeout(resolve, 80))]);
    const expected = editorPane.querySelector('[name="expected"]')?.value.trim() || retained.fields.expected?.trim() || '';
    if (!expected) { inputs.expected?.focus(); setHint('请填写期望结果。'); return; }
    saving = true;
    const saveBtn = editorPane.querySelector('[data-save-annotate]');
    if (saveBtn) saveBtn.disabled = true;
    const continueAnnotating = !reviewId;
    try {
      const imageDataUrl = await buildAnnotatedImage();
      await window.stonemarkDesktop.saveReviewDraft({
        editorId: editor.editorId,
        fields: {
          expected,
          actual: editorPane.querySelector('[name="actual"]')?.value.trim() || retained.fields.actual?.trim() || '',
          severity: editorPane.querySelector('[name="severity"]')?.value || retained.fields.severity || 'normal',
          reproduction: editorPane.querySelector('[name="reproduction"]')?.value.trim() || retained.fields.reproduction?.trim() || '',
        },
        selection,
        ...(imageDataUrl ? { imageDataUrl } : {}),
        attachmentIds: attachments.map((item) => item.evidenceId),
        ...(continueAnnotating ? { continueAnnotating: true } : {}),
      });
      if (continueAnnotating) {
        savedCount += 1;
        resetDraftForNext();
        saving = false;
        renderToolbar();
        renderEditor();
        renderEvidenceStrip(editor.image.dataUrl);
        renderCandidateList();
        drawSelection();
        setHint('已保存，可继续点选截图目标、框选区域或画笔批注下一处。');
        await renderQueue();
        window.dispatchEvent(new Event('stonemark:issues-updated'));
        await window.stonemarkReview?.refresh?.();
        window.stonemarkReviewMessage?.('已保存，可继续标注下一处');
        return;
      }
      saved = true;
      resetDraftForNext();
      const finished = editor;
      editor = null;
      window.__stonemarkAnnotateActive = false;
      await window.stonemarkDesktop.endReview(finished.editorId);
      await window.stonemarkViewBridge?.bindCanvas?.(null);
      if (canvasOwned) {
        canvasOwned = false;
        await window.stonemarkReviewCanvas?.restore?.(owner);
      }
      window.dispatchEvent(new Event('stonemark:issues-updated'));
      await window.stonemarkReview?.refresh?.();
      window.stonemarkReviewMessage?.('已更新问题定位。');
      navigate(`/issues/${encodeURIComponent(reviewId)}`);
    } catch {
      setHint('保存失败，请检查填写内容后重试。');
    } finally {
      saving = false;
      const currentSaveBtn = editorPane.querySelector('[data-save-annotate]');
      if (currentSaveBtn) currentSaveBtn.disabled = !selection || !editor;
    }
  };
  const canvasPoint = (event) => {
    const bounds = shot.getBoundingClientRect();
    return {
      x: Math.max(0, Math.min(brushCanvas.width, ((event.clientX - bounds.left) / Math.max(1, bounds.width)) * brushCanvas.width)),
      y: Math.max(0, Math.min(brushCanvas.height, ((event.clientY - bounds.top) / Math.max(1, bounds.height)) * brushCanvas.height)),
    };
  };
  const onCanvasPointerDown = (event) => {
    if (brushActive && brushCanvas && brushCtx) {
      brushDrawing = true;
      const pt = canvasPoint(event);
      brushCtx.beginPath();
      brushCtx.moveTo(pt.x, pt.y);
      shot.setPointerCapture(event.pointerId);
      return;
    }
    if (mode !== 'region' || !editor) return;
    const bounds = shot.getBoundingClientRect();
    regionStart = { x: Math.max(0, Math.min(.998, (event.clientX - bounds.left) / bounds.width)), y: Math.max(0, Math.min(.998, (event.clientY - bounds.top) / bounds.height)) };
    shot.setPointerCapture(event.pointerId);
  };
  const onCanvasPointerMove = (event) => {
    if (brushDrawing && brushCtx) {
      const pt = canvasPoint(event);
      brushCtx.lineTo(pt.x, pt.y);
      brushCtx.stroke();
      if (!brushHasInk) { brushHasInk = true; renderToolbar(); }
      return;
    }
    if (!regionStart || mode !== 'region') return;
    const bounds = shot.getBoundingClientRect();
    const x = Math.max(0, Math.min(.998, (event.clientX - bounds.left) / bounds.width));
    const y = Math.max(0, Math.min(.998, (event.clientY - bounds.top) / bounds.height));
    const left = Math.min(x, regionStart.x), top = Math.min(y, regionStart.y);
    selection = { kind: 'region', rect: { x: left, y: top, width: Math.max(.002, Math.abs(x - regionStart.x)), height: Math.max(.002, Math.abs(y - regionStart.y)) } };
    updateRetained(); drawSelection();
  };
  const onCanvasPointerUp = () => {
    if (brushDrawing) { brushDrawing = false; return; }
    if (regionStart) { regionStart = null; renderToolbar(); setHint('区域已选择。'); renderEditor(); }
  };
  shot.addEventListener('pointerdown', onCanvasPointerDown);
  shot.addEventListener('pointermove', onCanvasPointerMove);
  shot.addEventListener('pointerup', onCanvasPointerUp);
  shot.addEventListener('click', (event) => {
    if (brushActive || !editor || mode === 'region' || mode === 'page' || event.target.closest('.c-selection-outline')) return;
    const rect = shot.getBoundingClientRect();
    const x = (event.clientX - rect.left) / rect.width, y = (event.clientY - rect.top) / rect.height;
    const candidate = [...editor.candidates].filter((item) => item.kind === mode && x >= item.rect.x && x <= item.rect.x + item.rect.width && y >= item.rect.y && y <= item.rect.y + item.rect.height).sort((a, b) => a.rect.width * a.rect.height - b.rect.width * b.rect.height)[0];
    if (candidate) chooseCandidate(candidate);
  });
  const saveCurrent = () => saveDraft();
  const onQuickCapture = () => { if (!editor && ctx.isCurrent?.()) void startCapture(); };
  const onKeyDown = (event) => {
    if (!ctx.isCurrent?.()) return;
    if ((event.metaKey || event.ctrlKey) && event.key === 'Enter' && !event.altKey && !event.shiftKey) {
      event.preventDefault();
      void saveDraft();
    }
  };
  document.addEventListener('keydown', onKeyDown, true);
  window.addEventListener('stonemark:quick-capture', onQuickCapture);
  window.stonemarkSaveCurrent = saveCurrent;
  ctx.cleanup?.(() => {
    document.removeEventListener('keydown', onKeyDown, true);
    window.removeEventListener('stonemark:quick-capture', onQuickCapture);
    window.__stonemarkAnnotateActive = false;
    if (delayedTimer) { clearTimeout(delayedTimer); delayedTimer = null; }
    if (!saved) updateRetained();
    if (window.stonemarkSaveCurrent === saveCurrent) delete window.stonemarkSaveCurrent;
    shot.removeEventListener('pointerdown', onCanvasPointerDown);
    shot.removeEventListener('pointermove', onCanvasPointerMove);
    shot.removeEventListener('pointerup', onCanvasPointerUp);
    const active = editor;
    editor = null;
    const shouldRestore = canvasOwned;
    canvasOwned = false;
    if (active || shouldRestore) {
      const unbind = Promise.resolve(window.stonemarkViewBridge?.bindCanvas?.(null)).catch(() => undefined);
      const end = active ? Promise.resolve(window.stonemarkDesktop?.endReview?.(active.editorId)).catch(() => undefined) : Promise.resolve();
      void Promise.all([unbind, end]).finally(() => {
        if (shouldRestore) void window.stonemarkReviewCanvas?.restore?.(owner).catch(() => undefined);
      });
    }
  });
  renderPageTabs(); renderToolbar(); renderEditor(); renderEvidenceStrip(); await renderQueue();
  if (ctx.isCurrent?.()) await startCapture();
}
