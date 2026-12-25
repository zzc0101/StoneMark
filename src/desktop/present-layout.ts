import { computeCanvasLayout, computeFitScale, type CanvasBounds, type CanvasLayout } from './canvas-zoom.js';
import type { ViewportMode, ViewportPreference } from './viewport.js';

export type PresentDisplayMode = 'fill' | 'device';
export type PresentOverlayMode = 'hidden' | 'collapsed' | 'expanded' | 'directory' | 'scenarios';

export type PresentOverlayLayoutRequest = {
  mode: PresentOverlayMode;
  width?: number;
  height?: number;
};

export type PresentCanvasLayoutResult = {
  layout: CanvasLayout;
  responsiveNative: boolean;
  effectiveMode: ViewportMode;
  targetWidth: number;
  targetHeight: number;
  displayMode: PresentDisplayMode;
  canToggleDisplayMode: boolean;
};

const NARROW_DEVICE_MAX_WIDTH = 960;

/**
 * 判断当前工作区视口偏好是否属于移动端或窄屏自定义原型。
 * 这类原型在演示模式下默认以真实设备尺寸居中展示，避免强行拉宽破坏布局。
 */
export function isNarrowDeviceViewport(viewport: ViewportPreference): boolean {
  if (viewport.mode === 'mobile') return true;
  if (viewport.mode === 'custom') {
    const width = Number(viewport.width);
    return Number.isFinite(width) && width > 0 && width <= NARROW_DEVICE_MAX_WIDTH;
  }
  return false;
}

/**
 * 推导进入演示模式时的默认画面展示策略：
 * - 移动端 / 窄屏自定义原型：默认 'device'（真实设备尺寸居中）
 * - 桌面 / 响应式 / 宽屏原型：默认 'fill'（100% 铺满全屏视口）
 */
export function resolveDefaultPresentDisplayMode(viewport: ViewportPreference): PresentDisplayMode {
  return isNarrowDeviceViewport(viewport) ? 'device' : 'fill';
}

/**
 * 是否在悬浮控制栏中展示「铺满视口 / 按设备尺寸」切换按钮。
 * 移动端与自定义固定视口原型始终支持一键切换。
 */
export function supportsPresentDeviceToggle(viewport: ViewportPreference): boolean {
  return viewport.mode === 'mobile' || viewport.mode === 'custom';
}

function resolveDeviceTargetSize(viewport: ViewportPreference): { width: number; height: number; mode: ViewportMode } {
  if (viewport.mode === 'mobile') {
    return {
      width: Math.max(240, Math.round(viewport.width ?? 390)),
      height: Math.max(240, Math.round(viewport.height ?? 844)),
      mode: 'mobile',
    };
  }
  if (viewport.mode === 'custom') {
    return {
      width: Math.max(240, Math.round(viewport.width ?? 1280)),
      height: Math.max(240, Math.round(viewport.height ?? 800)),
      mode: 'custom',
    };
  }
  return {
    width: Math.max(240, Math.round(viewport.width ?? 1440)),
    height: Math.max(240, Math.round(viewport.height ?? 900)),
    mode: 'desktop',
  };
}

/**
 * 计算演示模式下的原型画布布局：
 * - 'fill'：采用 responsiveNative = true，视口宽高严格等于屏幕可用 bounds，scale = 1，无边框留白。
 * - 'device'：按真实设备尺寸居中排布，保留极小呼吸边距并在小窗口下等比自适应缩小。
 */
export function computePresentCanvasLayout(
  bounds: CanvasBounds,
  viewport: ViewportPreference,
  displayMode: PresentDisplayMode,
): PresentCanvasLayoutResult {
  const safeW = Math.max(1, Math.round(bounds.width));
  const safeH = Math.max(1, Math.round(bounds.height));
  const normalizedBounds: CanvasBounds = {
    x: Math.round(bounds.x),
    y: Math.round(bounds.y),
    width: safeW,
    height: safeH,
  };
  const canToggleDisplayMode = supportsPresentDeviceToggle(viewport);

  if (displayMode === 'device') {
    const target = resolveDeviceTargetSize(viewport);
    const padX = Math.min(24, Math.max(12, Math.floor(safeW * 0.025)));
    const padY = Math.min(20, Math.max(12, Math.floor(safeH * 0.025)));
    const innerW = Math.max(1, safeW - padX * 2);
    const innerH = Math.max(1, safeH - padY * 2);
    const scale = computeFitScale(innerW, innerH, target.width, target.height, 1);
    const layout = computeCanvasLayout(normalizedBounds, target.width, target.height, scale, 0, 0);
    return {
      layout,
      responsiveNative: false,
      effectiveMode: target.mode,
      targetWidth: target.width,
      targetHeight: target.height,
      displayMode: 'device',
      canToggleDisplayMode,
    };
  }

  const relRect: CanvasBounds = { x: 0, y: 0, width: safeW, height: safeH };
  const layout: CanvasLayout = {
    clipBounds: normalizedBounds,
    viewBounds: relRect,
    visibleBounds: relRect,
    cropOffsetX: 0,
    cropOffsetY: 0,
    renderMode: 'emulation',
    viewportWidth: safeW,
    viewportHeight: safeH,
    displayScale: 1,
    emulationScale: 1,
    zoomFactor: 1,
    panX: 0,
    panY: 0,
  };

  return {
    layout,
    responsiveNative: true,
    effectiveMode: 'responsive',
    targetWidth: safeW,
    targetHeight: safeH,
    displayMode: 'fill',
    canToggleDisplayMode,
  };
}

function clampInt(value: number, min: number, max: number): number {
  const safeMax = Math.max(min, max);
  const rounded = Math.round(value);
  return Math.max(min, Math.min(safeMax, rounded));
}

function sanitizeOptionalMeasure(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return null;
  return Math.ceil(value);
}

/**
 * 计算独立透明悬浮控制栏 WebContentsView 的精准矩形区域。
 * 严格底部居中并按当前展开状态收敛尺寸，确保屏幕其余区域 100% 直通底层原型交互。
 */
export function computePresentOverlayBounds(
  stageBounds: CanvasBounds,
  request: PresentOverlayLayoutRequest,
): CanvasBounds {
  const stageW = Math.max(1, Math.round(stageBounds.width));
  const stageH = Math.max(1, Math.round(stageBounds.height));
  const stageX = Math.round(stageBounds.x);
  const stageY = Math.round(stageBounds.y);
  const maxW = Math.max(1, stageW - 16);
  const maxH = Math.max(1, stageH - 12);

  const measuredW = sanitizeOptionalMeasure(request.width);
  const measuredH = sanitizeOptionalMeasure(request.height);

  let width: number;
  let height: number;

  switch (request.mode) {
    case 'hidden': {
      // 底边居中极薄隐形唤醒条（约 10px 高，仅占底边极小居中区域）
      width = clampInt(measuredW ?? 168, Math.min(96, stageW), Math.min(220, stageW));
      height = clampInt(measuredH ?? 10, Math.min(8, stageH), Math.min(14, stageH));
      break;
    }
    case 'collapsed': {
      // 默认收起态微缩胶囊（精准收敛到胶囊自身加少量阴影留白，底边留 14px 呼吸距）
      width = clampInt(measuredW ?? 128, Math.min(88, maxW), Math.min(240, maxW));
      height = clampInt(measuredH ?? 56, Math.min(44, maxH), Math.min(72, maxH));
      break;
    }
    case 'expanded': {
      // 悬停/点击展开态：底部居中悬浮 Dock（含上方 tooltip 显示安全余量）
      width = clampInt(measuredW ?? 440, Math.min(220, maxW), Math.min(720, maxW));
      height = clampInt(measuredH ?? 102, Math.min(72, maxH), Math.min(132, maxH));
      break;
    }
    case 'directory': {
      // 页面目录向上展开态：包裹底部 Dock + 上方居中搜索目录弹层
      width = clampInt(measuredW ?? 440, Math.min(320, maxW), Math.min(720, maxW));
      height = clampInt(measuredH ?? 460, Math.min(220, maxH), Math.min(540, maxH));
      break;
    }
    case 'scenarios': {
      // 场景选择弹层向上展开态：包裹底部 Dock + 上方场景列表
      width = clampInt(measuredW ?? 440, Math.min(280, maxW), Math.min(720, maxW));
      height = clampInt(measuredH ?? 290, Math.min(180, maxH), Math.min(400, maxH));
      break;
    }
  }

  const finalW = Math.max(1, Math.min(stageW, width));
  const finalH = Math.max(1, Math.min(stageH, height));
  const x = stageX + Math.max(0, Math.floor((stageW - finalW) / 2));
  const y = stageY + Math.max(0, stageH - finalH);

  return { x, y, width: finalW, height: finalH };
}
