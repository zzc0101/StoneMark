import {
  h,
  button,
  confirmDeleteDrafts,
  formatDeleteDraftsToast,
  toast,
  getDefaultAIHost,
  hostDisplayName,
  hostSelectControl,
  enhanceSelect,
  closeAllDropdowns,
} from '../ui/components.js';
import { iconEl } from '../ui/icons.js';
import { navigate } from '../ui/router.js';
import { statusText } from './issue-data.js';
import { pageLabel, scenarioLabel, scenarioValue, formatRevisionLabel } from '../ui/labels.js';
import { onLocaleChange } from '../ui/i18n.js';
import { createWorkbenchNav } from '../ui/workbench-nav.js';

const retainedDrafts = new Map();
const SVG_NS = 'http://www.w3.org/2000/svg';
const STAGE_HANDOFF_TTL_MS = 15000;
const CANVAS_ZOOM_MIN = 0.5;
const CANVAS_ZOOM_MAX = 3;
const CANVAS_ZOOM_STEP = 0.25;

const BRAND_SWATCHES = Object.freeze([
  { id: 'clay', label: '陶土朱砂', hex: '#AD6341' },
  { id: 'pine', label: '松墨绿', hex: '#1F382C' },
  { id: 'amber', label: '琥珀', hex: '#B98A3E' },
]);

const VECTOR_TOOLS = Object.freeze([
  { id: 'select', icon: 'cursor', label: '拾取', tooltip: '拾取元素或矢量', ariaLabel: '拾取元素或矢量' },
  { id: 'region', icon: 'rect-select', label: '矩形框选', tooltip: '矩形框选', ariaLabel: '矩形框选' },
  { id: 'ellipse', icon: 'ellipse', label: '椭圆', tooltip: '椭圆圈注', ariaLabel: '椭圆圈注' },
  { id: 'arrow', icon: 'arrow-up-right', label: '箭头', tooltip: '指向箭头', ariaLabel: '指向箭头' },
  { id: 'highlight', icon: 'highlighter', label: '高亮', tooltip: '荧光高亮', ariaLabel: '荧光高亮' },
  { id: 'text', icon: 'type', label: '文字', tooltip: '文字批注', ariaLabel: '文字批注' },
  { id: 'redact', icon: 'redact', label: '脱敏', tooltip: '脱敏遮盖', ariaLabel: '脱敏遮盖' },
  { id: 'pen', icon: 'pen', label: '画笔', tooltip: '自由画笔', ariaLabel: '自由画笔', keepKindClass: true },
]);

const DELAY_OPTIONS = Object.freeze([2, 3, 5]);
const MAX_HISTORY = 50;
const SEVERITY_LABELS = Object.freeze({ low: '低', normal: '普通', high: '高', blocking: '阻塞' });

function emptyFields() {
  return { expected: '', actual: '', severity: 'normal', reproduction: '' };
}

function cloneSelection(sel) {
  if (!sel) return null;
  if (sel.rect) return { ...sel, rect: { ...sel.rect } };
  return { ...sel };
}

function cloneMark(mark) {
  if (!mark) return null;
  if (mark.kind === 'pen') {
    return { ...mark, points: (mark.points || []).map((pt) => ({ x: pt.x, y: pt.y })) };
  }
  return { ...mark };
}

function cloneMarks(list) {
  return (list || []).map(cloneMark).filter(Boolean);
}

function cloneRetained(entry) {
  return {
    fields: { ...emptyFields(), ...(entry?.fields || {}) },
    selection: cloneSelection(entry?.selection || null),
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

export function normalizePagePath(value) {
  if (typeof value !== 'string') return null;
  const normalized = value.trim().replace(/^\/+/, '');
  return normalized || null;
}

export function normalizeRouteUrl(url) {
  if (typeof url !== 'string' || !url.trim()) return null;
  try {
    const parsed = new URL(url, 'http://stonemark.local');
    parsed.searchParams.delete('stonemarkScenario');
    const search = parsed.searchParams.toString();
    const pathname = decodeURIComponent(parsed.pathname || '/');
    return `${pathname}${search ? `?${search}` : ''}${parsed.hash || ''}`;
  } catch {
    return null;
  }
}

/**
 * 判断问题图钉归属的页面身份是否与当前画布页面一致。
 * 同时校验 routeUrl（区分 SPA hash/query 路由）、pageId 与 pagePath，
 * 避免抓手切页、未登记页或 SPA 路由切换后把旧页图钉错画到新页。
 */
export function matchesPinPageIdentity(pinIdentity, currentIdentity) {
  const pinPageId = pinIdentity?.pageId || null;
  const pinPagePath = normalizePagePath(pinIdentity?.pagePath);
  const pinRouteUrl = normalizeRouteUrl(pinIdentity?.routeUrl);
  const curPageId = currentIdentity?.pageId || null;
  const curPagePath = normalizePagePath(currentIdentity?.pagePath);
  const curRouteUrl = normalizeRouteUrl(currentIdentity?.routeUrl);

  if (pinRouteUrl && curRouteUrl && pinRouteUrl !== curRouteUrl) return false;
  if (pinPageId && curPageId && pinPageId !== curPageId) return false;
  if (pinPagePath && curPagePath && pinPagePath !== curPagePath) return false;
  if ((pinPageId && !curPageId) || (!pinPageId && curPageId)) {
    return Boolean(pinPagePath && curPagePath && pinPagePath === curPagePath);
  }
  return true;
}

function findMatchingCandidate(candidates, target) {
  if (!Array.isArray(candidates) || !candidates.length || !target) return null;
  if (target.stonemarkId) {
    const byId = candidates.filter((c) => c.stonemarkId === target.stonemarkId);
    if (byId.length === 1) return byId[0];
    if (byId.length > 1) {
      const scoped = target.scope ? byId.find((c) => c.scope === target.scope) : null;
      return scoped || byId[0];
    }
  }
  const targetName = target.name || target.targetName || null;
  if (targetName) {
    const byName = candidates.filter((c) => c.label === targetName && (!target.kind || c.kind === target.kind));
    if (byName.length === 1) return byName[0];
    if (byName.length > 1) {
      const scoped = target.scope ? byName.find((c) => c.scope === target.scope) : null;
      return scoped || byName[0];
    }
  }
  return null;
}

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

/**
 * 按捕获截图真实宽高比计算在舞台内的自然适配尺寸（不拉伸、不裁切）。
 * @param {number} stageWidth
 * @param {number} stageHeight
 * @param {number} imageWidth
 * @param {number} imageHeight
 * @param {number} [padding]
 * @returns {{ width: number, height: number } | null}
 */
export function computeShotFitSize(stageWidth, stageHeight, imageWidth, imageHeight, padding = 32) {
  const sw = Number(stageWidth);
  const sh = Number(stageHeight);
  const iw = Number(imageWidth);
  const ih = Number(imageHeight);
  if (!(sw > 0 && sh > 0 && iw > 0 && ih > 0)) return null;
  const availW = Math.max(80, sw - padding);
  const availH = Math.max(80, sh - padding);
  const ratio = Math.min(availW / iw, availH / ih);
  return {
    width: Math.max(1, Math.round(iw * ratio)),
    height: Math.max(1, Math.round(ih * ratio)),
  };
}

/**
 * 围绕指定屏幕指针坐标计算缩放后的画布平移量，保持指针下内容不漂移。
 * @param {{ zoom: number, panX: number, panY: number, nextZoom: number, clientX?: number, clientY?: number, rect?: { left: number, top: number, width: number, height: number } | null }} params
 * @returns {{ zoom: number, panX: number, panY: number }}
 */
export function computeZoomPanAroundPoint({ zoom, panX, panY, nextZoom, clientX, clientY, rect }) {
  const prevZoom = clamp(Number(zoom) || 1, CANVAS_ZOOM_MIN, CANVAS_ZOOM_MAX);
  const clampedNext = clamp(Number(nextZoom) || 1, CANVAS_ZOOM_MIN, CANVAS_ZOOM_MAX);
  const basePanX = Number(panX) || 0;
  const basePanY = Number(panY) || 0;
  if (!rect || !(rect.width > 0 && rect.height > 0) || !Number.isFinite(clientX) || !Number.isFinite(clientY)) {
    const ratio = clampedNext / prevZoom;
    return { zoom: clampedNext, panX: basePanX * ratio, panY: basePanY * ratio };
  }
  const cx = rect.left + rect.width / 2;
  const cy = rect.top + rect.height / 2;
  const ratio = clampedNext / prevZoom;
  return {
    zoom: clampedNext,
    panX: basePanX + (clientX - cx) * (1 - ratio),
    panY: basePanY + (clientY - cy) * (1 - ratio),
  };
}

/**
 * 将文档坐标系下的目标矩形投影到当前冻结画面的视口归一化坐标 [0, 1]；
 * 若目标完全超出当前滚动视口范围，返回 null（隐藏不绘制，避免跨滚动位置错位）。
 * @param {{ x: number, y: number, width: number, height: number }} docRect
 * @param {{ x?: number, y?: number } | null | undefined} currentScroll
 * @param {{ width?: number, height?: number } | null | undefined} currentViewport
 * @returns {{ rect: { x: number, y: number, width: number, height: number }, x: number, y: number } | null}
 */
export function computePinViewportPosition(docRect, currentScroll, currentViewport) {
  if (!docRect || !(currentViewport?.width > 0 && currentViewport?.height > 0)) return null;
  const sx = Number(currentScroll?.x) || 0;
  const sy = Number(currentScroll?.y) || 0;
  const vw = Number(currentViewport.width);
  const vh = Number(currentViewport.height);
  const rawLeft = (Number(docRect.x) - sx) / vw;
  const rawTop = (Number(docRect.y) - sy) / vh;
  const rawRight = (Number(docRect.x) + Number(docRect.width) - sx) / vw;
  const rawBottom = (Number(docRect.y) + Number(docRect.height) - sy) / vh;
  if (rawRight <= 0 || rawLeft >= 1 || rawBottom <= 0 || rawTop >= 1) {
    return null;
  }
  const rx = clamp(rawLeft, 0.01, 0.96);
  const ry = clamp(rawTop, 0.01, 0.96);
  const rightClamped = clamp(rawRight, rx + 0.015, 0.995);
  const bottomClamped = clamp(rawBottom, ry + 0.015, 0.995);
  const rw = Math.max(0.015, rightClamped - rx);
  const rh = Math.max(0.015, bottomClamped - ry);
  return {
    rect: { x: rx, y: ry, width: rw, height: rh },
    x: clamp(rx + rw * 0.5, 0.03, 0.96),
    y: clamp(ry, 0.04, 0.94),
  };
}

function isTextInputElement(node) {
  if (!node) return false;
  const tag = String(node.tagName || '').toUpperCase();
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (node.isContentEditable) return true;
  return false;
}

function hexToRgba(hex, alpha) {
  const clean = String(hex || '#AD6341').replace('#', '');
  const full = clean.length === 3 ? clean.split('').map((c) => c + c).join('') : clean;
  const num = Number.parseInt(full, 16);
  if (Number.isNaN(num)) return `rgba(173, 99, 65, ${alpha})`;
  const r = (num >> 16) & 255;
  const g = (num >> 8) & 255;
  const b = num & 255;
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

function makeMarkId() {
  return `mk-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

function formatCandidateTag(candidate) {
  if (!candidate) return '';
  const rawLabel = String(candidate.label || candidate.text || '页面目标').replace(/\s+/g, ' ').trim();
  const shortLabel = rawLabel.length > 26 ? `${rawLabel.slice(0, 26)}…` : rawLabel;
  const prefix = candidate.tag
    ? String(candidate.tag).toLowerCase()
    : candidate.role
      ? String(candidate.role).toLowerCase()
      : candidate.kind === 'text' ? 'text' : 'element';
  return `${prefix} · ${shortLabel}`;
}

function getMarkBounds(mark) {
  if (!mark) return null;
  if (mark.kind === 'ellipse' || mark.kind === 'highlight' || mark.kind === 'redact') {
    return {
      x: Math.min(mark.x, mark.x + mark.w),
      y: Math.min(mark.y, mark.y + mark.h),
      width: Math.max(0.004, Math.abs(mark.w)),
      height: Math.max(0.004, Math.abs(mark.h)),
    };
  }
  if (mark.kind === 'arrow') {
    const x1 = mark.x1;
    const y1 = mark.y1;
    const x2 = mark.x2;
    const y2 = mark.y2;
    const pad = 0.012;
    const minX = clamp(Math.min(x1, x2) - pad, 0, 0.99);
    const minY = clamp(Math.min(y1, y2) - pad, 0, 0.99);
    const maxX = clamp(Math.max(x1, x2) + pad, minX + 0.01, 1);
    const maxY = clamp(Math.max(y1, y2) + pad, minY + 0.01, 1);
    return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
  }
  if (mark.kind === 'pen') {
    const pts = mark.points || [];
    if (!pts.length) return null;
    let minX = pts[0].x;
    let maxX = pts[0].x;
    let minY = pts[0].y;
    let maxY = pts[0].y;
    for (const pt of pts) {
      if (pt.x < minX) minX = pt.x;
      if (pt.x > maxX) maxX = pt.x;
      if (pt.y < minY) minY = pt.y;
      if (pt.y > maxY) maxY = pt.y;
    }
    const pad = 0.008;
    const x = clamp(minX - pad, 0, 0.99);
    const y = clamp(minY - pad, 0, 0.99);
    return {
      x,
      y,
      width: clamp(maxX - minX + pad * 2, 0.016, 1 - x),
      height: clamp(maxY - minY + pad * 2, 0.016, 1 - y),
    };
  }
  if (mark.kind === 'text') {
    const text = String(mark.text || '');
    const approxCharW = 0.014;
    const width = clamp(Math.max(0.06, text.length * approxCharW + 0.024), 0.06, 0.8);
    const height = 0.044;
    const x = clamp(mark.x, 0, Math.max(0, 1 - width));
    const y = clamp(mark.y - height * 0.72, 0, Math.max(0, 1 - height));
    return { x, y, width, height };
  }
  return null;
}

function pointToSegmentDist(px, py, x1, y1, x2, y2) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  if (lenSq <= 1e-8) return Math.hypot(px - x1, py - y1);
  const t = clamp(((px - x1) * dx + (py - y1) * dy) / lenSq, 0, 1);
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

function hitTestMark(mark, nx, ny) {
  if (!mark) return false;
  if (mark.kind === 'arrow') {
    return pointToSegmentDist(nx, ny, mark.x1, mark.y1, mark.x2, mark.y2) <= 0.018;
  }
  if (mark.kind === 'pen') {
    const pts = mark.points || [];
    if (pts.length === 1) return Math.hypot(nx - pts[0].x, ny - pts[0].y) <= 0.018;
    for (let i = 1; i < pts.length; i++) {
      if (pointToSegmentDist(nx, ny, pts[i - 1].x, pts[i - 1].y, pts[i].x, pts[i].y) <= 0.018) return true;
    }
    return false;
  }
  const b = getMarkBounds(mark);
  if (!b) return false;
  return nx >= b.x - 0.008 && nx <= b.x + b.width + 0.008 && ny >= b.y - 0.008 && ny <= b.y + b.height + 0.008;
}

function translateMark(mark, dx, dy) {
  if (!mark) return;
  if (mark.kind === 'ellipse' || mark.kind === 'highlight' || mark.kind === 'redact') {
    const w = Math.abs(mark.w);
    const hVal = Math.abs(mark.h);
    mark.x = clamp(mark.x + dx, 0, Math.max(0, 1 - w));
    mark.y = clamp(mark.y + dy, 0, Math.max(0, 1 - hVal));
    mark.w = w;
    mark.h = hVal;
    return;
  }
  if (mark.kind === 'arrow') {
    const minX = Math.min(mark.x1, mark.x2);
    const maxX = Math.max(mark.x1, mark.x2);
    const minY = Math.min(mark.y1, mark.y2);
    const maxY = Math.max(mark.y1, mark.y2);
    const clampedDx = clamp(dx, -minX, 1 - maxX);
    const clampedDy = clamp(dy, -minY, 1 - maxY);
    mark.x1 += clampedDx;
    mark.x2 += clampedDx;
    mark.y1 += clampedDy;
    mark.y2 += clampedDy;
    return;
  }
  if (mark.kind === 'text') {
    mark.x = clamp(mark.x + dx, 0.01, 0.96);
    mark.y = clamp(mark.y + dy, 0.04, 0.98);
    return;
  }
  if (mark.kind === 'pen') {
    const pts = mark.points || [];
    if (!pts.length) return;
    let minX = pts[0].x;
    let maxX = pts[0].x;
    let minY = pts[0].y;
    let maxY = pts[0].y;
    for (const pt of pts) {
      if (pt.x < minX) minX = pt.x;
      if (pt.x > maxX) maxX = pt.x;
      if (pt.y < minY) minY = pt.y;
      if (pt.y > maxY) maxY = pt.y;
    }
    const clampedDx = clamp(dx, -minX, 1 - maxX);
    const clampedDy = clamp(dy, -minY, 1 - maxY);
    for (const pt of pts) {
      pt.x += clampedDx;
      pt.y += clampedDy;
    }
  }
}

function resizeRectByHandle(origRect, handle, dx, dy) {
  const minSize = 0.008;
  let left = origRect.x;
  let top = origRect.y;
  let right = origRect.x + origRect.width;
  let bottom = origRect.y + origRect.height;
  if (handle.includes('w')) left = clamp(origRect.x + dx, 0, right - minSize);
  if (handle.includes('e')) right = clamp(origRect.x + origRect.width + dx, left + minSize, 1);
  if (handle.includes('n')) top = clamp(origRect.y + dy, 0, bottom - minSize);
  if (handle.includes('s')) bottom = clamp(origRect.y + origRect.height + dy, top + minSize, 1);
  return { x: left, y: top, width: Math.max(minSize, right - left), height: Math.max(minSize, bottom - top) };
}

function drawMarkOnContext(ctx, mark, w, hVal) {
  if (!ctx || !mark || !w || !hVal) return;
  const color = mark.color || BRAND_SWATCHES[0].hex;
  const baseLine = Math.max(3, Math.round(w * 0.0032));
  ctx.save?.();
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = baseLine;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  if (mark.kind === 'pen') {
    const pts = mark.points || [];
    if (pts.length > 0) {
      ctx.beginPath();
      ctx.moveTo(pts[0].x * w, pts[0].y * hVal);
      if (pts.length === 1) {
        ctx.lineTo(pts[0].x * w + 0.5, pts[0].y * hVal + 0.5);
      } else {
        for (let i = 1; i < pts.length; i++) {
          ctx.lineTo(pts[i].x * w, pts[i].y * hVal);
        }
      }
      ctx.stroke();
    }
    ctx.restore?.();
    return;
  }

  if (mark.kind === 'ellipse') {
    const x = Math.min(mark.x, mark.x + mark.w) * w;
    const y = Math.min(mark.y, mark.y + mark.h) * hVal;
    const rw = Math.abs(mark.w) * w;
    const rh = Math.abs(mark.h) * hVal;
    ctx.beginPath();
    if (typeof ctx.ellipse === 'function') {
      ctx.ellipse(x + rw / 2, y + rh / 2, Math.max(1, rw / 2), Math.max(1, rh / 2), 0, 0, Math.PI * 2);
      ctx.stroke();
    } else if (typeof ctx.strokeRect === 'function') {
      ctx.strokeRect(x, y, rw, rh);
    } else {
      ctx.moveTo(x, y);
      ctx.lineTo(x + rw, y + rh);
      ctx.stroke();
    }
    ctx.restore?.();
    return;
  }

  if (mark.kind === 'arrow') {
    const x1 = mark.x1 * w;
    const y1 = mark.y1 * hVal;
    const x2 = mark.x2 * w;
    const y2 = mark.y2 * hVal;
    const angle = Math.atan2(y2 - y1, x2 - x1);
    const head = Math.max(14, w * 0.015);
    const shaftEndX = x2 - Math.cos(angle) * head * 0.65;
    const shaftEndY = y2 - Math.sin(angle) * head * 0.65;
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(shaftEndX, shaftEndY);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(x2, y2);
    ctx.lineTo(x2 - head * Math.cos(angle - 0.42), y2 - head * Math.sin(angle - 0.42));
    ctx.lineTo(x2 - head * Math.cos(angle + 0.42), y2 - head * Math.sin(angle + 0.42));
    ctx.closePath?.();
    if (typeof ctx.fill === 'function') ctx.fill();
    else ctx.stroke();
    ctx.restore?.();
    return;
  }

  if (mark.kind === 'highlight') {
    const x = Math.min(mark.x, mark.x + mark.w) * w;
    const y = Math.min(mark.y, mark.y + mark.h) * hVal;
    const rw = Math.abs(mark.w) * w;
    const rh = Math.abs(mark.h) * hVal;
    ctx.fillStyle = hexToRgba(color, 0.28);
    ctx.fillRect?.(x, y, rw, rh);
    ctx.strokeStyle = hexToRgba(color, 0.72);
    ctx.lineWidth = Math.max(1.5, baseLine * 0.55);
    ctx.strokeRect?.(x, y, rw, rh);
    ctx.restore?.();
    return;
  }

  if (mark.kind === 'redact') {
    const x = Math.min(mark.x, mark.x + mark.w) * w;
    const y = Math.min(mark.y, mark.y + mark.h) * hVal;
    const rw = Math.abs(mark.w) * w;
    const rh = Math.abs(mark.h) * hVal;
    ctx.fillStyle = '#192922';
    ctx.fillRect?.(x, y, rw, rh);
    if (typeof ctx.fillRect === 'function') {
      const cell = Math.max(8, Math.round(w * 0.009));
      ctx.fillStyle = 'rgba(255, 253, 248, 0.08)';
      for (let gx = x; gx < x + rw; gx += cell) {
        for (let gy = y; gy < y + rh; gy += cell) {
          if (((Math.floor((gx - x) / cell) + Math.floor((gy - y) / cell)) & 1) === 0) {
            ctx.fillRect(gx, gy, Math.min(cell, x + rw - gx), Math.min(cell, y + rh - gy));
          }
        }
      }
    }
    ctx.strokeStyle = 'rgba(255, 253, 248, 0.22)';
    ctx.lineWidth = 1.5;
    ctx.strokeRect?.(x, y, rw, rh);
    ctx.restore?.();
    return;
  }

  if (mark.kind === 'text') {
    const fontSize = Math.max(16, Math.round(w * (mark.fontSizeRatio || 0.02)));
    const x = mark.x * w;
    const y = mark.y * hVal;
    const text = String(mark.text || '').trim();
    if (text) {
      ctx.font = `600 ${fontSize}px -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif`;
      const measuredW = typeof ctx.measureText === 'function' ? ctx.measureText(text).width : text.length * fontSize * 0.65;
      const padX = Math.max(8, Math.round(fontSize * 0.45));
      const padY = Math.max(5, Math.round(fontSize * 0.28));
      const boxX = x - padX;
      const boxY = y - fontSize - padY * 0.4;
      const boxW = measuredW + padX * 2;
      const boxH = fontSize + padY * 2;
      ctx.fillStyle = 'rgba(255, 253, 248, 0.94)';
      ctx.fillRect?.(boxX, boxY, boxW, boxH);
      ctx.strokeStyle = color;
      ctx.lineWidth = Math.max(2, baseLine * 0.6);
      ctx.strokeRect?.(boxX, boxY, boxW, boxH);
      ctx.fillStyle = color;
      ctx.fillText?.(text, x, y);
    }
    ctx.restore?.();
  }
}

function drawRegionForExport(ctx, rect, w, hVal, color) {
  if (!ctx || !rect || !w || !hVal) return;
  const x = rect.x * w;
  const y = rect.y * hVal;
  const rw = rect.width * w;
  const rh = rect.height * hVal;
  ctx.save?.();
  ctx.fillStyle = hexToRgba(color || '#AD6341', 0.12);
  ctx.fillRect?.(x, y, rw, rh);
  ctx.strokeStyle = color || '#AD6341';
  ctx.lineWidth = Math.max(3, Math.round(w * 0.003));
  ctx.strokeRect?.(x, y, rw, rh);
  ctx.restore?.();
}

export async function mountAnnotate(root, params = {}, ctx = {}) {
  await window.stonemarkDesktop?.setProductSurface?.('workbench');
  if (!ctx.isCurrent?.()) return;

  const uiHost = document.querySelector?.('.c-ui') || null;
  uiHost?.classList?.add('c-annotate-focus');

  const snapshot = window.stonemarkViewBridge?.snapshot?.() || {};
  const reviewId = ctx.search?.get('relocate') || null;
  const requestedMode = ctx.search?.get('mode');
  const requestedDelayRaw = Number(ctx.search?.get('delay'));
  const requestedDelay = !reviewId && DELAY_OPTIONS.includes(requestedDelayRaw) ? requestedDelayRaw : null;

  let handoffStage = null;
  let preCapturedEditor = null;
  const rawHandoff = window.__stonemarkStageHandoff;
  if (rawHandoff && rawHandoff.direction === 'to-annotate') {
    delete window.__stonemarkStageHandoff;
    const fresh = Date.now() - (Number(rawHandoff.createdAt) || 0) < STAGE_HANDOFF_TTL_MS;
    const sameWorkspace = !rawHandoff.workspaceId || !snapshot.workspaceId || rawHandoff.workspaceId === snapshot.workspaceId;
    if (fresh && sameWorkspace) {
      if (rawHandoff.stage) handoffStage = rawHandoff.stage;
      if (rawHandoff.captured?.image?.dataUrl && !reviewId && !requestedDelay) {
        preCapturedEditor = rawHandoff.captured;
      } else if (rawHandoff.captured?.editorId) {
        void window.stonemarkDesktop?.endReview?.(rawHandoff.captured.editorId)?.catch?.(() => undefined);
      }
    } else if (rawHandoff.captured?.editorId) {
      void window.stonemarkDesktop?.endReview?.(rawHandoff.captured.editorId)?.catch?.(() => undefined);
    }
  }

  let activePageId = snapshot.preview?.pageId || handoffStage?.pageId || null;
  let activePagePath = normalizePagePath(snapshot.preview?.pagePath || handoffStage?.pagePath || null);
  let pageKey = makePageKey(snapshot.workspaceId, activePageId || activePagePath, reviewId);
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
  let adjustingPage = false;
  let toolBeforeAdjust = 'select';
  let modeBeforeAdjust = 'element';

  let mode = ['element', 'text', 'region', 'page'].includes(requestedMode) ? requestedMode : 'element';
  let activeTool = mode === 'region' ? 'region' : 'select';
  let activeColor = BRAND_SWATCHES[0].hex;
  let candidateQuery = '';
  let panelCollapsed = false;

  let canvasZoom = 1;
  let canvasPanX = 0;
  let canvasPanY = 0;
  let spacePanning = false;
  let canvasPanOp = null;
  let shotBaseSize = { width: 0, height: 0 };
  let adjustBarEl = null;

  let marks = [];
  let draftMark = null;
  let selectedMarkId = null;
  let undoStack = [];
  let redoStack = [];
  let vectorCanvas = null;
  let vectorCtx = null;

  let delaySeconds = requestedDelay || 2;
  let delayedTimer = null;
  let delayedInterval = null;
  let delayRemainingMs = 0;
  let delayTotalMs = 0;
  let countdownPill = null;
  let shutterTimer = null;

  let hoverCandidates = [];
  let hoverCycleIndex = 0;
  let hoveredCandidateId = null;
  let hoverSource = null;

  let viewportInfo = handoffStage?.viewport || null;
  let selectedHost = getDefaultAIHost();
  let selectedCandidate = retained.selection?.candidateId || null;
  let selection = retained.selection || null;
  let attachments = [];
  let delaySelectDropdown = null;
  let severityDropdown = null;
  let queueHostDropdown = null;

  let dragOp = null;
  let suppressNextClick = false;
  let textEditorNode = null;

  let currentDrafts = [];
  let pagePins = [];
  let activePinReviewId = null;
  let hoveredPinReviewId = null;
  const sessionPinMeta = new Map();

  const frame = h('div', { class: `c-annotate-view${preCapturedEditor ? ' c-stage-seamless' : ''}` });
  const header = h('header', { class: 'c-page-head c-workbench-head c-annotate-head' });
  const contextBar = h('div', { class: 'c-annotate-context', 'aria-label': '当前取证上下文' });
  const stage = h('section', { class: 'c-annotate-shot-stage' });
  const canvasFreezeImg = h('img', { class: 'c-canvas-freeze-frame', alt: '', 'aria-hidden': 'true', hidden: true });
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
  stage.append(shot, canvasFreezeImg);
  body.append(stage, footer);

  const pagePopoverCanvasOwner = Symbol('annotate-page-popover');
  const delaySelectCanvasOwner = Symbol('annotate-delay-select');
  const severitySelectCanvasOwner = Symbol('annotate-severity-select');
  const hostSelectCanvasOwner = Symbol('annotate-host-select');
  const frozenOverlayOwners = new Set();
  const overlayFreezeTokens = new Map();

  const hideCanvasFreezeFrame = () => {
    canvasFreezeImg.hidden = true;
    if (typeof canvasFreezeImg.removeAttribute === 'function') canvasFreezeImg.removeAttribute('src');
    else canvasFreezeImg.src = '';
  };

  const rectsOverlap = (a, b) => Boolean(
    a && b
    && a.width > 0 && a.height > 0
    && b.width > 0 && b.height > 0
    && a.left < b.right && a.right > b.left
    && a.top < b.bottom && a.bottom > b.top,
  );

  const releaseOverlayCanvasFreeze = (freezeOwner) => {
    overlayFreezeTokens.set(freezeOwner, (overlayFreezeTokens.get(freezeOwner) || 0) + 1);
    if (!frozenOverlayOwners.delete(freezeOwner)) return;
    const restorePromise = window.stonemarkReviewCanvas?.restore?.(freezeOwner);
    void Promise.resolve(restorePromise).catch(() => undefined).finally(() => {
      if (frozenOverlayOwners.size === 0) hideCanvasFreezeFrame();
    });
  };

  const syncOverlayCanvasFreeze = (freezeOwner, popoverRect) => {
    if (canvasOwned) {
      releaseOverlayCanvasFreeze(freezeOwner);
      return;
    }
    const slotRect = typeof shot.getBoundingClientRect === 'function' ? shot.getBoundingClientRect() : null;
    const overlapsCanvas = rectsOverlap(popoverRect, slotRect);
    if (!overlapsCanvas) {
      releaseOverlayCanvasFreeze(freezeOwner);
      return;
    }
    if (frozenOverlayOwners.has(freezeOwner)) return;
    const token = (overlayFreezeTokens.get(freezeOwner) || 0) + 1;
    overlayFreezeTokens.set(freezeOwner, token);
    const needSnapshot = frozenOverlayOwners.size === 0 && typeof window.stonemarkDesktop?.snapshotPreviewFrame === 'function';
    frozenOverlayOwners.add(freezeOwner);
    void (async () => {
      if (needSnapshot) {
        try {
          const snap = await window.stonemarkDesktop.snapshotPreviewFrame();
          if (overlayFreezeTokens.get(freezeOwner) !== token || !ctx.isCurrent?.()) return;
          if (snap?.dataUrl && snap?.bounds?.width > 0 && snap?.bounds?.height > 0) {
            const stageRect = typeof stage.getBoundingClientRect === 'function' ? stage.getBoundingClientRect() : null;
            const offsetX = stageRect && slotRect ? (slotRect.left - stageRect.left) : 0;
            const offsetY = stageRect && slotRect ? (slotRect.top - stageRect.top) : 0;
            canvasFreezeImg.style.left = `${offsetX + snap.bounds.x}px`;
            canvasFreezeImg.style.top = `${offsetY + snap.bounds.y}px`;
            canvasFreezeImg.style.width = `${snap.bounds.width}px`;
            canvasFreezeImg.style.height = `${snap.bounds.height}px`;
            canvasFreezeImg.src = snap.dataUrl;
            await canvasFreezeImg.decode?.().catch(() => undefined);
            if (overlayFreezeTokens.get(freezeOwner) !== token || !ctx.isCurrent?.()) return;
            canvasFreezeImg.hidden = false;
          }
        } catch { /* 截图不可用时仍继续挂起防原生画布裁切弹层 */ }
      }
      if (overlayFreezeTokens.get(freezeOwner) !== token || !ctx.isCurrent?.()) return;
      await window.stonemarkReviewCanvas?.suspend?.(freezeOwner);
      if (overlayFreezeTokens.get(freezeOwner) !== token || !ctx.isCurrent?.()) {
        void window.stonemarkReviewCanvas?.restore?.(freezeOwner);
        if (frozenOverlayOwners.size === 0) hideCanvasFreezeFrame();
      }
    })();
  };

  const panelToggleBtn = button(iconEl('panel-right'), {
    size: 'sm',
    class: 'c-icon-tool c-icon-tool-sm c-icon-tool-outlined c-annotate-panel-toggle c-wb-icon-btn',
    'data-tooltip': '收起右侧标注面板',
    'aria-label': '收起右侧标注面板',
    'aria-pressed': 'false',
    dataset: { panelToggle: '' },
    onClick: () => {
      panelCollapsed = !panelCollapsed;
      body.classList.toggle('c-panel-collapsed', panelCollapsed);
      const nextLabel = panelCollapsed ? '展开右侧标注面板' : '收起右侧标注面板';
      panelToggleBtn.setAttribute('data-tooltip', nextLabel);
      panelToggleBtn.setAttribute('aria-label', nextLabel);
      panelToggleBtn.setAttribute('aria-pressed', String(panelCollapsed));
      if (adjustingPage) {
        void window.stonemarkViewBridge?.flushCanvasBounds?.();
      } else {
        requestAnimationFrame(() => layoutAnnotateShot());
      }
    },
  });

  const modeActions = h('div', { class: 'c-wb-toolbar-actions' }, [
    contextBar,
    panelToggleBtn,
    h('div', { class: 'c-wb-modes c-annotate-modes', role: 'group', 'aria-label': '工作台模式' }, [
      button(iconEl('eye'), {
        class: 'c-icon-tool c-icon-tool-sm',
        'aria-label': '返回浏览模式',
        'aria-pressed': 'false',
        'data-tooltip': '返回浏览模式',
        'data-tooltip-kbd': 'V',
        dataset: { modeBrowse: '' },
        onClick: () => void exitAnnotate('/workbench'),
      }),
      button(iconEl('annotate'), {
        class: 'c-icon-tool c-icon-tool-sm c-on',
        'aria-label': '当前处于标注取证模式',
        'aria-pressed': 'true',
        'data-tooltip': '当前处于标注取证模式',
        dataset: { modeAnnotate: '' },
      }),
    ]),
  ]);

  const currentSnapshot = () => window.stonemarkViewBridge?.snapshot?.() || snapshot;

  const resolvePageIdByPath = (pagePath, snap = currentSnapshot()) => {
    const normalized = normalizePagePath(pagePath);
    if (!normalized) return null;
    const pages = snap?.index?.pages || [];
    const matched = pages.find((item) => normalizePagePath(item.path) === normalized);
    return matched?.pageId || null;
  };

  const resolveCurrentPageIdentity = (captured = editor, snap = currentSnapshot()) => {
    const ev = captured?.captureEvidence || null;
    const preview = snap?.preview || null;
    const evPath = normalizePagePath(ev?.path);
    const previewPath = normalizePagePath(preview?.pagePath);
    const routeUrl = normalizeRouteUrl(captured?.sourceUrl);

    if (ev && (ev.pageId || evPath)) {
      const matchedPageId = ev.pageId
        || resolvePageIdByPath(evPath, snap)
        || (evPath && previewPath && evPath === previewPath ? (preview?.pageId || null) : null);
      return {
        pageId: matchedPageId || null,
        pagePath: evPath || previewPath || null,
        routeUrl,
      };
    }

    const fallbackPath = previewPath || activePagePath || null;
    const fallbackPageId = preview?.pageId || resolvePageIdByPath(fallbackPath, snap) || activePageId || null;
    return {
      pageId: fallbackPageId,
      pagePath: fallbackPath,
      routeUrl,
    };
  };

  const workbenchNav = createWorkbenchNav({
    container: frame,
    getState: () => {
      const snap = currentSnapshot();
      const pageItems = snap.index?.pages?.filter((item) => item.status === 'present') || [];
      return {
        workspaceId: snap.workspaceId || '',
        index: snap.index || null,
        project: snap.project || null,
        pages: pageItems,
        activePageId: activePageId ?? (activePagePath ? (resolvePageIdByPath(activePagePath, snap) || '') : (snap.preview?.pageId || '')),
        disabled: saving || capturing || switching || exiting,
        emptyTabText: '当前页面',
      };
    },
    onBackProjects: () => void exitAnnotate('/projects'),
    onSelectPage: (targetPage) => void switchPage(targetPage),
    onBeforeOpenPopover: () => closeAllDropdowns(),
    onPopoverBoundsChange: (rect) => syncOverlayCanvasFreeze(pagePopoverCanvasOwner, rect),
    tabAriaLabel: '项目页面',
  });

  header.append(h('div', { class: 'c-wb-nav-row' }, [
    workbenchNav.breadcrumb,
    workbenchNav.navHistory,
    workbenchNav.tabsBar,
    modeActions,
  ]));
  frame.append(header, toolbar, body);
  root.replaceChildren(frame);

  const inputs = {};
  const setHint = (text) => {
    const hint = toolbar.querySelector('[data-hint]');
    if (hint) hint.textContent = text;
  };

  const syncAnnotateAdjustMode = (active, dragScroll) => {
    const payload = { active: Boolean(active), dragScroll: Boolean(active && dragScroll) };
    const fn = window.stonemarkViewBridge?.setAnnotateAdjustMode || window.stonemarkDesktop?.setAnnotateAdjustMode;
    if (typeof fn === 'function') {
      void Promise.resolve(fn(payload)).catch(() => undefined);
    }
  };

  const getHandButtonMeta = () => {
    const isLiveHand = adjustingPage;
    const isCanvasPan = !adjustingPage && activeTool === 'hand';
    const isZoomed = !adjustingPage && canvasZoom > 1.001;
    const label = isLiveHand
      ? '退出抓手浏览并冻结画面'
      : isCanvasPan
        ? '退出抓手平移'
        : isZoomed
          ? '抓手平移画布'
          : '抓手浏览（拖拽滚动或单击页面）';
    const kbd = isLiveHand ? 'Enter' : (isZoomed || isCanvasPan ? 'H / 空格' : 'H');
    return { isLiveHand, isCanvasPan, handOn: isLiveHand || isCanvasPan, label, kbd };
  };

  const isHandActive = () => !adjustingPage && Boolean(editor) && (activeTool === 'hand' || spacePanning);

  const clampCanvasPan = (px, py, zoomVal = canvasZoom) => {
    const stageW = Number(stage.clientWidth) || 0;
    const stageH = Number(stage.clientHeight) || 0;
    const baseW = Number(shotBaseSize.width) || 0;
    const baseH = Number(shotBaseSize.height) || 0;
    if (!(stageW > 0 && stageH > 0 && baseW > 0 && baseH > 0)) {
      return { x: Number(px) || 0, y: Number(py) || 0 };
    }
    const maxPanX = Math.max(0, (stageW + baseW * zoomVal) / 2 - 64);
    const maxPanY = Math.max(0, (stageH + baseH * zoomVal) / 2 - 64);
    return {
      x: clamp(Number(px) || 0, -maxPanX, maxPanX),
      y: clamp(Number(py) || 0, -maxPanY, maxPanY),
    };
  };

  const applyCanvasTransform = () => {
    if (adjustingPage || !editor) {
      shot.style.transform = '';
      stage.classList.remove('c-hand-mode', 'c-panning');
      shot.dataset.canvasZoom = '1';
      return;
    }
    const clamped = clampCanvasPan(canvasPanX, canvasPanY, canvasZoom);
    canvasPanX = clamped.x;
    canvasPanY = clamped.y;
    const isIdentity = Math.abs(canvasZoom - 1) < 0.001 && Math.abs(canvasPanX) < 0.5 && Math.abs(canvasPanY) < 0.5;
    shot.style.transform = isIdentity
      ? ''
      : `translate(${Math.round(canvasPanX)}px, ${Math.round(canvasPanY)}px) scale(${Number(canvasZoom.toFixed(4))})`;
    shot.dataset.canvasZoom = String(Number(canvasZoom.toFixed(2)));
    stage.classList.toggle('c-hand-mode', isHandActive());
    stage.classList.toggle('c-panning', Boolean(canvasPanOp));

    const pct = `${Math.round(canvasZoom * 100)}%`;
    const zoomOutBtn = toolbar.querySelector('[data-canvas-zoom-out]');
    const zoomInBtn = toolbar.querySelector('[data-canvas-zoom-in]');
    const zoomResetBtn = toolbar.querySelector('[data-canvas-zoom-reset]');
    if (zoomOutBtn) {
      zoomOutBtn.disabled = canvasZoom <= CANVAS_ZOOM_MIN + 0.001;
      zoomOutBtn.setAttribute('data-tooltip', `缩小画布（当前 ${pct}）`);
    }
    if (zoomInBtn) {
      zoomInBtn.disabled = canvasZoom >= CANVAS_ZOOM_MAX - 0.001;
      zoomInBtn.setAttribute('data-tooltip', `放大画布（当前 ${pct}）`);
    }
    if (zoomResetBtn) {
      zoomResetBtn.disabled = isIdentity;
      zoomResetBtn.setAttribute('data-tooltip', `重置画布适配（当前 ${pct}）`);
      zoomResetBtn.classList.toggle('c-on', !isIdentity);
    }
    const handBtn = toolbar.querySelector('[data-canvas-hand]');
    if (handBtn) {
      const handMeta = getHandButtonMeta();
      handBtn.setAttribute('data-tooltip', handMeta.label);
      handBtn.setAttribute('data-tooltip-kbd', handMeta.kbd);
      handBtn.setAttribute('aria-label', handMeta.label);
      handBtn.setAttribute('aria-pressed', String(handMeta.handOn));
      handBtn.classList.toggle('c-on', handMeta.handOn);
    }
  };

  const resetCanvasTransform = (announce = false) => {
    const wasCanvasHand = !adjustingPage && activeTool === 'hand';
    canvasZoom = 1;
    canvasPanX = 0;
    canvasPanY = 0;
    canvasPanOp = null;
    if (wasCanvasHand) activeTool = 'select';
    applyCanvasTransform();
    if (wasCanvasHand) renderToolbar();
    if (announce) setHint('画布已重置为 100% 适配居中。');
  };

  const setCanvasZoom = (nextZoom, { clientX, clientY, announce = false } = {}) => {
    if (!editor || adjustingPage) return;
    const rect = typeof shot.getBoundingClientRect === 'function' ? shot.getBoundingClientRect() : null;
    const res = computeZoomPanAroundPoint({
      zoom: canvasZoom,
      panX: canvasPanX,
      panY: canvasPanY,
      nextZoom,
      clientX,
      clientY,
      rect,
    });
    canvasZoom = res.zoom;
    canvasPanX = res.panX;
    canvasPanY = res.panY;
    applyCanvasTransform();
    if (announce) setHint(`画布缩放：${Math.round(canvasZoom * 100)}%`);
  };

  const layoutAnnotateShot = () => {
    if (adjustingPage) {
      shot.style.width = '';
      shot.style.height = '';
      shot.style.aspectRatio = '';
      shotBaseSize = { width: 0, height: 0 };
      applyCanvasTransform();
      return;
    }
    const iw = Number(editor?.image?.width) || Number(editor?.captureEvidence?.viewport?.width) || 0;
    const ih = Number(editor?.image?.height) || Number(editor?.captureEvidence?.viewport?.height) || 0;
    if (!(iw > 0 && ih > 0)) {
      shot.style.width = '';
      shot.style.height = '';
      shot.style.aspectRatio = '';
      shotBaseSize = { width: 0, height: 0 };
      applyCanvasTransform();
      return;
    }
    shot.style.aspectRatio = `${iw} / ${ih}`;
    const fitted = computeShotFitSize(stage.clientWidth, stage.clientHeight, iw, ih, 32);
    if (fitted) {
      shot.style.width = `${fitted.width}px`;
      shot.style.height = `${fitted.height}px`;
      shotBaseSize = fitted;
    } else {
      shot.style.width = '';
      shot.style.height = '';
      shotBaseSize = { width: 0, height: 0 };
    }
    applyCanvasTransform();
  };

  const centerCanvasOnNormPoint = (nx, ny) => {
    if (!editor || adjustingPage || canvasZoom <= 1.01) return;
    const baseW = shotBaseSize.width || Number(shot.getBoundingClientRect?.().width) / Math.max(0.01, canvasZoom) || 0;
    const baseH = shotBaseSize.height || Number(shot.getBoundingClientRect?.().height) / Math.max(0.01, canvasZoom) || 0;
    if (!(baseW > 0 && baseH > 0)) return;
    canvasPanX = (0.5 - nx) * baseW * canvasZoom;
    canvasPanY = (0.5 - ny) * baseH * canvasZoom;
    applyCanvasTransform();
  };

  const updateRetained = () => {
    const fields = {
      expected: inputs.expected?.value ?? retained.fields.expected ?? '',
      actual: inputs.actual?.value ?? retained.fields.actual ?? '',
      severity: inputs.severity?.value ?? retained.fields.severity ?? 'normal',
      reproduction: inputs.reproduction?.value ?? retained.fields.reproduction ?? '',
    };
    retained.fields = fields;
    retained.selection = cloneSelection(selection);
    if (hasDraftContent(fields, selection)) retainedDrafts.set(pageKey, { fields: { ...fields }, selection: cloneSelection(selection) });
    else retainedDrafts.delete(pageKey);
  };

  const renderContextBadges = () => {
    contextBar.replaceChildren();
    const snap = currentSnapshot();
    const preview = snap.preview || {};
    const revId = editor?.captureEvidence?.revisionId || preview.revisionId || snap.history?.latestRevisionId || '';
    const isBaseline = Boolean(revId && snap.history?.baseline?.revisionId === revId);
    const scenarios = snap.index?.project?.scenarios || snap.index?.scenarios || [];
    const sceneText = scenarioLabel(editor?.captureEvidence?.scenarioId ?? preview, scenarios);
    const vp = editor?.captureEvidence?.viewport || viewportInfo || null;
    const vpW = vp?.width || editor?.image?.width || 0;
    const vpH = vp?.height || editor?.image?.height || 0;
    const vpModeName = viewportInfo?.mode === 'mobile' ? '手机' : viewportInfo?.mode === 'custom' ? '自定义' : '桌面';
    const vpIcon = viewportInfo?.mode === 'mobile' || (vpW > 0 && vpW <= 480)
      ? 'smartphone'
      : (vpW === 768 && vpH === 1024)
        ? 'tablet'
        : (vpW === 1280 && vpH === 800)
          ? 'laptop'
          : 'monitor';
    const vpText = vpW && vpH ? `${vpModeName} ${Math.round(vpW)}×${Math.round(vpH)}` : '';

    if (revId) {
      const revShortLabel = formatRevisionLabel(revId, { isBaseline, short: true });
      const revFullLabel = formatRevisionLabel(revId, { isBaseline });
      contextBar.append(h('span', {
        class: 'c-annotate-ctx-badge c-ctx-rev',
        'data-tooltip': `当前版本：${revFullLabel}`,
        dataset: { ctxRev: revId },
      }, [
        iconEl('clock', 'c-ctx-icon'),
        h('span', { class: 'c-ctx-text', text: revShortLabel }),
      ]));
    }
    if (sceneText) {
      contextBar.append(h('span', {
        class: 'c-annotate-ctx-badge c-ctx-scene',
        'data-tooltip': `当前场景：${sceneText}`,
        dataset: { ctxScene: sceneText },
      }, [
        iconEl('layers', 'c-ctx-icon'),
        h('span', { class: 'c-ctx-text', text: sceneText }),
      ]));
    }
    if (vpText) {
      contextBar.append(h('span', {
        class: 'c-annotate-ctx-badge c-ctx-vp',
        'data-tooltip': `当前视口：${vpText}`,
        dataset: { ctxViewport: vpText },
      }, [
        iconEl(vpIcon, 'c-ctx-icon'),
        h('span', { class: 'c-ctx-text', text: vpText }),
      ]));
    }
  };

  const captureHistoryState = () => ({
    marks: cloneMarks(marks),
    selection: cloneSelection(selection),
    selectedCandidate,
    selectedMarkId,
  });

  const pushHistory = (prevSnapshot = captureHistoryState()) => {
    undoStack.push(prevSnapshot);
    if (undoStack.length > MAX_HISTORY) undoStack.shift();
    redoStack = [];
  };

  const applyHistoryState = (state) => {
    const prevSelKey = JSON.stringify(selection);
    marks = cloneMarks(state.marks);
    selection = cloneSelection(state.selection);
    selectedCandidate = state.selectedCandidate || null;
    selectedMarkId = state.selectedMarkId || null;
    if (selectedMarkId && !marks.some((m) => m.id === selectedMarkId)) selectedMarkId = null;
    updateRetained();
    renderVectorCanvas();
    drawSelection();
    renderToolbar();
    if (JSON.stringify(selection) !== prevSelKey) renderEditor();
    syncCandidateSelectionUI();
  };

  const undoAction = () => {
    if (!undoStack.length || !editor) return false;
    redoStack.push(captureHistoryState());
    const prev = undoStack.pop();
    applyHistoryState(prev);
    setHint('已撤销上一步批注。');
    return true;
  };

  const redoAction = () => {
    if (!redoStack.length || !editor) return false;
    undoStack.push(captureHistoryState());
    const next = redoStack.pop();
    applyHistoryState(next);
    setHint('已重做批注。');
    return true;
  };

  const closeInlineTextEditor = (commit = false) => {
    if (!textEditorNode) return;
    const { box, input, normPt, editMarkId } = textEditorNode;
    const text = String(input.value || '').trim();
    textEditorNode = null;
    box.remove();
    if (commit && text) {
      pushHistory();
      if (editMarkId) {
        const target = marks.find((m) => m.id === editMarkId);
        if (target) target.text = text;
        selectedMarkId = editMarkId;
      } else {
        const created = { id: makeMarkId(), kind: 'text', color: activeColor, x: normPt.x, y: normPt.y, text, fontSizeRatio: 0.02 };
        marks.push(created);
        selectedMarkId = created.id;
        if (!selection) { selection = { kind: 'page' }; updateRetained(); renderEditor(); }
      }
      renderVectorCanvas();
      drawSelection();
      renderToolbar();
      setHint('已添加文字批注，可拖拽位置或按 Delete 删除。');
    }
  };

  const openInlineTextEditor = (normPt, existingMark = null) => {
    closeInlineTextEditor(true);
    const input = h('input', {
      type: 'text',
      class: 'c-annotate-text-input',
      placeholder: '输入文字批注，回车确认…',
      'aria-label': '文字批注内容',
      value: existingMark?.text || '',
    });
    const box = h('div', {
      class: 'c-annotate-text-editor',
      style: {
        left: `${clamp(normPt.x * 100, 2, 76)}%`,
        top: `${clamp(normPt.y * 100, 4, 88)}%`,
      },
    }, [input]);
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        event.stopPropagation();
        closeInlineTextEditor(true);
      } else if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        closeInlineTextEditor(false);
      }
    });
    input.addEventListener('blur', () => {
      closeInlineTextEditor(true);
    });
    box.addEventListener('pointerdown', (event) => event.stopPropagation());
    box.addEventListener('click', (event) => event.stopPropagation());
    shot.append(box);
    textEditorNode = { box, input, normPt, editMarkId: existingMark?.id || null };
    input.focus();
  };

  const renderVectorCanvas = () => {
    if (!vectorCanvas || !vectorCtx) return;
    vectorCtx.clearRect(0, 0, vectorCanvas.width, vectorCanvas.height);
    for (const mark of marks) {
      drawMarkOnContext(vectorCtx, mark, vectorCanvas.width, vectorCanvas.height);
    }
    if (draftMark) {
      drawMarkOnContext(vectorCtx, draftMark, vectorCanvas.width, vectorCanvas.height);
    }
  };

  const mountVectorLayer = () => {
    shot.querySelector('.c-annotate-brush')?.remove();
    vectorCanvas = null;
    vectorCtx = null;
    if (!editor?.image?.width || !editor?.image?.height) return;
    vectorCanvas = document.createElement('canvas');
    vectorCanvas.className = `c-annotate-brush${activeTool !== 'select' && activeTool !== 'hand' ? ' c-active' : ''}`;
    vectorCanvas.width = editor.image.width;
    vectorCanvas.height = editor.image.height;
    vectorCtx = vectorCanvas.getContext('2d');
    shot.append(vectorCanvas);
    renderVectorCanvas();
  };

  const clearMarks = (announce = true) => {
    closeInlineTextEditor(false);
    if (marks.length && announce) pushHistory();
    marks = [];
    draftMark = null;
    selectedMarkId = null;
    if (vectorCanvas && vectorCtx) vectorCtx.clearRect(0, 0, vectorCanvas.width, vectorCanvas.height);
    drawSelection();
    if (announce) {
      renderToolbar();
      setHint('已清除全部矢量批注。');
    }
  };

  const buildAnnotatedImage = async () => {
    const hasRegionOverlay = Boolean(selection?.kind === 'region' && selection.rect);
    if ((!marks.length && !hasRegionOverlay) || !vectorCanvas || !editor?.image?.dataUrl) return undefined;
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
    if (hasRegionOverlay) {
      drawRegionForExport(ctx2d, selection.rect, merged.width, merged.height, activeColor);
    }
    if (marks.length) {
      renderVectorCanvas();
      ctx2d.drawImage(vectorCanvas, 0, 0, merged.width, merged.height);
    }
    return merged.toDataURL('image/png');
  };

  const syncCandidateSelectionUI = () => {
    candidateHost.querySelectorAll('[data-candidate]').forEach((node) => {
      const selected = Boolean(selectedCandidate && node.dataset.candidate === selectedCandidate);
      node.classList.toggle('c-on', selected);
      node.setAttribute('aria-selected', String(selected));
    });
  };

  const syncCandidateHoverUI = () => {
    candidateHost.querySelectorAll('[data-candidate]').forEach((node) => {
      node.classList.toggle('c-hover-sync', Boolean(hoveredCandidateId && node.dataset.candidate === hoveredCandidateId));
    });
  };

  const renderHoverOverlay = () => {
    shot.querySelectorAll('.c-annotate-hover-box').forEach((node) => node.remove());
    syncCandidateHoverUI();
    if (!editor || !hoveredCandidateId || dragOp) return;
    const candidate = editor.candidates?.find((item) => item.id === hoveredCandidateId);
    if (!candidate?.rect) return;
    const rect = candidate.rect;
    const flipBottom = rect.y < 0.085;
    const tagChildren = [h('span', { text: formatCandidateTag(candidate) })];
    if (hoverSource === 'canvas' && hoverCandidates.length > 1) {
      tagChildren.push(h('span', {
        class: 'c-annotate-hover-cycle',
        text: `${hoverCycleIndex + 1}/${hoverCandidates.length} · Tab 切换`,
      }));
    }
    const hoverBox = h('div', {
      class: 'c-annotate-hover-box',
      dataset: { hoverCandidate: candidate.id },
      style: {
        left: `${rect.x * 100}%`,
        top: `${rect.y * 100}%`,
        width: `${rect.width * 100}%`,
        height: `${rect.height * 100}%`,
      },
      'aria-hidden': 'true',
    }, [
      h('div', { class: `c-annotate-hover-tag${flipBottom ? ' c-flip-bottom' : ''}` }, tagChildren),
    ]);
    shot.append(hoverBox);
  };

  const clearHover = (onlySource = null) => {
    if (onlySource && hoverSource !== onlySource) return;
    hoverCandidates = [];
    hoverCycleIndex = 0;
    hoveredCandidateId = null;
    hoverSource = null;
    renderHoverOverlay();
  };

  const makeHandles = (type, id = null) => {
    const handles = type === 'arrow'
      ? ['start', 'end']
      : ['nw', 'ne', 'sw', 'se'];
    return handles.map((pos) => h('span', {
      class: `c-resize-handle c-handle-${pos}`,
      dataset: { handle: pos, editType: type, ...(id ? { editId: id } : {}) },
      'aria-hidden': 'true',
    }));
  };

  const drawSelection = () => {
    shot.querySelectorAll('.c-selection-outline').forEach((node) => node.remove());
    shot.querySelectorAll('.c-vector-selection-box').forEach((node) => node.remove());

    const candidate = editor?.candidates?.find((item) => item.id === selectedCandidate);
    const regionRect = selection?.kind === 'region' ? selection.rect : null;
    const rect = regionRect || candidate?.rect;
    if (rect) {
      const editable = Boolean(regionRect && (activeTool === 'select' || activeTool === 'region'));
      const outline = h('div', {
        class: `c-selection-outline${editable ? ' c-editable' : ''}`,
        dataset: editable ? { editType: 'region' } : {},
        style: {
          left: `${rect.x * 100}%`,
          top: `${rect.y * 100}%`,
          width: `${rect.width * 100}%`,
          height: `${rect.height * 100}%`,
        },
        'aria-hidden': 'true',
      }, editable ? makeHandles('region') : []);
      shot.append(outline);
    }

    if (selectedMarkId) {
      const mark = marks.find((m) => m.id === selectedMarkId);
      const b = getMarkBounds(mark);
      if (mark && b) {
        if (mark.kind === 'arrow') {
          const box = h('div', {
            class: 'c-vector-selection-box c-vector-arrow-box',
            dataset: { editType: 'mark', editId: mark.id },
            style: {
              left: `${b.x * 100}%`,
              top: `${b.y * 100}%`,
              width: `${b.width * 100}%`,
              height: `${b.height * 100}%`,
            },
            'aria-hidden': 'true',
          }, [
            h('span', {
              class: 'c-resize-handle c-handle-start',
              dataset: { handle: 'start', editType: 'mark', editId: mark.id },
              style: {
                left: `${((mark.x1 - b.x) / Math.max(0.001, b.width)) * 100}%`,
                top: `${((mark.y1 - b.y) / Math.max(0.001, b.height)) * 100}%`,
              },
            }),
            h('span', {
              class: 'c-resize-handle c-handle-end',
              dataset: { handle: 'end', editType: 'mark', editId: mark.id },
              style: {
                left: `${((mark.x2 - b.x) / Math.max(0.001, b.width)) * 100}%`,
                top: `${((mark.y2 - b.y) / Math.max(0.001, b.height)) * 100}%`,
              },
            }),
          ]);
          shot.append(box);
        } else {
          const resizable = mark.kind !== 'text';
          const box = h('div', {
            class: 'c-vector-selection-box',
            dataset: { editType: 'mark', editId: mark.id },
            style: {
              left: `${b.x * 100}%`,
              top: `${b.y * 100}%`,
              width: `${b.width * 100}%`,
              height: `${b.height * 100}%`,
            },
            'aria-hidden': 'true',
          }, resizable ? makeHandles('mark', mark.id) : []);
          shot.append(box);
        }
      }
    }
  };

  const resolveIssuePinPosition = (item, fallbackIndex) => {
    const curIdentity = resolveCurrentPageIdentity();
    const curViewport = editor?.captureEvidence?.viewport || null;
    const curScroll = editor?.captureEvidence?.scroll || { x: 0, y: 0 };

    const cached = sessionPinMeta.get(item.reviewId);
    if (cached) {
      if (!matchesPinPageIdentity(cached, curIdentity)) return null;
      if ((cached.targetKind === 'element' || cached.targetKind === 'text') && (cached.stonemarkId || cached.targetName) && editor?.candidates?.length) {
        const matched = findMatchingCandidate(editor.candidates, {
          kind: cached.targetKind,
          stonemarkId: cached.stonemarkId,
          name: cached.targetName,
          scope: cached.targetScope,
        });
        if (matched?.rect) {
          return {
            rect: matched.rect,
            x: clamp(matched.rect.x + matched.rect.width * 0.5, 0.03, 0.96),
            y: clamp(matched.rect.y, 0.04, 0.94),
            label: cached.label || matched.label || '页面目标',
          };
        }
        return null;
      }
      if (cached.isPage) {
        return {
          rect: cached.rect,
          x: clamp(cached.rect.x + cached.rect.width * 0.5, 0.03, 0.96),
          y: clamp(cached.rect.y, 0.04, 0.94),
          label: cached.label || '整页',
        };
      }
      if (cached.docRect && curViewport?.width > 0 && curViewport?.height > 0) {
        const projected = computePinViewportPosition(cached.docRect, curScroll, curViewport);
        if (!projected) return null;
        return { ...projected, label: cached.label || '已标注目标' };
      }
      const sameScroll = !cached.scroll
        || (Math.abs((cached.scroll.x || 0) - (curScroll.x || 0)) < 2
          && Math.abs((cached.scroll.y || 0) - (curScroll.y || 0)) < 2);
      if (!sameScroll) return null;
      return {
        rect: cached.rect,
        x: clamp(cached.rect.x + cached.rect.width * 0.5, 0.03, 0.96),
        y: clamp(cached.rect.y, 0.04, 0.94),
        label: cached.label || '已标注目标',
      };
    }

    const evidence = item.draft?.relocation?.target ? item.draft.relocation : item.draft?.evidence;
    if (evidence) {
      const evIdentity = {
        pageId: evidence.pageId || null,
        pagePath: evidence.path || null,
        routeUrl: null,
      };
      if (!matchesPinPageIdentity(evIdentity, curIdentity)) return null;

      const target = evidence.target;
      if (target) {
        const isDomTarget = (target.kind === 'element' || target.kind === 'text') && Boolean(target.stonemarkId || target.name);
        if (editor?.candidates?.length && (target.stonemarkId || target.name)) {
          const matched = findMatchingCandidate(editor.candidates, target);
          if (matched?.rect) {
            return {
              rect: matched.rect,
              x: clamp(matched.rect.x + matched.rect.width * 0.5, 0.03, 0.96),
              y: clamp(matched.rect.y, 0.04, 0.94),
              label: target.name || matched.label || '页面目标',
            };
          }
          const sameRevision = !evidence.revisionId
            || !editor?.captureEvidence?.revisionId
            || evidence.revisionId === editor.captureEvidence.revisionId;
          if (isDomTarget && sameRevision) {
            return null;
          }
        }
        const vp = curViewport || item.draft?.evidence?.viewport;
        if (target.rect && vp?.width > 0 && vp?.height > 0) {
          const projected = computePinViewportPosition(target.rect, curScroll, vp);
          if (!projected) return null;
          return {
            ...projected,
            label: target.name || target.text || (target.kind === 'region' ? '框选区域' : '已标注目标'),
          };
        }
        if (target.kind === 'page' || target.kind === 'screenshot') {
          const x = clamp(0.08 + (fallbackIndex % 6) * 0.06, 0.05, 0.92);
          const y = clamp(0.08 + Math.floor(fallbackIndex / 6) * 0.08, 0.06, 0.9);
          return { rect: { x: 0.01, y: 0.01, width: 0.98, height: 0.98 }, x, y, label: '整页' };
        }
      }
    }
    return null;
  };

  const syncIssueRowHighlight = () => {
    queueListHost.querySelectorAll('.c-annotate-issue').forEach((row) => {
      const located = Boolean(activePinReviewId && row.dataset.reviewId === activePinReviewId);
      row.classList.toggle('c-is-located', located);
      if (located) row.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' });
    });
  };

  const renderPins = () => {
    shot.querySelectorAll('.c-annotate-pins-layer').forEach((node) => node.remove());
    shot.querySelectorAll('.c-annotate-pin-region').forEach((node) => node.remove());
    pagePins = [];
    if (!editor || !currentDrafts.length) return;

    let pinNum = 0;
    for (const item of currentDrafts) {
      const pos = resolveIssuePinPosition(item, pinNum);
      if (!pos) continue;
      pinNum += 1;
      pagePins.push({ num: pinNum, item, ...pos });
    }

    if (!pagePins.length) return;

    const activePin = pagePins.find((p) => p.item.reviewId === activePinReviewId) || null;
    if (activePin?.rect) {
      shot.append(h('div', {
        class: 'c-annotate-pin-region',
        dataset: { pinRegion: activePin.item.reviewId },
        style: {
          left: `${activePin.rect.x * 100}%`,
          top: `${activePin.rect.y * 100}%`,
          width: `${activePin.rect.width * 100}%`,
          height: `${activePin.rect.height * 100}%`,
        },
        'aria-hidden': 'true',
      }));
    }

    const layer = h('div', { class: 'c-annotate-pins-layer', 'aria-label': '已保存问题图钉' });
    for (const pin of pagePins) {
      const isActive = pin.item.reviewId === activePinReviewId;
      const showPopover = isActive || pin.item.reviewId === hoveredPinReviewId;
      const flipLeft = pin.x > 0.72;
      const flipBottom = pin.y < 0.22;

      const pinBtn = button(String(pin.num), {
        class: `c-annotate-pin${isActive ? ' c-active c-pulse' : ''}`,
        'data-tooltip': `#${pin.num} ${pin.item.draft?.fields?.expected || '未命名问题'}`,
        'aria-label': `问题 ${pin.num}：${pin.item.draft?.fields?.expected || '未命名问题'}`,
        dataset: { pinReviewId: pin.item.reviewId },
        style: { left: `${pin.x * 100}%`, top: `${pin.y * 100}%` },
        onClick: (event) => {
          event.stopPropagation();
          activePinReviewId = activePinReviewId === pin.item.reviewId ? null : pin.item.reviewId;
          renderPins();
          syncIssueRowHighlight();
          if (activePinReviewId) {
            setHint(`已定位问题 #${pin.num}：${pin.item.draft?.fields?.expected || '未命名问题'}`);
          }
        },
      });
      pinBtn.addEventListener('pointerdown', (event) => event.stopPropagation());
      pinBtn.addEventListener('mouseenter', () => {
        if (hoveredPinReviewId !== pin.item.reviewId) {
          hoveredPinReviewId = pin.item.reviewId;
          renderPins();
        }
      });
      pinBtn.addEventListener('mouseleave', () => {
        if (hoveredPinReviewId === pin.item.reviewId) {
          hoveredPinReviewId = null;
          renderPins();
        }
      });
      layer.append(pinBtn);

      if (showPopover) {
        const sev = pin.item.draft?.fields?.severity || 'normal';
        const pop = h('div', {
          class: `c-annotate-pin-popover${flipLeft ? ' c-flip-left' : ''}${flipBottom ? ' c-flip-bottom' : ''}`,
          style: { left: `${pin.x * 100}%`, top: `${pin.y * 100}%` },
          role: 'tooltip',
        }, [
          h('div', { class: 'c-pin-pop-title', text: `#${pin.num} ${pin.item.draft?.fields?.expected || '未命名问题'}` }),
          h('div', { class: 'c-pin-pop-meta', text: `${statusText[pin.item.status] || '待处理'} · ${SEVERITY_LABELS[sev] || '普通'} · ${pin.label}` }),
        ]);
        layer.append(pop);
      }
    }
    shot.append(layer);
  };

  const syncQueuePinBadges = () => {
    const pinMap = new Map(pagePins.map((p) => [p.item.reviewId, p.num]));
    queueListHost.querySelectorAll('.c-annotate-issue').forEach((row) => {
      const rid = row.dataset.reviewId;
      const pinNum = rid ? pinMap.get(rid) : null;
      const existingBadge = row.querySelector('.c-annotate-issue-num');
      if (pinNum) {
        if (existingBadge) {
          existingBadge.textContent = String(pinNum);
          existingBadge.setAttribute('data-tooltip', `画布图钉 #${pinNum}`);
        } else {
          row.prepend(h('span', { class: 'c-annotate-issue-num', text: String(pinNum), 'data-tooltip': `画布图钉 #${pinNum}` }));
        }
      } else if (existingBadge) {
        existingBadge.remove();
      }
      const locateBtn = row.querySelector('[data-locate-issue]');
      if (locateBtn) {
        locateBtn.setAttribute('data-tooltip', pinNum ? `定位画布图钉 #${pinNum}` : '定位问题位置');
      }
    });
  };

  const locateIssueOnCanvas = async (item) => {
    if (adjustingPage || saving || capturing || switching || exiting) return;
    const pin = pagePins.find((p) => p.item.reviewId === item.reviewId);
    if (pin) {
      activePinReviewId = item.reviewId;
      hoveredPinReviewId = null;
      renderPins();
      syncIssueRowHighlight();
      centerCanvasOnNormPoint(pin.x, pin.y);
      setHint(`已定位问题 #${pin.num}：${item.draft?.fields?.expected || '未命名问题'}`);
      return;
    }
    const targetPageId = item.draft?.relocation?.pageId || item.draft?.evidence?.pageId || null;
    const targetPath = normalizePagePath(item.draft?.relocation?.path || item.draft?.evidence?.path || null);
    const snap = currentSnapshot();
    const curIdentity = resolveCurrentPageIdentity();
    const curPageId = curIdentity.pageId;
    const curPagePath = curIdentity.pagePath;
    const pages = snap.index?.pages || [];
    const targetPage = (targetPageId && targetPageId !== curPageId)
      ? pages.find((p) => p.pageId === targetPageId)
      : (targetPath && curPagePath && targetPath !== curPagePath)
        ? pages.find((p) => normalizePagePath(p.path) === targetPath)
        : null;
    if (targetPage) {
      activePinReviewId = item.reviewId;
      await switchPage(targetPage);
      renderPins();
      syncQueuePinBadges();
      syncIssueRowHighlight();
      return;
    }

    const isSamePage = Boolean(
      (targetPageId && curPageId && targetPageId === curPageId)
      || (!targetPageId && targetPath && curPagePath && targetPath === curPagePath),
    );
    const evTarget = item.draft?.relocation?.target || item.draft?.evidence?.target || null;
    const evScroll = item.draft?.evidence?.scroll || null;
    const hasDomLocator = Boolean(evTarget?.stonemarkId || evTarget?.name || evTarget?.text);

    if (isSamePage && hasDomLocator && window.stonemarkDesktop?.locateReviewDraft) {
      try {
        updateRetained();
        await releaseActiveEditor();
        shot.replaceChildren();
        if (canvasOwned) {
          canvasOwned = false;
          await window.stonemarkReviewCanvas?.restore?.(owner).catch(() => undefined);
        }
        await window.stonemarkViewBridge?.bindCanvas?.(shot);
        await window.stonemarkViewBridge?.flushCanvasBounds?.();
        const res = await window.stonemarkDesktop.locateReviewDraft(item.reviewId);
        activePinReviewId = item.reviewId;
        if (ctx.isCurrent?.()) await startCapture({ shutterFlash: res?.status === 'matched' });
        if (res?.status === 'matched') {
          setHint(`已自动滚动并定位到问题：${item.draft?.fields?.expected || '未命名问题'}`);
        } else {
          setHint('该问题位于当前页面其他滚动区域，可点击工具栏抓手（H）滚动查看。');
        }
        return;
      } catch {
        if (ctx.isCurrent?.() && !editor) await startCapture();
        setHint('暂时无法自动滚动定位，可点击工具栏抓手（H）手动滚动至目标区域。');
        return;
      }
    }

    if (isSamePage) {
      const scrollHint = evScroll && (Number(evScroll.x) > 0 || Number(evScroll.y) > 0)
        ? `（原滚动位置 X:${Math.round(evScroll.x || 0)}, Y:${Math.round(evScroll.y || 0)}）`
        : '';
      setHint(`该问题不在当前视口内${scrollHint}，请点击工具栏抓手（H）滚至该区域后查看。`);
      return;
    }

    if (window.stonemarkDesktop?.locateReviewDraft) {
      try {
        const res = await window.stonemarkDesktop.locateReviewDraft(item.reviewId);
        setHint(res?.status === 'matched' ? '已在预览页高亮该问题目标。' : '该问题暂无当前画面坐标，可点击进入问题详情查看。');
      } catch {
        setHint('暂时无法在当前画面定位该问题。');
      }
    } else {
      setHint('该问题位于其他页面或尚未绑定区域坐标。');
    }
  };

  const setActiveTool = (toolId) => {
    if (adjustingPage) return;
    closeInlineTextEditor(true);
    suppressNextClick = false;
    activeTool = toolId;
    if (toolId === 'hand') {
      clearHover();
      if (vectorCanvas) vectorCanvas.classList.remove('c-active');
      applyCanvasTransform();
      drawSelection();
      renderToolbar();
      setHint('抓手平移已开启：在画布上拖拽平移，使用滚轮缩放，按 H 或 Esc 退出抓手。');
      return;
    }
    if (toolId === 'region') {
      mode = 'region';
      selectedCandidate = null;
    } else if (toolId === 'select') {
      if (mode === 'region' || mode === 'page') mode = 'element';
    } else {
      if (!selection) {
        selection = { kind: 'page' };
        updateRetained();
        renderEditor();
      }
      clearHover();
    }
    if (vectorCanvas) vectorCanvas.classList.toggle('c-active', activeTool !== 'select' && activeTool !== 'hand');
    applyCanvasTransform();
    drawSelection();
    renderToolbar();
    const tips = {
      select: '悬停预览元素，按 Tab 在重叠层级间穿透切换，或点选已绘制矢量拖动缩放。',
      region: '在截图上拖动框选区域；框选完成后可拖拽平移、拖动角点缩放或方向键微调。',
      ellipse: '在截图上拖动绘制椭圆圈注。',
      arrow: '在截图上拖动绘制指向箭头。',
      highlight: '在截图上拖动绘制半透明荧光高亮。',
      text: '点击截图放置文字批注，回车确认。',
      redact: '在截图上拖动遮盖隐私或敏感区域。',
      pen: '画笔已开启：直接在截图上拖动圈画，保存时会自动合成到证据截图。',
    };
    setHint(tips[toolId] || '点选截图候选目标，或使用矢量工具批注。');
  };

  const chooseCandidate = (candidate) => {
    closeInlineTextEditor(true);
    selectedCandidate = candidate.id;
    selectedMarkId = null;
    selection = { kind: candidate.kind, candidateId: candidate.id };
    mode = candidate.kind;
    activeTool = 'select';
    if (vectorCanvas) vectorCanvas.classList.remove('c-active');
    updateRetained();
    renderToolbar();
    setHint(`已选中：${candidate.label}`);
    drawSelection();
    renderEditor();
    syncCandidateSelectionUI();
  };

  const resetDraftForNext = () => {
    closeInlineTextEditor(false);
    retained = { fields: emptyFields(), selection: null };
    retainedDrafts.delete(pageKey);
    if (inputs.expected) inputs.expected.value = '';
    if (inputs.actual) inputs.actual.value = '';
    if (inputs.severity) {
      inputs.severity.value = 'normal';
      severityDropdown?.sync?.();
    }
    if (inputs.reproduction) inputs.reproduction.value = '';
    selectedCandidate = null;
    selection = null;
    selectedMarkId = null;
    dragOp = null;
    marks = [];
    draftMark = null;
    undoStack = [];
    redoStack = [];
    activeTool = 'select';
    if (vectorCanvas) vectorCanvas.classList.remove('c-active');
    if (vectorCanvas && vectorCtx) vectorCtx.clearRect(0, 0, vectorCanvas.width, vectorCanvas.height);
    attachments = [];
    if (mode === 'page') mode = 'element';
    clearHover();
    drawSelection();
  };

  const clearCountdown = () => {
    if (delayedTimer) { clearTimeout(delayedTimer); delayedTimer = null; }
    if (delayedInterval) { clearInterval(delayedInterval); delayedInterval = null; }
    delayRemainingMs = 0;
    delayTotalMs = 0;
    if (countdownPill) {
      countdownPill.remove();
      countdownPill = null;
    }
  };

  const playShutterFlash = () => {
    shot.querySelectorAll('.c-annotate-shutter-flash').forEach((node) => node.remove());
    if (shutterTimer) { clearTimeout(shutterTimer); shutterTimer = null; }
    const flash = h('div', { class: 'c-annotate-shutter-flash', 'aria-hidden': 'true' });
    shot.append(flash);
    shutterTimer = setTimeout(() => {
      shutterTimer = null;
      flash.remove();
    }, 200);
    shutterTimer?.unref?.();
  };

  const releaseActiveEditor = async () => {
    clearCountdown();
    closeInlineTextEditor(false);
    shot.classList.remove('c-has-capture');
    shot.style.width = '';
    shot.style.height = '';
    shot.style.aspectRatio = '';
    shotBaseSize = { width: 0, height: 0 };
    if (editor) {
      const old = editor;
      editor = null;
      window.__stonemarkAnnotateActive = false;
      await window.stonemarkDesktop?.endReview?.(old.editorId).catch(() => undefined);
    }
    activeTool = mode === 'region' ? 'region' : 'select';
    marks = [];
    draftMark = null;
    undoStack = [];
    redoStack = [];
    selectedMarkId = null;
    selectedCandidate = null;
    selection = null;
    dragOp = null;
    attachments = [];
    clearHover();
  };

  const ADJUST_BAR_TEXT = '抓手浏览中 · 可拖拽或滚轮滚动、单击打开弹窗/Tab，点击任意标注工具或按 Enter / Esc 冻结';
  const ADJUST_HINT_TEXT = '抓手浏览中：拖拽或滚轮滚动、单击操作页面元素，点击任意标注工具或按 Enter / Esc 立即冻结。';

  const clearAdjustPageUi = ({ syncIpc = true } = {}) => {
    const wasAdjusting = Boolean(adjustingPage);
    adjustingPage = false;
    stage.classList.remove('c-is-adjusting', 'c-is-hand-scroll');
    if (adjustBarEl) {
      adjustBarEl.remove();
      adjustBarEl = null;
    }
    if (syncIpc && wasAdjusting) {
      syncAnnotateAdjustMode(false, false);
    }
  };

  const enterAdjustPageMode = async () => {
    if (adjustingPage || saving || capturing || switching || exiting) return;
    workbenchNav.closePagePopover();
    updateRetained();
    const hadUnsavedDrawings = marks.length > 0 || Boolean(selection?.kind === 'region');
    toolBeforeAdjust = activeTool === 'hand' ? 'select' : activeTool;
    modeBeforeAdjust = mode;
    clearCountdown();
    adjustingPage = true;
    spacePanning = false;
    resetCanvasTransform(false);
    await releaseActiveEditor();
    shot.replaceChildren();
    if (canvasOwned) {
      canvasOwned = false;
      await window.stonemarkReviewCanvas?.restore?.(owner).catch(() => undefined);
    }

    stage.classList.add('c-is-adjusting', 'c-is-hand-scroll');
    layoutAnnotateShot();

    const finishBtn = button([iconEl('check'), h('span', { text: '完成并冻结' })], {
      size: 'sm',
      tone: 'primary',
      class: 'c-annotate-adjust-done',
      'data-tooltip': '完成页面调整并重新冻结当前画面（Enter / Esc）',
      dataset: { finishAdjust: '' },
      onClick: () => void finishAdjustPageMode(),
    });
    adjustBarEl = h('div', {
      class: 'c-annotate-adjust-bar',
      role: 'status',
      'aria-live': 'polite',
      dataset: { adjustPageBar: '', adjustMode: 'hand' },
    }, [
      h('span', { class: 'c-annotate-adjust-dot', 'aria-hidden': 'true' }),
      h('span', {
        class: 'c-annotate-adjust-text',
        text: ADJUST_BAR_TEXT,
      }),
      finishBtn,
    ]);
    stage.prepend(adjustBarEl);

    await window.stonemarkViewBridge?.bindCanvas?.(shot);
    await window.stonemarkViewBridge?.flushCanvasBounds?.();
    syncAnnotateAdjustMode(true, true);
    renderToolbar();
    renderEditor();
    renderEvidenceStrip();
    renderCandidateList();
    if (hadUnsavedDrawings) {
      toast('已进入页面调整态（表单说明已保留，临时矢量将在重新冻结后清空）');
    }
    setHint(ADJUST_HINT_TEXT);
  };

  const applyTargetModeSelection = (kind) => {
    const labelMap = { element: '元素', text: '文字', region: '区域', page: '整页' };
    closeInlineTextEditor(true);
    mode = kind;
    activeTool = kind === 'region' ? 'region' : 'select';
    selectedMarkId = null;
    if (vectorCanvas) vectorCanvas.classList.toggle('c-active', activeTool !== 'select' && activeTool !== 'hand');
    if (kind === 'page') { selection = { kind: 'page' }; selectedCandidate = null; clearHover(); setHint('已选择整页。'); }
    else if (kind === 'region') { selection = null; selectedCandidate = null; clearHover(); setHint('在截图上拖动，框出需要修改的区域。'); }
    else { selection = null; selectedCandidate = null; setHint(`悬停并点击截图拾取${labelMap[kind] || '目标'}（重叠时按 Tab 切换层级），或从右侧列表选择。`); }
    applyCanvasTransform();
    updateRetained();
    drawSelection();
    renderToolbar();
    renderCandidateList();
    renderEditor();
  };

  const finishAdjustPageMode = async ({ nextTool = null, nextTargetMode = null } = {}) => {
    if (!adjustingPage || saving || capturing || switching || exiting) return;
    const savedTool = toolBeforeAdjust || 'select';
    const savedMode = modeBeforeAdjust || 'element';
    // 先通知原型关闭抓手拦截，保持 .c-is-adjusting 与 adjustBarEl 直至新冻结图挂载完成，避免空容器坍缩与闪白
    syncAnnotateAdjustMode(false, false);
    setHint('正在重新冻结当前页面位置…');
    if (!ctx.isCurrent?.()) return;
    await startCapture({ shutterFlash: true });
    if (!ctx.isCurrent?.()) return;
    if (!editor) {
      // 捕获异常失败时恢复实时预览与抓手态，确保 shot 不坍缩且 mainView 完好可见
      shot.classList.remove('c-has-capture');
      await window.stonemarkViewBridge?.bindCanvas?.(shot);
      await window.stonemarkViewBridge?.flushCanvasBounds?.();
      syncAnnotateAdjustMode(true, true);
      renderToolbar();
      setHint('冻结画面失败，已保持实时抓手浏览，请稍后重试。');
      return;
    }
    if (nextTargetMode) {
      applyTargetModeSelection(nextTargetMode);
      return;
    }
    if (nextTool) {
      if (nextTool === 'select') {
        mode = savedMode === 'text' ? 'text' : 'element';
        setActiveTool('select');
        renderCandidateList();
      } else {
        setActiveTool(nextTool);
      }
      return;
    }
    // 未指定目标工具时，还原进入调整态前正在使用的标注工具
    if (savedTool === 'select') {
      applyTargetModeSelection(savedMode === 'region' ? 'element' : savedMode);
    } else if (savedTool !== 'hand') {
      if (savedMode && savedMode !== 'region') mode = savedMode;
      setActiveTool(savedTool);
    }
  };

  const toggleHandTool = () => {
    if (saving || capturing || switching || exiting) return;
    if (adjustingPage) {
      void finishAdjustPageMode();
      return;
    }
    if (!editor) return;
    if (canvasZoom > 1.001) {
      setActiveTool(activeTool === 'hand' ? 'select' : 'hand');
      return;
    }
    void enterAdjustPageMode();
  };

  const exitAnnotate = async (destination = '/workbench') => {
    if (exiting || saving) return;
    exiting = true;
    try {
      workbenchNav.closePagePopover();
      clearAdjustPageUi();
      syncAnnotateAdjustMode(false, false);
      updateRetained();
      const snap = currentSnapshot();
      const currentIdentity = resolveCurrentPageIdentity();
      const returnViewport = handoffStage?.viewport || viewportInfo || null;
      if (destination === '/workbench' && (returnViewport || currentIdentity.pageId || handoffStage)) {
        window.__stonemarkStageHandoff = {
          direction: 'to-workbench',
          workspaceId: snap.workspaceId || handoffStage?.workspaceId || null,
          pageId: currentIdentity.pageId || snap.preview?.pageId || handoffStage?.pageId || null,
          viewport: returnViewport ? { ...returnViewport } : null,
          createdAt: Date.now(),
        };
      }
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
    workbenchNav.renderBreadcrumb();
    workbenchNav.renderTabs();
  };

  const syncPageContext = ({ pageId = null, pagePath = null, preserveRetained = true } = {}) => {
    const snap = currentSnapshot();
    const nextPagePath = normalizePagePath(pagePath);
    const nextPageId = pageId || (nextPagePath ? resolvePageIdByPath(nextPagePath, snap) : null) || null;
    const prevKeyId = activePageId || null;
    const prevKeyPath = activePagePath || null;
    const idChanged = Boolean(nextPageId !== prevKeyId && (nextPageId || prevKeyId));
    const pathChanged = Boolean(nextPagePath && prevKeyPath && nextPagePath !== prevKeyPath);
    const pageChanged = idChanged || pathChanged;
    if (!pageChanged) {
      if (!activePagePath && nextPagePath) activePagePath = nextPagePath;
      return false;
    }
    if (preserveRetained) updateRetained();
    activePageId = nextPageId;
    activePagePath = nextPagePath || null;
    activePinReviewId = null;
    hoveredPinReviewId = null;
    pageKey = makePageKey(snap.workspaceId, activePageId || activePagePath, reviewId);
    retained = cloneRetained(retainedDrafts.get(pageKey));
    renderPageTabs();
    renderContextBadges();
    return true;
  };

  const renderEvidenceStrip = (dataUrl = '') => {
    editorPane.querySelector('.c-evidence-strip')?.remove();
    const strip = h('div', { class: 'c-evidence-strip', 'aria-label': '现场证据与附件' });
    const media = dataUrl
      ? h('img', { src: dataUrl, alt: '当前取证画面' })
      : h('div', { class: 'c-evidence-placeholder', role: 'img', 'aria-label': '取证画面未捕获' }, [
        h('span', { class: 'c-evidence-placeholder-icon', 'aria-hidden': 'true' }, [iconEl('image')]),
        h('span', { class: 'c-evidence-placeholder-text', text: '未捕获' }),
      ]);
    strip.append(h('figure', {}, [media, h('figcaption', { text: dataUrl ? '当前取证画面' : '等待捕获' })]));

    const attachList = attachments.length
      ? h('div', { class: 'c-annotate-attach-list', role: 'list', 'aria-label': '已添加附件' }, attachments.map((att) => h('span', {
        class: 'c-annotate-attach-chip',
        role: 'listitem',
        dataset: { attachmentChip: att.evidenceId },
      }, [
        h('span', { class: 'c-annotate-attach-name', 'data-tooltip': att.fileName || att.evidenceId, text: att.fileName || '附件' }),
        button(iconEl('close'), {
          class: 'c-ghost c-annotate-attach-remove',
          size: 'sm',
          'data-tooltip': `移除附件 ${att.fileName || ''}`,
          'aria-label': `移除附件 ${att.fileName || ''}`,
          dataset: { removeAttachment: att.evidenceId },
          onClick: () => {
            attachments = attachments.filter((item) => item.evidenceId !== att.evidenceId);
            renderEvidenceStrip(editor?.image?.dataUrl || '');
            setHint(`已移除附件：${att.fileName || '附件'}`);
          },
        }),
      ])))
      : h('span', { class: 'c-muted', text: '可附加日志或补充截图' });

    const attachBox = h('div', { class: 'c-annotate-attach' }, [
      button([iconEl('plus'), h('span', { text: '添加附件' })], {
        size: 'sm',
        disabled: !editor,
        onClick: async () => {
          if (!editor || !window.stonemarkDesktop?.attachReviewFile) return;
          try {
            const added = await window.stonemarkDesktop.attachReviewFile(editor.editorId);
            if (added?.evidenceId) {
              attachments = [...attachments.filter((a) => a.evidenceId !== added.evidenceId), added];
              renderEvidenceStrip(editor.image.dataUrl);
              setHint(`已附加文件：${added.fileName || '附件'}`);
            }
          } catch { setHint('添加附件失败，请确认文件格式后重试。'); }
        },
      }),
      attachList,
    ]);
    strip.append(attachBox);
    editorPane.prepend(strip);
  };

  const recapture = async () => {
    if (saving || capturing || switching || exiting) return;
    workbenchNav.closePagePopover();
    clearAdjustPageUi();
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
    if (ctx.isCurrent?.()) await startCapture({ shutterFlash: true });
  };

  const switchPage = async (page) => {
    if (saving || capturing || switching || exiting) return;
    const snap = currentSnapshot();
    const currentId = resolveCurrentPageIdentity().pageId;
    if (page.pageId === currentId || !snap.workspaceId || !snap.preview?.revisionId) return;
    workbenchNav.closePagePopover();
    clearAdjustPageUi();
    syncAnnotateAdjustMode(false, false);
    switching = true;
    try {
      updateRetained();
      activePageId = page.pageId;
      activePagePath = normalizePagePath(page.path);
      activePinReviewId = null;
      hoveredPinReviewId = null;
      pageKey = makePageKey(snap.workspaceId, activePageId || activePagePath, reviewId);
      retained = cloneRetained(retainedDrafts.get(pageKey));
      renderPageTabs();
      renderContextBadges();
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
      renderPageTabs();
    }
    if (ctx.isCurrent?.()) await startCapture();
  };

  const buildCountdownRing = () => {
    const r = 11;
    const circumference = 2 * Math.PI * r;
    if (typeof document.createElementNS !== 'function') {
      const fallback = h('span', { class: 'c-annotate-countdown-ring', 'aria-hidden': 'true' });
      return { node: fallback, setProgress: () => {} };
    }
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('class', 'c-annotate-countdown-ring');
    svg.setAttribute('viewBox', '0 0 28 28');
    svg.setAttribute('aria-hidden', 'true');
    const track = document.createElementNS(SVG_NS, 'circle');
    track.setAttribute('class', 'c-ring-track');
    track.setAttribute('cx', '14');
    track.setAttribute('cy', '14');
    track.setAttribute('r', String(r));
    const progress = document.createElementNS(SVG_NS, 'circle');
    progress.setAttribute('class', 'c-ring-progress');
    progress.setAttribute('cx', '14');
    progress.setAttribute('cy', '14');
    progress.setAttribute('r', String(r));
    progress.setAttribute('stroke-dasharray', String(circumference));
    progress.setAttribute('stroke-dashoffset', '0');
    svg.append(track, progress);
    return {
      node: svg,
      setProgress: (ratio) => {
        const clamped = clamp(ratio, 0, 1);
        progress.setAttribute('stroke-dashoffset', String(circumference * (1 - clamped)));
      },
    };
  };

  const cancelDelayedCapture = async () => {
    if (!delayedTimer && !countdownPill) return;
    clearCountdown();
    setHint('已取消延迟捕获，正在重新冻结当前画面…');
    if (ctx.isCurrent?.() && !editor) await startCapture();
  };

  const triggerDelayedCapture = async (seconds = delaySeconds) => {
    if (saving || capturing || switching || exiting) return;
    workbenchNav.closePagePopover();
    clearAdjustPageUi();
    const sec = DELAY_OPTIONS.includes(Number(seconds)) ? Number(seconds) : 2;
    delaySeconds = sec;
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

    delayTotalMs = sec * 1000;
    delayRemainingMs = delayTotalMs;
    const startedAt = Date.now();
    const ring = buildCountdownRing();
    const textEl = h('span', { class: 'c-annotate-countdown-text', text: `${sec}s 后捕获` });
    const cancelBtn = button('取消 (Esc)', {
      size: 'sm',
      class: 'c-annotate-countdown-cancel',
      dataset: { cancelDelay: '' },
      onClick: () => void cancelDelayedCapture(),
    });
    countdownPill = h('div', {
      class: 'c-annotate-countdown-pill',
      role: 'status',
      'aria-live': 'polite',
      dataset: { delayCountdown: '' },
    }, [ring.node, textEl, cancelBtn]);
    stage.append(countdownPill);
    setHint(`${sec} 秒后自动捕获当前画面，现在可在预览中悬停菜单或打开弹窗（按 Esc 取消）…`);

    delayedInterval = setInterval(() => {
      const elapsed = Date.now() - startedAt;
      delayRemainingMs = Math.max(0, delayTotalMs - elapsed);
      const secLeft = Math.max(1, Math.ceil(delayRemainingMs / 1000));
      textEl.textContent = `${secLeft}s 后捕获`;
      ring.setProgress(delayRemainingMs / Math.max(1, delayTotalMs));
    }, 80);
    delayedInterval?.unref?.();

    delayedTimer = setTimeout(() => {
      clearCountdown();
      if (ctx.isCurrent?.()) void startCapture({ shutterFlash: true });
    }, delayTotalMs);
    delayedTimer?.unref?.();
  };

  const renderToolbar = () => {
    delaySelectDropdown?.destroy?.();
    delaySelectDropdown = null;
    const isMac = window.stonemarkDesktop?.platform === 'darwin';
    const undoShortcut = isMac ? '⌘Z' : 'Ctrl+Z';
    const redoShortcut = isMac ? '⌘⇧Z' : 'Ctrl+Y';
    const zoomInShortcut = isMac ? '⌘+' : 'Ctrl++';
    const zoomOutShortcut = isMac ? '⌘-' : 'Ctrl+-';
    const zoomPct = `${Math.round(canvasZoom * 100)}%`;
    const isZoomIdentity = Math.abs(canvasZoom - 1) < 0.001 && Math.abs(canvasPanX) < 0.5 && Math.abs(canvasPanY) < 0.5;

    const targetMeta = [
      { kind: 'element', icon: 'target-element', label: '元素', tooltip: '拾取元素', kbd: 'Tab', ariaLabel: '拾取元素' },
      { kind: 'text', icon: 'text-select', label: '文字', tooltip: '拾取文字', kbd: '', ariaLabel: '拾取文字' },
      { kind: 'region', icon: 'region-select', label: '区域', tooltip: '框选区域', kbd: '', ariaLabel: '框选区域' },
      { kind: 'page', icon: 'page-full', label: '整页', tooltip: '整页标注', kbd: '', ariaLabel: '整页标注' },
    ];
    const targetGroup = h('div', {
      class: 'c-annotate-toolbar-group c-annotate-target-island',
      role: 'group',
      'aria-label': '标注目标',
    }, targetMeta.map(({ kind, icon, label, tooltip, kbd, ariaLabel }) => {
      const isOn = !adjustingPage && activeTool === (kind === 'region' ? 'region' : 'select') && mode === kind;
      return button(iconEl(icon), {
        class: `c-icon-tool c-icon-tool-sm c-annotate-kind${isOn ? ' c-on' : ''}`,
        disabled: saving || capturing || switching || exiting,
        'data-tooltip': tooltip,
        ...(kbd ? { 'data-tooltip-kbd': kbd } : {}),
        'aria-label': ariaLabel,
        'aria-pressed': String(isOn),
        dataset: { targetKind: kind },
        onClick: () => {
          if (adjustingPage) {
            void finishAdjustPageMode({ nextTargetMode: kind });
            return;
          }
          applyTargetModeSelection(kind);
        },
      });
    }));

    const toolIsland = h('div', { class: 'c-annotate-tool-island', role: 'group', 'aria-label': '矢量批注工具' }, VECTOR_TOOLS.map((tool) => {
      const isOn = !adjustingPage && activeTool === tool.id;
      const cls = `c-icon-tool c-icon-tool-sm ${tool.keepKindClass ? 'c-annotate-kind ' : ''}c-annotate-tool${isOn ? ' c-on' : ''}`;
      return button(iconEl(tool.icon), {
        class: cls,
        disabled: saving || capturing || switching || exiting || (!adjustingPage && !editor && tool.id !== 'select' && tool.id !== 'region'),
        'data-tooltip': tool.tooltip,
        'aria-label': tool.ariaLabel,
        'aria-pressed': String(isOn),
        dataset: { tool: tool.id },
        onClick: () => {
          if (adjustingPage) {
            void finishAdjustPageMode({ nextTool: tool.id });
            return;
          }
          if (tool.id === 'pen' && activeTool === 'pen') {
            setActiveTool('select');
            return;
          }
          setActiveTool(tool.id);
        },
      });
    }));

    const swatches = h('div', { class: 'c-annotate-swatches', role: 'group', 'aria-label': '墨盒颜色' }, BRAND_SWATCHES.map((swatch) => {
      const isOn = activeColor.toLowerCase() === swatch.hex.toLowerCase();
      return button('', {
        class: `c-annotate-swatch${isOn ? ' c-on' : ''}`,
        disabled: adjustingPage,
        'data-tooltip': `${swatch.label}（${swatch.hex}）`,
        'aria-label': swatch.label,
        'aria-pressed': String(isOn),
        dataset: { color: swatch.hex },
        style: { backgroundColor: swatch.hex },
        onClick: () => {
          activeColor = swatch.hex;
          if (selectedMarkId) {
            const target = marks.find((m) => m.id === selectedMarkId);
            if (target && target.color !== swatch.hex) {
              pushHistory();
              target.color = swatch.hex;
              renderVectorCanvas();
            }
          }
          renderToolbar();
          setHint(`已切换墨色：${swatch.label}`);
        },
      });
    }));

    const historyGroup = h('div', { class: 'c-annotate-history-group', role: 'group', 'aria-label': '撤销重做' }, [
      button(iconEl('undo'), {
        size: 'sm',
        class: 'c-icon-tool c-icon-tool-sm',
        disabled: adjustingPage || !editor || !undoStack.length,
        'data-tooltip': '撤销上一步',
        'data-tooltip-kbd': undoShortcut,
        'aria-label': '撤销上一步',
        dataset: { undo: '' },
        onClick: () => undoAction(),
      }),
      button(iconEl('redo'), {
        size: 'sm',
        class: 'c-icon-tool c-icon-tool-sm',
        disabled: adjustingPage || !editor || !redoStack.length,
        'data-tooltip': '重做上一步',
        'data-tooltip-kbd': redoShortcut,
        'aria-label': '重做上一步',
        dataset: { redo: '' },
        onClick: () => redoAction(),
      }),
      marks.length && !adjustingPage ? button(iconEl('trash'), {
        size: 'sm',
        class: 'c-icon-tool c-icon-tool-sm c-danger-text',
        'data-tooltip': '清除标注',
        'aria-label': '清除标注',
        dataset: { clearMarks: '' },
        onClick: () => clearMarks(true),
      }) : null,
    ].filter(Boolean));

    const handMeta = getHandButtonMeta();
    const viewGroup = h('div', {
      class: 'c-annotate-tool-island c-annotate-view-group',
      role: 'group',
      'aria-label': '页面滚动与画布缩放',
    }, [
      button(iconEl('hand'), {
        size: 'sm',
        class: `c-icon-tool c-icon-tool-sm c-annotate-tool${handMeta.handOn ? ' c-on' : ''}${handMeta.isLiveHand ? ' c-is-adjust-active' : ''}`,
        disabled: saving || capturing || switching || exiting || (!adjustingPage && !editor),
        'data-tooltip': handMeta.label,
        'data-tooltip-kbd': handMeta.kbd,
        'aria-label': handMeta.label,
        'aria-pressed': String(handMeta.handOn),
        dataset: { canvasHand: '' },
        onClick: () => toggleHandTool(),
      }),
      button(iconEl('zoom-out'), {
        size: 'sm',
        class: 'c-icon-tool c-icon-tool-sm c-annotate-tool',
        disabled: adjustingPage || !editor || canvasZoom <= CANVAS_ZOOM_MIN + 0.001,
        'data-tooltip': `缩小画布（当前 ${zoomPct}）`,
        'data-tooltip-kbd': zoomOutShortcut,
        'aria-label': '缩小画布',
        dataset: { canvasZoomOut: '' },
        onClick: () => setCanvasZoom(canvasZoom - CANVAS_ZOOM_STEP, { announce: true }),
      }),
      button(iconEl('zoom-in'), {
        size: 'sm',
        class: 'c-icon-tool c-icon-tool-sm c-annotate-tool',
        disabled: adjustingPage || !editor || canvasZoom >= CANVAS_ZOOM_MAX - 0.001,
        'data-tooltip': `放大画布（当前 ${zoomPct}）`,
        'data-tooltip-kbd': zoomInShortcut,
        'aria-label': '放大画布',
        dataset: { canvasZoomIn: '' },
        onClick: () => setCanvasZoom(canvasZoom + CANVAS_ZOOM_STEP, { announce: true }),
      }),
      button(iconEl('fit'), {
        size: 'sm',
        class: `c-icon-tool c-icon-tool-sm c-annotate-tool${!isZoomIdentity && !adjustingPage ? ' c-on' : ''}`,
        disabled: adjustingPage || !editor || isZoomIdentity,
        'data-tooltip': `重置画布适配（当前 ${zoomPct}）`,
        'data-tooltip-kbd': '0',
        'aria-label': '重置画布适配',
        dataset: { canvasZoomReset: '' },
        onClick: () => resetCanvasTransform(true),
      }),
    ]);

    const delaySelect = h('select', {
      class: 'c-annotate-delay-select',
      disabled: adjustingPage,
      'aria-label': '延迟捕获秒数',
      'data-tooltip': '选择延迟捕获倒计时档位',
      dataset: { delaySelect: '' },
      onChange: (event) => {
        const next = Number(event.target.value);
        if (DELAY_OPTIONS.includes(next)) {
          delaySeconds = next;
          renderToolbar();
        }
      },
    }, DELAY_OPTIONS.map((sec) => h('option', { value: String(sec), text: `${sec}s`, selected: sec === delaySeconds })));
    delaySelect.value = String(delaySeconds);
    delaySelectDropdown = enhanceSelect(delaySelect, {
      size: 'xs',
      className: 'c-annotate-delay-dropdown',
      tooltip: '选择延迟捕获倒计时档位',
      placement: 'bottom-start',
      matchTriggerWidth: false,
      minWidth: 84,
      onOpenChange: (opened) => {
        if (opened) workbenchNav.closePagePopover();
      },
      onBoundsChange: (rect) => syncOverlayCanvasFreeze(delaySelectCanvasOwner, rect),
    });
    delaySelectDropdown.sync();

    const delayGroup = h('div', { class: 'c-annotate-delay-group' }, [
      delaySelectDropdown,
      button(iconEl('clock'), {
        size: 'sm',
        class: 'c-icon-tool c-icon-tool-sm',
        disabled: adjustingPage,
        dataset: { delayCapture: '' },
        'aria-label': `延迟 ${delaySeconds}s 捕获`,
        'data-tooltip': `延迟 ${delaySeconds}s 捕获`,
        onClick: () => void triggerDelayedCapture(delaySeconds),
      }),
    ]);

    const hintEl = h('span', {
      class: 'c-annotate-hint',
      dataset: { hint: '' },
      role: 'status',
      text: adjustingPage
        ? ADJUST_HINT_TEXT
        : editor
          ? '悬停拾取元素（Tab 穿透层级），或使用矢量工具批注。'
          : '正在捕获页面…',
    });

    toolbar.replaceChildren(
      targetGroup,
      h('span', { class: 'c-wb-sep', 'aria-hidden': 'true' }),
      toolIsland,
      swatches,
      h('span', { class: 'c-wb-sep', 'aria-hidden': 'true' }),
      viewGroup,
      h('span', { class: 'c-wb-sep', 'aria-hidden': 'true' }),
      historyGroup,
      delayGroup,
      hintEl,
    );
  };

  const renderEditor = () => {
    severityDropdown?.destroy?.();
    severityDropdown = null;
    const evidenceStrip = editorPane.querySelector('.c-evidence-strip');
    const wasDetailsOpen = editorPane.querySelector('.c-annotate-details')?.open || false;
    const targetText = selection?.kind === 'page'
      ? '整页'
      : selectedCandidate
        ? editor?.candidates?.find((item) => item.id === selectedCandidate)?.label || '已选择目标'
        : mode === 'region'
          ? (selection?.rect ? '已框选区域' : '请在画布框选区域')
          : '请先选择目标';
    editorPane.replaceChildren(h('div', { class: 'c-head c-annotate-editor-head' }, [
      h('strong', { class: 'c-t', text: '标注说明' }),
      h('span', { class: 'c-target c-annotate-target-pill', 'data-tooltip': targetText, text: targetText }),
    ]));
    const form = h('form', { class: 'c-annotate-form' });
    const makeField = (key, label, { multiline = false, placeholder = label, rows = 2 } = {}) => {
      const input = h(multiline ? 'textarea' : 'input', {
        id: `c-annotate-${key}`,
        'data-field': key,
        class: 'c-input',
        name: key,
        ...(multiline ? { rows } : { type: 'text' }),
        placeholder,
        value: retained.fields[key] || '',
        required: key === 'expected',
        onInput: (event) => { retained.fields[key] = event.target.value; updateRetained(); },
      });
      inputs[key] = input;
      return h('label', { class: 'c-annotate-field' }, [
        h('span', { class: 'c-annotate-field-label', text: label }),
        input,
      ]);
    };
    form.append(makeField('expected', '期望结果', { multiline: true, rows: 3, placeholder: '描述希望修改成的效果（必填）' }));
    const details = h('details', { class: 'c-annotate-details', ...(wasDetailsOpen ? { open: true } : {}) }, [
      h('summary', { text: '更多操作' }),
    ]);
    details.append(makeField('actual', '实际情况', { placeholder: '当前页面的实际表现（可选）' }));
    const currentSeverity = retained.fields.severity || 'normal';
    const severity = h('select', {
      id: 'c-annotate-severity',
      'data-field': 'severity',
      class: 'c-input',
      name: 'severity',
      'aria-label': '严重程度',
    }, [['low', '低'], ['normal', '普通'], ['high', '高'], ['blocking', '阻塞']].map(([value, label]) => h('option', { value, selected: currentSeverity === value, text: label })));
    severity.value = currentSeverity;
    inputs.severity = severity;
    severityDropdown = enhanceSelect(severity, {
      size: 'md',
      className: 'c-dropdown-block',
      placement: 'bottom-start',
      matchTriggerWidth: true,
      onOpenChange: (opened) => {
        if (opened) workbenchNav.closePagePopover();
      },
      onBoundsChange: (rect) => syncOverlayCanvasFreeze(severitySelectCanvasOwner, rect),
    });
    severityDropdown.sync();
    details.append(h('div', { class: 'c-annotate-field' }, [
      h('span', { class: 'c-annotate-field-label', text: '严重程度' }),
      severityDropdown,
    ]));
    details.append(makeField('reproduction', '复现步骤', { multiline: true, rows: 2, placeholder: '复现步骤（可选）' }));
    form.append(details);
    form.addEventListener('input', updateRetained);
    form.addEventListener('change', updateRetained);
    form.addEventListener('submit', (event) => { event.preventDefault(); void saveDraft(); });
    const isMac = window.stonemarkDesktop?.platform === 'darwin';
    const exitLabel = reviewId ? '取消' : (savedCount > 0 ? '完成标注' : '取消');
    const exitTarget = reviewId ? `/issues/${encodeURIComponent(reviewId)}` : '/workbench';
    const footerActions = h('div', { class: 'c-annotate-actions' }, [
      !reviewId ? h('span', { class: 'c-annotate-actions-hint', text: `${isMac ? '⌘↩' : 'Ctrl+Enter'} 保存并继续` }) : null,
      button(exitLabel, { dataset: { exitAnnotate: '' }, 'data-tooltip': reviewId ? '取消重新定位并返回问题详情' : '退出标注并返回工作台，已保存的问题会保留在清单中', onClick: () => void exitAnnotate(exitTarget) }),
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
      for (const id of deletedIds) {
        sessionPinMeta.delete(id);
        if (activePinReviewId === id) activePinReviewId = null;
      }
      if (ctx.signal?.aborted) return;
      if (reviewId && deletedIds.includes(reviewId)) {
        saved = true;
        clearCountdown();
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
      currentDrafts = [];
      renderPins();
      queueListHost.append(h('p', { class: 'c-muted', text: '请先打开已登记的工作区。' }), button(`交给 ${hostDisplayName(selectedHost)}（0）`, { class: 'c-annotate-ai-button', size: 'sm', disabled: true }));
      return;
    }
    try {
      const result = await window.stonemarkDesktop.listFeedbackIssues(null, 0);
      if (ctx.signal?.aborted) return;
      const drafts = (result.items || []).filter((item) => ['draft', 'returned'].includes(item.status));
      currentDrafts = drafts;
      renderPins();
      const pinMap = new Map(pagePins.map((p) => [p.item.reviewId, p.num]));
      if (!drafts.length) queueListHost.append(h('p', { class: 'c-muted', text: '保存的问题会显示在这里。' }));
      for (const item of drafts) {
        const pinNum = pinMap.get(item.reviewId);
        const locateBtn = button(iconEl('locate'), {
          class: 'c-ghost c-row-locate-btn',
          size: 'sm',
          'data-tooltip': pinNum ? `定位画布图钉 #${pinNum}` : '定位问题位置',
          'aria-label': '定位问题',
          dataset: { locateIssue: item.reviewId },
          onClick: (event) => {
            event.preventDefault();
            event.stopPropagation();
            void locateIssueOnCanvas(item);
          },
        });
        const delBtn = item.status === 'draft'
          ? button(iconEl('close'), {
            class: 'c-ghost c-row-delete-btn',
            size: 'sm',
            'data-tooltip': '删除草稿',
            'aria-label': '删除草稿',
            dataset: { deleteDraft: item.reviewId },
            onClick: (event) => {
              event.preventDefault();
              event.stopPropagation();
              void handleDeleteDraft(item, event.currentTarget);
            },
          })
          : null;
        queueListHost.append(h('div', {
          class: `c-annotate-issue${activePinReviewId === item.reviewId ? ' c-is-located' : ''}`,
          dataset: { reviewId: item.reviewId },
          onClick: (event) => {
            if (event.target?.closest?.('[data-delete-draft], [data-locate-issue]')) return;
            void locateIssueOnCanvas(item);
          },
        }, [
          pinNum ? h('span', { class: 'c-annotate-issue-num', text: String(pinNum), 'data-tooltip': `画布图钉 #${pinNum}` }) : null,
          h('span', { class: 'c-status c-draft', text: statusText[item.status] || '待处理' }),
          h('span', { class: 'c-annotate-issue-title', text: item.draft.fields.expected || '未命名问题' }),
          locateBtn,
          delBtn,
        ].filter(Boolean)));
      }
      const sendBtn = button(`交给 ${hostDisplayName(selectedHost)}（${drafts.length}）`, {
        class: 'c-annotate-ai-button',
        size: 'sm',
        disabled: !drafts.length,
        onClick: async (event) => {
          event.currentTarget.disabled = true;
          try {
            const batch = await window.stonemarkDesktop.createFeedbackBatch({ requestId: crypto.randomUUID(), host: selectedHost, items: drafts.map((item) => ({ reviewId: item.reviewId, version: item.draft.version })) });
            navigate(`/handoff?batch=${encodeURIComponent(batch.batchId)}`);
          } catch { event.currentTarget.disabled = false; setHint('交给 AI 失败，请稍后重试。'); }
        },
      });
      queueHostDropdown?.destroy?.();
      queueHostDropdown = null;
      const hostSelect = hostSelectControl({
        value: selectedHost,
        onChange: (next) => { selectedHost = next; sendBtn.textContent = `交给 ${hostDisplayName(selectedHost)}（${drafts.length}）`; },
        onBoundsChange: (rect) => syncOverlayCanvasFreeze(hostSelectCanvasOwner, rect),
      });
      queueHostDropdown = hostSelect;
      queueListHost.append(h('div', { class: 'c-annotate-queue-actions' }, [
        button([iconEl('refresh'), h('span', { text: '重新捕获画面' })], { size: 'sm', dataset: { recapture: '' }, 'data-tooltip': '重新抓取当前预览画面以标注新状态或弹窗', onClick: () => void recapture() }),
        h('div', { class: 'c-annotate-host-group' }, [hostSelect, sendBtn]),
      ]));
    } catch { queueListHost.append(h('p', { class: 'c-error', text: '暂时无法读取问题清单，请稍后重试。' })); }
  };

  const renderCandidateList = () => {
    const wasOpen = candidateHost.querySelector('.c-candidate-details')?.open || false;
    candidateHost.replaceChildren();
    if (!editor) return;
    const modeCandidates = (editor.candidates || [])
      .map((candidate, index) => ({ candidate, index }))
      .filter(({ candidate }) => (
        (mode !== 'element' || candidate.kind === 'element')
        && (mode !== 'text' || candidate.kind === 'text')
      ));
    const list = h('div', { class: 'c-candidate-list', role: 'listbox', 'aria-label': '可定位目标' });
    const renderOptions = () => {
      list.replaceChildren();
      const q = candidateQuery.trim().toLowerCase();
      const matched = q
        ? modeCandidates.filter(({ candidate, index }) => {
          const hay = `${index + 1} ${candidate.label || ''} ${candidate.selector || ''} ${candidate.text || ''} ${candidate.tag || ''}`.toLowerCase();
          return hay.includes(q);
        })
        : modeCandidates;
      if (!matched.length) {
        list.append(h('p', { class: 'c-muted c-candidate-empty', text: q ? '没有匹配的候选目标' : '当前模式暂无可选目标' }));
        return;
      }
      for (const { candidate, index } of matched) {
        const isSelected = candidate.id === selectedCandidate;
        const isHoverSync = candidate.id === hoveredCandidateId;
        const labelText = `${index + 1}. ${candidate.label || '页面目标'}`;
        const titleText = candidate.selector && candidate.selector !== candidate.label
          ? `${labelText} — ${candidate.selector}`
          : labelText;
        const candidateButton = button(labelText, {
          class: `c-candidate${isSelected ? ' c-on' : ''}${isHoverSync ? ' c-hover-sync' : ''}`,
          'data-tooltip': titleText,
          dataset: { candidate: candidate.id },
          role: 'option',
          'aria-selected': String(isSelected),
          onClick: () => chooseCandidate(candidate),
        });
        candidateButton.addEventListener('mouseenter', () => {
          hoverSource = 'list';
          hoverCandidates = [candidate];
          hoverCycleIndex = 0;
          hoveredCandidateId = candidate.id;
          renderHoverOverlay();
        });
        candidateButton.addEventListener('mouseleave', () => {
          if (hoverSource === 'list' && hoveredCandidateId === candidate.id) clearHover('list');
        });
        candidateButton.addEventListener('focus', () => {
          hoverSource = 'list';
          hoverCandidates = [candidate];
          hoverCycleIndex = 0;
          hoveredCandidateId = candidate.id;
          renderHoverOverlay();
        });
        candidateButton.addEventListener('blur', () => {
          if (hoverSource === 'list' && hoveredCandidateId === candidate.id) clearHover('list');
        });
        list.append(candidateButton);
      }
    };
    renderOptions();
    const searchInput = h('input', {
      type: 'search',
      class: 'c-input c-candidate-search',
      placeholder: '搜索元素或文字目标…',
      'aria-label': '搜索候选目标',
      dataset: { candidateSearch: '' },
      value: candidateQuery,
      onInput: (event) => {
        candidateQuery = event.target.value;
        renderOptions();
      },
    });
    const details = h('details', {
      class: 'c-candidate-details',
      ...(wasOpen || candidateQuery.trim() ? { open: true } : {}),
    }, [
      h('summary', { text: `选择目标（${modeCandidates.length}）` }),
      searchInput,
      list,
    ]);
    candidateHost.append(details);
    list.addEventListener('keydown', (event) => {
      if (!['ArrowDown', 'ArrowUp'].includes(event.key)) return;
      event.preventDefault();
      const options = [...list.querySelectorAll('button')];
      const currentIndex = options.indexOf(document.activeElement);
      options[Math.max(0, Math.min(options.length - 1, currentIndex + (event.key === 'ArrowDown' ? 1 : -1)))]?.focus();
    });
  };

  const applyCapturedEditor = async (captured, isQuick = false, { shutterFlash = false } = {}) => {
    editor = captured;
    window.__stonemarkAnnotateActive = true;
    if (!ctx.isCurrent?.()) {
      const stale = editor;
      editor = null;
      window.__stonemarkAnnotateActive = false;
      await window.stonemarkDesktop.endReview(stale.editorId).catch(() => undefined);
      await window.stonemarkViewBridge?.bindCanvas?.(null);
      return;
    }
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
    // 新截图就绪并挂起实时预览后，再清理调整态 UI 并切为 c-has-capture 等比收敛，杜绝闪白与空容器坍缩
    clearAdjustPageUi({ syncIpc: true });
    const capturedIdentity = resolveCurrentPageIdentity(editor, currentSnapshot());
    syncPageContext({ pageId: capturedIdentity.pageId, pagePath: capturedIdentity.pagePath, preserveRetained: true });
    shot.replaceChildren(h('img', { class: 'c-annotate-image', src: editor.image.dataUrl, alt: '标注时的页面截图', draggable: false }));
    shot.classList.add('c-has-capture');
    marks = [];
    draftMark = null;
    undoStack = [];
    redoStack = [];
    selectedMarkId = null;
    mountVectorLayer();
    candidateQuery = '';
    selectedCandidate = null;
    selection = isQuick || mode === 'page' ? { kind: 'page' } : null;
    activeTool = mode === 'region' ? 'region' : 'select';
    if (vectorCanvas) vectorCanvas.classList.toggle('c-active', activeTool !== 'select' && activeTool !== 'hand');
    canvasZoom = 1;
    canvasPanX = 0;
    canvasPanY = 0;
    canvasPanOp = null;
    layoutAnnotateShot();
    renderContextBadges();
    renderToolbar();
    setHint(isQuick
      ? '快捷取证已捕获（默认整页，可直接保存或改选目标/矢量批注）。'
      : mode === 'region'
        ? '在截图上拖动，框出需要修改的区域。'
        : '悬停拾取元素（重叠时按 Tab 穿透切换），或使用矢量工具批注。');
    renderEditor();
    renderEvidenceStrip(editor.image.dataUrl);
    renderCandidateList();
    drawSelection();
    renderPins();
    syncQueuePinBadges();
    syncIssueRowHighlight();
    if (shutterFlash) playShutterFlash();
    if (isQuick) inputs.expected?.focus();
  };

  const startCapture = async ({ shutterFlash = false } = {}) => {
    if (editor || capturing || (!preCapturedEditor && !window.__stonemarkPendingQuickCapture && !window.stonemarkDesktop?.beginReview)) return;
    capturing = true;
    try {
      const preCaptured = preCapturedEditor;
      preCapturedEditor = null;
      if (preCaptured && !reviewId && preCaptured.image?.dataUrl) {
        try {
          await applyCapturedEditor(preCaptured, false, { shutterFlash });
          return;
        } catch {
          setHint('无法载入预捕取证画面，请重试。');
          if (editor) { const failed = editor; editor = null; window.__stonemarkAnnotateActive = false; await window.stonemarkDesktop?.endReview?.(failed.editorId)?.catch?.(() => undefined); }
          await window.stonemarkViewBridge?.bindCanvas?.(null);
          if (canvasOwned) { canvasOwned = false; await window.stonemarkReviewCanvas?.restore?.(owner).catch(() => undefined); }
          return;
        }
      } else if (preCaptured?.editorId) {
        void window.stonemarkDesktop?.endReview?.(preCaptured.editorId)?.catch?.(() => undefined);
      }
      const pending = window.__stonemarkPendingQuickCapture;
      if (pending) delete window.__stonemarkPendingQuickCapture;
      if (pending && !reviewId && pending.image?.dataUrl) {
        try {
          await applyCapturedEditor(pending, true, { shutterFlash });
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
        await applyCapturedEditor(captured, false, { shutterFlash });
      } catch {
        setHint('无法捕获当前画面，请确认预览已打开后重试。');
        if (editor) { const failed = editor; editor = null; window.__stonemarkAnnotateActive = false; await window.stonemarkDesktop.endReview(failed.editorId).catch(() => undefined); }
        await window.stonemarkViewBridge?.bindCanvas?.(null);
        if (canvasOwned) { canvasOwned = false; await window.stonemarkReviewCanvas?.restore(owner).catch(() => undefined); }
      }
    } finally {
      capturing = false;
      if (ctx.isCurrent?.()) renderToolbar();
    }
  };

  const currentSelectionPinMeta = () => {
    const curIdentity = resolveCurrentPageIdentity();
    const curPageId = curIdentity.pageId;
    const curPagePath = curIdentity.pagePath;
    const curRouteUrl = curIdentity.routeUrl;
    const curVp = editor?.captureEvidence?.viewport || null;
    const curScroll = editor?.captureEvidence?.scroll
      ? { x: Number(editor.captureEvidence.scroll.x) || 0, y: Number(editor.captureEvidence.scroll.y) || 0 }
      : { x: 0, y: 0 };
    const toDocRect = (normRect) => (curVp?.width > 0 && curVp?.height > 0
      ? {
        x: normRect.x * curVp.width + curScroll.x,
        y: normRect.y * curVp.height + curScroll.y,
        width: normRect.width * curVp.width,
        height: normRect.height * curVp.height,
      }
      : null);

    if (selection?.kind === 'region' && selection.rect) {
      const rect = { ...selection.rect };
      return { pageId: curPageId, pagePath: curPagePath, routeUrl: curRouteUrl, targetKind: 'region', rect, docRect: toDocRect(rect), scroll: curScroll, isPage: false, label: '框选区域' };
    }
    if (selectedCandidate) {
      const cand = editor?.candidates?.find((c) => c.id === selectedCandidate);
      if (cand?.rect) {
        const rect = { ...cand.rect };
        return {
          pageId: curPageId,
          pagePath: curPagePath,
          routeUrl: curRouteUrl,
          targetKind: cand.kind || 'element',
          stonemarkId: cand.stonemarkId || null,
          targetName: cand.label || null,
          targetScope: cand.scope || null,
          rect,
          docRect: toDocRect(rect),
          scroll: curScroll,
          isPage: false,
          label: cand.label || '页面目标',
        };
      }
    }
    if (selection?.kind === 'page') {
      const idx = pagePins.length;
      const x = clamp(0.08 + (idx % 6) * 0.06, 0.05, 0.92);
      const y = clamp(0.08 + Math.floor(idx / 6) * 0.08, 0.06, 0.9);
      return { pageId: curPageId, pagePath: curPagePath, routeUrl: curRouteUrl, targetKind: 'page', rect: { x, y, width: 0.02, height: 0.02 }, docRect: null, scroll: curScroll, isPage: true, label: '整页' };
    }
    return null;
  };

  const saveDraft = async () => {
    closeInlineTextEditor(true);
    if (!editor || saving || exiting || !selection) return;
    await Promise.race([new Promise((resolve) => requestAnimationFrame(resolve)), new Promise((resolve) => setTimeout(resolve, 80))]);
    const expected = editorPane.querySelector('[name="expected"]')?.value.trim() || retained.fields.expected?.trim() || '';
    if (!expected) { inputs.expected?.focus(); setHint('请填写期望结果。'); return; }
    saving = true;
    const saveBtn = editorPane.querySelector('[data-save-annotate]');
    if (saveBtn) saveBtn.disabled = true;
    const continueAnnotating = !reviewId;
    const pinSnapshot = currentSelectionPinMeta();
    try {
      const imageDataUrl = await buildAnnotatedImage();
      const savedResult = await window.stonemarkDesktop.saveReviewDraft({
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
      if (savedResult?.reviewId && pinSnapshot) {
        sessionPinMeta.set(savedResult.reviewId, pinSnapshot);
      }
      if (continueAnnotating) {
        savedCount += 1;
        resetDraftForNext();
        saving = false;
        renderToolbar();
        renderEditor();
        renderEvidenceStrip(editor.image.dataUrl);
        renderCandidateList();
        drawSelection();
        setHint('已保存，可继续点选截图目标、框选区域或矢量批注下一处。');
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

  const normPoint = (event) => {
    const bounds = shot.getBoundingClientRect();
    return {
      x: clamp((event.clientX - bounds.left) / Math.max(1, bounds.width), 0, 1),
      y: clamp((event.clientY - bounds.top) / Math.max(1, bounds.height), 0, 1),
    };
  };

  const updateHoverAtPoint = (pt) => {
    if (!editor || activeTool !== 'select' || (mode !== 'element' && mode !== 'text') || dragOp) {
      if (hoverSource === 'canvas') clearHover('canvas');
      return;
    }
    const hits = (editor.candidates || [])
      .filter((item) => item.kind === mode && pt.x >= item.rect.x && pt.x <= item.rect.x + item.rect.width && pt.y >= item.rect.y && pt.y <= item.rect.y + item.rect.height)
      .sort((a, b) => a.rect.width * a.rect.height - b.rect.width * b.rect.height);

    if (!hits.length) {
      if (hoverSource === 'canvas') clearHover('canvas');
      return;
    }

    const sameSet = hoverSource === 'canvas'
      && hits.length === hoverCandidates.length
      && hits.every((item, idx) => item.id === hoverCandidates[idx]?.id);

    hoverSource = 'canvas';
    hoverCandidates = hits;
    if (!sameSet) {
      hoverCycleIndex = 0;
    } else if (hoverCycleIndex >= hits.length) {
      hoverCycleIndex = 0;
    }
    hoveredCandidateId = hits[hoverCycleIndex]?.id || hits[0].id;
    renderHoverOverlay();
  };

  const onCanvasPointerDown = (event) => {
    if (!editor || adjustingPage || isHandActive() || event.button === 1) return;
    if (event.target?.closest?.('.c-annotate-pin') || event.target?.closest?.('.c-annotate-text-editor')) return;
    closeInlineTextEditor(true);

    const pt = normPoint(event);
    const handleEl = event.target?.closest?.('.c-resize-handle');
    if (handleEl) {
      const editType = handleEl.dataset.editType;
      const handle = handleEl.dataset.handle;
      const editId = handleEl.dataset.editId;
      if (editType === 'region' && selection?.kind === 'region' && selection.rect) {
        dragOp = {
          kind: 'resize-region',
          handle,
          startPt: pt,
          origRect: { ...selection.rect },
          historyBefore: captureHistoryState(),
          moved: false,
        };
        shot.setPointerCapture(event.pointerId);
        return;
      }
      if (editType === 'mark' && editId) {
        const target = marks.find((m) => m.id === editId);
        if (target) {
          dragOp = {
            kind: 'resize-mark',
            handle,
            markId: editId,
            startPt: pt,
            origMark: cloneMark(target),
            origBounds: getMarkBounds(target),
            historyBefore: captureHistoryState(),
            moved: false,
          };
          shot.setPointerCapture(event.pointerId);
          return;
        }
      }
    }

    if (activeTool === 'text') {
      const hitText = [...marks].reverse().find((m) => m.kind === 'text' && hitTestMark(m, pt.x, pt.y));
      if (hitText) {
        selectedMarkId = hitText.id;
        dragOp = {
          kind: 'move-mark',
          markId: hitText.id,
          startPt: pt,
          origMark: cloneMark(hitText),
          historyBefore: captureHistoryState(),
          moved: false,
        };
        drawSelection();
        shot.setPointerCapture(event.pointerId);
        return;
      }
      openInlineTextEditor(pt);
      return;
    }

    if (activeTool === 'select') {
      const hitMark = [...marks].reverse().find((m) => hitTestMark(m, pt.x, pt.y));
      if (hitMark) {
        selectedMarkId = hitMark.id;
        dragOp = {
          kind: 'move-mark',
          markId: hitMark.id,
          startPt: pt,
          origMark: cloneMark(hitMark),
          historyBefore: captureHistoryState(),
          moved: false,
        };
        clearHover();
        drawSelection();
        renderToolbar();
        shot.setPointerCapture(event.pointerId);
        return;
      }
      if (selection?.kind === 'region' && selection.rect) {
        const r = selection.rect;
        if (pt.x >= r.x && pt.x <= r.x + r.width && pt.y >= r.y && pt.y <= r.y + r.height) {
          selectedMarkId = null;
          dragOp = {
            kind: 'move-region',
            startPt: pt,
            origRect: { ...r },
            historyBefore: captureHistoryState(),
            moved: false,
          };
          drawSelection();
          shot.setPointerCapture(event.pointerId);
          return;
        }
      }
      if (selectedMarkId) {
        selectedMarkId = null;
        drawSelection();
      }
      return;
    }

    if (activeTool === 'region') {
      if (selection?.kind === 'region' && selection.rect) {
        const r = selection.rect;
        if (pt.x >= r.x && pt.x <= r.x + r.width && pt.y >= r.y && pt.y <= r.y + r.height) {
          selectedMarkId = null;
          dragOp = {
            kind: 'move-region',
            startPt: pt,
            origRect: { ...r },
            historyBefore: captureHistoryState(),
            moved: false,
          };
          drawSelection();
          shot.setPointerCapture(event.pointerId);
          return;
        }
      }
      selectedMarkId = null;
      selectedCandidate = null;
      dragOp = {
        kind: 'draw-region',
        startPt: { x: clamp(pt.x, 0, 0.998), y: clamp(pt.y, 0, 0.998) },
        historyBefore: captureHistoryState(),
        moved: false,
      };
      shot.setPointerCapture(event.pointerId);
      return;
    }

    if (activeTool === 'pen') {
      selectedMarkId = null;
      draftMark = { id: makeMarkId(), kind: 'pen', color: activeColor, points: [pt] };
      dragOp = {
        kind: 'draw-mark',
        startPt: pt,
        historyBefore: captureHistoryState(),
        moved: false,
      };
      renderVectorCanvas();
      shot.setPointerCapture(event.pointerId);
      return;
    }

    if (['ellipse', 'arrow', 'highlight', 'redact'].includes(activeTool)) {
      selectedMarkId = null;
      draftMark = activeTool === 'arrow'
        ? { id: makeMarkId(), kind: 'arrow', color: activeColor, x1: pt.x, y1: pt.y, x2: pt.x, y2: pt.y }
        : { id: makeMarkId(), kind: activeTool, color: activeColor, x: pt.x, y: pt.y, w: 0, h: 0 };
      dragOp = {
        kind: 'draw-mark',
        startPt: pt,
        historyBefore: captureHistoryState(),
        moved: false,
      };
      shot.setPointerCapture(event.pointerId);
    }
  };

  const onCanvasPointerMove = (event) => {
    if (!editor || adjustingPage || canvasPanOp) return;
    const pt = normPoint(event);

    if (!dragOp) {
      if (!isHandActive()) updateHoverAtPoint(pt);
      return;
    }

    const dx = pt.x - dragOp.startPt.x;
    const dy = pt.y - dragOp.startPt.y;
    if (Math.hypot(dx, dy) > 0.002) dragOp.moved = true;

    if (dragOp.kind === 'draw-region') {
      const x = clamp(pt.x, 0, 0.998);
      const y = clamp(pt.y, 0, 0.998);
      const left = Math.min(x, dragOp.startPt.x);
      const top = Math.min(y, dragOp.startPt.y);
      selection = {
        kind: 'region',
        rect: {
          x: left,
          y: top,
          width: Math.max(0.002, Math.abs(x - dragOp.startPt.x)),
          height: Math.max(0.002, Math.abs(y - dragOp.startPt.y)),
        },
      };
      updateRetained();
      drawSelection();
      return;
    }

    if (dragOp.kind === 'move-region' && selection?.kind === 'region') {
      const r = dragOp.origRect;
      selection = {
        kind: 'region',
        rect: {
          x: clamp(r.x + dx, 0, Math.max(0, 1 - r.width)),
          y: clamp(r.y + dy, 0, Math.max(0, 1 - r.height)),
          width: r.width,
          height: r.height,
        },
      };
      updateRetained();
      drawSelection();
      return;
    }

    if (dragOp.kind === 'resize-region' && selection?.kind === 'region') {
      selection = {
        kind: 'region',
        rect: resizeRectByHandle(dragOp.origRect, dragOp.handle, dx, dy),
      };
      updateRetained();
      drawSelection();
      return;
    }

    if (dragOp.kind === 'move-mark') {
      const target = marks.find((m) => m.id === dragOp.markId);
      if (target) {
        const copy = cloneMark(dragOp.origMark);
        translateMark(copy, dx, dy);
        Object.assign(target, copy);
        renderVectorCanvas();
        drawSelection();
      }
      return;
    }

    if (dragOp.kind === 'resize-mark') {
      const target = marks.find((m) => m.id === dragOp.markId);
      if (!target) return;
      if (target.kind === 'arrow') {
        if (dragOp.handle === 'start') {
          target.x1 = clamp(dragOp.origMark.x1 + dx, 0, 1);
          target.y1 = clamp(dragOp.origMark.y1 + dy, 0, 1);
        } else {
          target.x2 = clamp(dragOp.origMark.x2 + dx, 0, 1);
          target.y2 = clamp(dragOp.origMark.y2 + dy, 0, 1);
        }
      } else if (target.kind === 'ellipse' || target.kind === 'highlight' || target.kind === 'redact') {
        const nextRect = resizeRectByHandle(dragOp.origBounds, dragOp.handle, dx, dy);
        target.x = nextRect.x;
        target.y = nextRect.y;
        target.w = nextRect.width;
        target.h = nextRect.height;
      } else if (target.kind === 'pen' && dragOp.origBounds) {
        const oldB = dragOp.origBounds;
        const nextB = resizeRectByHandle(oldB, dragOp.handle, dx, dy);
        target.points = (dragOp.origMark.points || []).map((origPt) => ({
          x: nextB.x + ((origPt.x - oldB.x) / Math.max(0.001, oldB.width)) * nextB.width,
          y: nextB.y + ((origPt.y - oldB.y) / Math.max(0.001, oldB.height)) * nextB.height,
        }));
      }
      renderVectorCanvas();
      drawSelection();
      return;
    }

    if (dragOp.kind === 'draw-mark' && draftMark) {
      if (draftMark.kind === 'pen') {
        draftMark.points.push(pt);
        dragOp.moved = true;
      } else if (draftMark.kind === 'arrow') {
        draftMark.x2 = pt.x;
        draftMark.y2 = pt.y;
      } else {
        draftMark.x = Math.min(dragOp.startPt.x, pt.x);
        draftMark.y = Math.min(dragOp.startPt.y, pt.y);
        draftMark.w = Math.abs(pt.x - dragOp.startPt.x);
        draftMark.h = Math.abs(pt.y - dragOp.startPt.y);
      }
      renderVectorCanvas();
    }
  };

  const onCanvasPointerUp = () => {
    if (!dragOp) return;
    const op = dragOp;
    dragOp = null;

    if (op.kind === 'draw-region') {
      if (op.moved && selection?.rect) {
        pushHistory(op.historyBefore);
        renderToolbar();
        renderEditor();
        drawSelection();
        setHint('区域已选择：可拖拽平移、拖动角点缩放或使用方向键像素微调。');
      }
      suppressNextClick = true;
      return;
    }

    if (op.kind === 'move-region' || op.kind === 'resize-region') {
      if (op.moved) {
        pushHistory(op.historyBefore);
        renderToolbar();
        setHint(op.kind === 'move-region' ? '已移动框选区域。' : '已缩放框选区域。');
      }
      suppressNextClick = true;
      return;
    }

    if (op.kind === 'move-mark' || op.kind === 'resize-mark') {
      if (op.moved) {
        pushHistory(op.historyBefore);
        renderToolbar();
        setHint(op.kind === 'move-mark' ? '已移动矢量批注。' : '已缩放矢量批注。');
      }
      suppressNextClick = true;
      return;
    }

    if (op.kind === 'draw-mark' && draftMark) {
      const finished = draftMark;
      draftMark = null;
      const isValid = finished.kind === 'pen'
        ? finished.points.length >= 2
        : finished.kind === 'arrow'
          ? Math.hypot(finished.x2 - finished.x1, finished.y2 - finished.y1) >= 0.008
          : Math.max(Math.abs(finished.w || 0), Math.abs(finished.h || 0)) >= 0.006;

      if (isValid) {
        pushHistory(op.historyBefore);
        marks.push(finished);
        if (finished.kind !== 'pen') selectedMarkId = finished.id;
        if (!selection) {
          selection = { kind: 'page' };
          updateRetained();
          renderEditor();
        }
        renderVectorCanvas();
        drawSelection();
        renderToolbar();
      } else {
        renderVectorCanvas();
      }
      suppressNextClick = true;
    }
  };

  const onCanvasPointerLeave = () => {
    if (!dragOp && hoverSource === 'canvas') clearHover('canvas');
  };

  const onCanvasDblClick = (event) => {
    if (!editor || activeTool !== 'select') return;
    const pt = normPoint(event);
    const hitText = [...marks].reverse().find((m) => m.kind === 'text' && hitTestMark(m, pt.x, pt.y));
    if (hitText) {
      openInlineTextEditor({ x: hitText.x, y: hitText.y }, hitText);
    }
  };

  const onCanvasClick = (event) => {
    if (suppressNextClick) {
      suppressNextClick = false;
      return;
    }
    if (!editor || adjustingPage || isHandActive() || activeTool !== 'select' || mode === 'region' || mode === 'page') return;
    if (event.target?.closest?.('.c-annotate-pin') || event.target?.closest?.('.c-annotate-text-editor') || event.target?.closest?.('.c-resize-handle')) return;

    const pt = normPoint(event);
    if (hoverSource === 'canvas' && hoveredCandidateId && hoverCandidates.length) {
      const cycled = hoverCandidates.find((item) => item.id === hoveredCandidateId);
      if (cycled) {
        chooseCandidate(cycled);
        return;
      }
    }
    const candidate = [...(editor.candidates || [])]
      .filter((item) => item.kind === mode && pt.x >= item.rect.x && pt.x <= item.rect.x + item.rect.width && pt.y >= item.rect.y && pt.y <= item.rect.y + item.rect.height)
      .sort((a, b) => a.rect.width * a.rect.height - b.rect.width * b.rect.height)[0];
    if (candidate) chooseCandidate(candidate);
  };

  const stopStagePan = () => {
    if (!canvasPanOp) return;
    const moved = canvasPanOp.moved;
    canvasPanOp = null;
    applyCanvasTransform();
    if (moved) {
      suppressNextClick = true;
      const t = setTimeout(() => { suppressNextClick = false; }, 0);
      t?.unref?.();
    }
  };

  const onStagePointerDown = (event) => {
    if (!editor || adjustingPage) return;
    if (event.target?.closest?.('.c-annotate-adjust-bar, .c-annotate-countdown-pill, .c-annotate-text-editor')) return;
    if (!isHandActive() && event.button !== 1) return;
    if (event.button !== 0 && event.button !== 1) return;
    event.preventDefault();
    canvasPanOp = {
      pointerId: event.pointerId ?? null,
      startX: Number(event.clientX) || 0,
      startY: Number(event.clientY) || 0,
      origPanX: canvasPanX,
      origPanY: canvasPanY,
      moved: false,
    };
    if (canvasPanOp.pointerId !== null && typeof stage.setPointerCapture === 'function') {
      try { stage.setPointerCapture(canvasPanOp.pointerId); } catch { /* ignore */ }
    }
    applyCanvasTransform();
  };

  const onStagePointerMove = (event) => {
    if (!canvasPanOp) return;
    if (canvasPanOp.pointerId !== null && event.pointerId !== undefined && event.pointerId !== canvasPanOp.pointerId) return;
    event.preventDefault();
    const dx = (Number(event.clientX) || 0) - canvasPanOp.startX;
    const dy = (Number(event.clientY) || 0) - canvasPanOp.startY;
    if (Math.hypot(dx, dy) > 2) canvasPanOp.moved = true;
    canvasPanX = canvasPanOp.origPanX + dx;
    canvasPanY = canvasPanOp.origPanY + dy;
    applyCanvasTransform();
  };

  const onStageWheel = (event) => {
    if (!editor || adjustingPage) return;
    if (event.ctrlKey || event.metaKey) {
      event.preventDefault();
      const deltaY = Number(event.deltaY) || 0;
      if (deltaY === 0) return;
      const factor = deltaY < 0 ? 1.15 : 1 / 1.15;
      setCanvasZoom(canvasZoom * factor, {
        clientX: Number(event.clientX),
        clientY: Number(event.clientY),
      });
      return;
    }
    if (canvasZoom > 1.01) {
      event.preventDefault();
      canvasPanX -= Number(event.deltaX) || 0;
      canvasPanY -= Number(event.deltaY) || 0;
      applyCanvasTransform();
    }
  };

  const onStageDblClick = (event) => {
    if (!editor || adjustingPage) return;
    if (event.target === stage) {
      resetCanvasTransform(true);
    }
  };

  shot.addEventListener('pointerdown', onCanvasPointerDown);
  shot.addEventListener('pointermove', onCanvasPointerMove);
  shot.addEventListener('pointerup', onCanvasPointerUp);
  shot.addEventListener('pointerleave', onCanvasPointerLeave);
  shot.addEventListener('dblclick', onCanvasDblClick);
  shot.addEventListener('click', onCanvasClick);
  stage.addEventListener('pointerdown', onStagePointerDown);
  stage.addEventListener('pointermove', onStagePointerMove);
  stage.addEventListener('pointerup', stopStagePan);
  stage.addEventListener('pointercancel', stopStagePan);
  stage.addEventListener('wheel', onStageWheel, { passive: false });
  stage.addEventListener('dblclick', onStageDblClick);

  const nudgeSelectedByKey = (event) => {
    if (!editor) return false;
    const w = Math.max(1, editor.image?.width || 1000);
    const hVal = Math.max(1, editor.image?.height || 600);
    const stepPx = event.shiftKey ? 10 : 1;
    const dx = event.key === 'ArrowLeft' ? -stepPx / w : event.key === 'ArrowRight' ? stepPx / w : 0;
    const dy = event.key === 'ArrowUp' ? -stepPx / hVal : event.key === 'ArrowDown' ? stepPx / hVal : 0;

    if (selectedMarkId) {
      const target = marks.find((m) => m.id === selectedMarkId);
      if (!target) return false;
      pushHistory();
      if (event.altKey && (target.kind === 'ellipse' || target.kind === 'highlight' || target.kind === 'redact')) {
        target.w = clamp(target.w + dx, 0.008, 1 - target.x);
        target.h = clamp(target.h + dy, 0.008, 1 - target.y);
      } else {
        translateMark(target, dx, dy);
      }
      renderVectorCanvas();
      drawSelection();
      renderToolbar();
      return true;
    }

    if (selection?.kind === 'region' && selection.rect) {
      pushHistory();
      const r = selection.rect;
      if (event.altKey) {
        r.width = clamp(r.width + dx, 1 / w, 1 - r.x);
        r.height = clamp(r.height + dy, 1 / hVal, 1 - r.y);
      } else {
        r.x = clamp(r.x + dx, 0, Math.max(0, 1 - r.width));
        r.y = clamp(r.y + dy, 0, Math.max(0, 1 - r.height));
      }
      updateRetained();
      drawSelection();
      renderToolbar();
      return true;
    }
    return false;
  };

  const deleteSelectedByKey = () => {
    if (!editor) return false;
    if (selectedMarkId) {
      const exists = marks.some((m) => m.id === selectedMarkId);
      if (!exists) return false;
      pushHistory();
      marks = marks.filter((m) => m.id !== selectedMarkId);
      selectedMarkId = null;
      renderVectorCanvas();
      drawSelection();
      renderToolbar();
      setHint('已删除选中的矢量批注。');
      return true;
    }
    if (selection?.kind === 'region' && selection.rect) {
      pushHistory();
      selection = null;
      updateRetained();
      drawSelection();
      renderToolbar();
      renderEditor();
      setHint('已清除框选区域。');
      return true;
    }
    return false;
  };

  const saveCurrent = () => saveDraft();
  const onQuickCapture = () => { if (!editor && ctx.isCurrent?.()) void startCapture(); };
  const onDelayedCaptureEvent = (event) => {
    if (!ctx.isCurrent?.()) return;
    const sec = Number(event?.detail?.seconds);
    void triggerDelayedCapture(DELAY_OPTIONS.includes(sec) ? sec : delaySeconds);
  };

  const onKeyDown = (event) => {
    if (!ctx.isCurrent?.()) return;

    if ((event.metaKey || event.ctrlKey) && event.key === 'Enter' && !event.altKey && !event.shiftKey) {
      event.preventDefault();
      void saveDraft();
      return;
    }

    if (event.key === 'Escape') {
      if (delaySelectDropdown?.isOpen?.() || severityDropdown?.isOpen?.() || queueHostDropdown?.isOpen?.()) {
        return;
      }
      if (workbenchNav.isPagePopoverOpen()) {
        event.preventDefault();
        event.stopPropagation();
        workbenchNav.closePagePopover({ restoreFocus: true });
        return;
      }
      if (textEditorNode) {
        event.preventDefault();
        event.stopPropagation();
        closeInlineTextEditor(false);
        return;
      }
      if (adjustingPage) {
        event.preventDefault();
        event.stopPropagation();
        void finishAdjustPageMode();
        return;
      }
      if (delayedTimer || countdownPill) {
        event.preventDefault();
        event.stopPropagation();
        void cancelDelayedCapture();
        return;
      }
      if (activeTool === 'hand') {
        event.preventDefault();
        setActiveTool('select');
        return;
      }
      if (selectedMarkId || activePinReviewId) {
        event.preventDefault();
        selectedMarkId = null;
        activePinReviewId = null;
        drawSelection();
        renderPins();
        syncIssueRowHighlight();
        return;
      }
      return;
    }

    const activeEl = event.target && event.target !== document ? event.target : document.activeElement;
    if (isTextInputElement(activeEl)) return;

    if (event.key === 'Enter' && adjustingPage && !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey) {
      event.preventDefault();
      event.stopPropagation();
      void finishAdjustPageMode();
      return;
    }

    const keyLower = String(event.key || '').toLowerCase();
    if (keyLower === 'v' && !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey) {
      event.preventDefault();
      void exitAnnotate('/workbench');
      return;
    }
    if (keyLower === 'h' && !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey && (editor || adjustingPage)) {
      event.preventDefault();
      toggleHandTool();
      return;
    }
    if ((event.code === 'Space' || event.key === ' ') && !event.metaKey && !event.ctrlKey && !event.altKey && editor && !adjustingPage && !textEditorNode) {
      event.preventDefault();
      if (!spacePanning) {
        spacePanning = true;
        clearHover();
        applyCanvasTransform();
      }
      return;
    }
    if (event.key === '0' && !event.altKey && !event.shiftKey && editor && !adjustingPage) {
      event.preventDefault();
      resetCanvasTransform(true);
      return;
    }
    if ((event.metaKey || event.ctrlKey) && !event.altKey) {
      if ((event.key === '+' || event.key === '=') && editor && !adjustingPage) {
        event.preventDefault();
        setCanvasZoom(canvasZoom + CANVAS_ZOOM_STEP, { announce: true });
        return;
      }
      if ((event.key === '-' || event.key === '_') && editor && !adjustingPage) {
        event.preventDefault();
        setCanvasZoom(canvasZoom - CANVAS_ZOOM_STEP, { announce: true });
        return;
      }
      if (keyLower === 'z' && !event.shiftKey) {
        if (undoStack.length) {
          event.preventDefault();
          undoAction();
        }
        return;
      }
      if ((keyLower === 'z' && event.shiftKey) || (keyLower === 'y' && !event.metaKey)) {
        if (redoStack.length) {
          event.preventDefault();
          redoAction();
        }
        return;
      }
    }

    if (event.key === 'Tab' && editor && !adjustingPage && activeTool === 'select' && hoverSource === 'canvas' && hoverCandidates.length > 1) {
      event.preventDefault();
      const delta = event.shiftKey ? -1 : 1;
      hoverCycleIndex = (hoverCycleIndex + delta + hoverCandidates.length) % hoverCandidates.length;
      const nextCand = hoverCandidates[hoverCycleIndex];
      hoveredCandidateId = nextCand.id;
      renderHoverOverlay();
      setHint(`层级穿透 ${hoverCycleIndex + 1}/${hoverCandidates.length}：${formatCandidateTag(nextCand)}（点击确认选中）`);
      return;
    }

    if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key) && !event.metaKey && !event.ctrlKey && !adjustingPage) {
      if (nudgeSelectedByKey(event)) {
        event.preventDefault();
      }
      return;
    }

    if ((event.key === 'Delete' || event.key === 'Backspace') && !event.metaKey && !event.ctrlKey && !event.altKey && !adjustingPage) {
      if (deleteSelectedByKey()) {
        event.preventDefault();
      }
    }
  };

  const onKeyUp = (event) => {
    if ((event.code === 'Space' || event.key === ' ') && spacePanning) {
      spacePanning = false;
      stopStagePan();
      applyCanvasTransform();
    }
  };

  const onWindowBlur = () => {
    if (spacePanning || canvasPanOp) {
      spacePanning = false;
      stopStagePan();
      applyCanvasTransform();
    }
  };

  const onWindowResize = () => {
    if (!ctx.isCurrent?.()) return;
    if (adjustingPage) {
      void window.stonemarkViewBridge?.flushCanvasBounds?.();
    } else {
      layoutAnnotateShot();
    }
  };

  const stageResizeObserver = typeof ResizeObserver === 'function'
    ? new ResizeObserver(() => onWindowResize())
    : null;
  stageResizeObserver?.observe?.(stage);

  document.addEventListener('keydown', onKeyDown, true);
  document.addEventListener('keyup', onKeyUp, true);
  window.addEventListener('blur', onWindowBlur);
  window.addEventListener('resize', onWindowResize);
  window.addEventListener('stonemark:quick-capture', onQuickCapture);
  window.addEventListener('stonemark:delayed-capture', onDelayedCaptureEvent);
  window.stonemarkSaveCurrent = saveCurrent;

  const unsubLocale = onLocaleChange(() => {
    if (!ctx.isCurrent?.()) return;
    renderPageTabs();
    renderContextBadges();
    renderToolbar();
  });

  let viewBridgeReady = false;
  const unsubViewBridge = typeof window.stonemarkViewBridge?.subscribe === 'function'
    ? window.stonemarkViewBridge.subscribe((nextSnap) => {
      if (!viewBridgeReady) {
        viewBridgeReady = true;
        return;
      }
      if (!ctx.isCurrent?.() || !adjustingPage || switching || capturing || exiting) return;
      const preview = nextSnap?.preview;
      if (!preview) return;
      if (syncPageContext({ pageId: preview.pageId || null, pagePath: preview.pagePath || null, preserveRetained: true })) {
        renderEditor();
      }
    })
    : null;

  const subscribeAdjustKey = window.stonemarkViewBridge?.onAnnotateAdjustKey || window.stonemarkDesktop?.onAnnotateAdjustKey;
  const unsubAnnotateAdjustKey = typeof subscribeAdjustKey === 'function'
    ? subscribeAdjustKey((payload) => {
      if (!ctx.isCurrent?.() || !adjustingPage) return;
      const code = payload?.code;
      if (code === 'Enter' || code === 'Escape') {
        void finishAdjustPageMode();
      }
    })
    : null;

  void window.stonemarkDesktop?.previewViewport?.().then((vp) => {
    if (vp?.mode && ctx.isCurrent?.()) {
      viewportInfo = vp;
      renderContextBadges();
    }
  }).catch(() => undefined);

  ctx.cleanup?.(() => {
    uiHost?.classList?.remove('c-annotate-focus');
    document.removeEventListener('keydown', onKeyDown, true);
    document.removeEventListener('keyup', onKeyUp, true);
    window.removeEventListener('blur', onWindowBlur);
    window.removeEventListener('resize', onWindowResize);
    window.removeEventListener('stonemark:quick-capture', onQuickCapture);
    window.removeEventListener('stonemark:delayed-capture', onDelayedCaptureEvent);
    stageResizeObserver?.disconnect?.();
    unsubLocale?.();
    unsubViewBridge?.();
    unsubAnnotateAdjustKey?.();
    delaySelectDropdown?.destroy?.();
    delaySelectDropdown = null;
    severityDropdown?.destroy?.();
    severityDropdown = null;
    queueHostDropdown?.destroy?.();
    queueHostDropdown = null;
    workbenchNav.cleanup();
    for (const freezeOwner of [...frozenOverlayOwners]) releaseOverlayCanvasFreeze(freezeOwner);
    hideCanvasFreezeFrame();
    clearAdjustPageUi();
    syncAnnotateAdjustMode(false, false);
    window.__stonemarkAnnotateActive = false;
    clearCountdown();
    closeInlineTextEditor(false);
    if (shutterTimer) { clearTimeout(shutterTimer); shutterTimer = null; }
    if (!saved) updateRetained();
    if (window.stonemarkSaveCurrent === saveCurrent) delete window.stonemarkSaveCurrent;
    shot.removeEventListener('pointerdown', onCanvasPointerDown);
    shot.removeEventListener('pointermove', onCanvasPointerMove);
    shot.removeEventListener('pointerup', onCanvasPointerUp);
    shot.removeEventListener('pointerleave', onCanvasPointerLeave);
    shot.removeEventListener('dblclick', onCanvasDblClick);
    shot.removeEventListener('click', onCanvasClick);
    stage.removeEventListener('pointerdown', onStagePointerDown);
    stage.removeEventListener('pointermove', onStagePointerMove);
    stage.removeEventListener('pointerup', stopStagePan);
    stage.removeEventListener('pointercancel', stopStagePan);
    stage.removeEventListener('wheel', onStageWheel);
    stage.removeEventListener('dblclick', onStageDblClick);
    if (preCapturedEditor?.editorId) {
      const unused = preCapturedEditor;
      preCapturedEditor = null;
      void window.stonemarkDesktop?.endReview?.(unused.editorId)?.catch?.(() => undefined);
    }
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

  renderPageTabs();
  renderContextBadges();
  renderToolbar();
  renderEditor();
  renderEvidenceStrip();
  if (preCapturedEditor && !requestedDelay) {
    await startCapture();
    if (ctx.isCurrent?.()) await renderQueue();
  } else {
    await renderQueue();
    if (ctx.isCurrent?.()) {
      if (requestedDelay) await triggerDelayedCapture(requestedDelay);
      else await startCapture();
    }
  }
}
