export const MIN_CANVAS_SCALE = 0.25;
export const MAX_CANVAS_SCALE = 3;
export const CANVAS_ZOOM_PRESETS = [0.25, 0.33, 0.5, 0.67, 0.75, 0.85, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3] as const;
export const CANVAS_OVERFLOW_PAN_MARGIN = 64;

export type CanvasBounds = { x: number; y: number; width: number; height: number };

export type CanvasLayout = {
  clipBounds: CanvasBounds;
  viewBounds: CanvasBounds;
  visibleBounds: CanvasBounds;
  cropOffsetX: number;
  cropOffsetY: number;
  renderMode: 'emulation' | 'zoom-factor';
  viewportWidth: number;
  viewportHeight: number;
  displayScale: number;
  emulationScale: number;
  zoomFactor: number;
  panX: number;
  panY: number;
};

export type WheelZoomPayload = {
  deltaY: number;
  deltaMode: number;
  anchorX?: number;
  anchorY?: number;
  fromPreview?: boolean;
};

export function parseWheelZoomPayload(value: unknown): WheelZoomPayload | null {
  if (!value || typeof value !== 'object') return null;
  const input = value as Record<string, unknown>;
  const deltaY = Number(input.deltaY);
  if (!Number.isFinite(deltaY) || deltaY === 0) return null;
  const rawMode = input.deltaMode === undefined ? 0 : Number(input.deltaMode);
  const deltaMode = rawMode === 1 || rawMode === 2 ? rawMode : 0;
  const rawAnchorX = input.anchorX === undefined ? undefined : Number(input.anchorX);
  const rawAnchorY = input.anchorY === undefined ? undefined : Number(input.anchorY);
  const anchorX = rawAnchorX !== undefined && Number.isFinite(rawAnchorX) ? rawAnchorX : undefined;
  const anchorY = rawAnchorY !== undefined && Number.isFinite(rawAnchorY) ? rawAnchorY : undefined;
  const fromPreview = input.fromPreview === true ? true : undefined;
  return {
    deltaY,
    deltaMode,
    ...(anchorX !== undefined && anchorY !== undefined ? { anchorX, anchorY } : {}),
    ...(fromPreview ? { fromPreview: true } : {}),
  };
}

export function normalizeWheelDeltaY(deltaY: number, deltaMode = 0, emulationScale = 1): number {
  if (!Number.isFinite(deltaY) || deltaY === 0) return 0;
  if (deltaMode === 1) return deltaY * 33;
  if (deltaMode === 2) return deltaY * 300;
  const scaleFactor = Number.isFinite(emulationScale) && emulationScale > 0 ? emulationScale : 1;
  return deltaY * scaleFactor;
}

export function effectiveMinCanvasScale(minScale = MIN_CANVAS_SCALE): number {
  const floor = Number.isFinite(minScale) && minScale > 0 ? minScale : MIN_CANVAS_SCALE;
  return Math.max(0.1, Math.min(MIN_CANVAS_SCALE, floor));
}

export function clampCanvasScale(scale: number, minScale = MIN_CANVAS_SCALE): number {
  const lower = effectiveMinCanvasScale(minScale);
  if (!Number.isFinite(scale) || scale <= 0) return lower;
  return Math.max(lower, Math.min(MAX_CANVAS_SCALE, Math.round(scale * 10000) / 10000));
}

export function computeFitScale(
  boundsWidth: number,
  boundsHeight: number,
  targetWidth: number,
  targetHeight: number,
  maxScale = 1,
): number {
  if (!(boundsWidth > 0 && boundsHeight > 0 && targetWidth > 0 && targetHeight > 0)) return 1;
  return Math.max(0.1, Math.min(boundsWidth / targetWidth, boundsHeight / targetHeight, maxScale));
}

export function computeWheelZoomScale(
  currentScale: number,
  deltaY: number,
  deltaMode = 0,
  minScale = MIN_CANVAS_SCALE,
  emulationScale = 1,
): number {
  const lower = effectiveMinCanvasScale(minScale);
  const safeCurrent = Number.isFinite(currentScale) && currentScale > 0 ? currentScale : 1;
  const normalized = normalizeWheelDeltaY(deltaY, deltaMode, emulationScale);
  if (normalized === 0) return clampCanvasScale(safeCurrent, lower);
  const clampedDelta = Math.max(-240, Math.min(240, normalized));
  const factor = Math.exp(-clampedDelta * 0.0012);
  const isDiscreteStep = deltaMode !== 0 || Math.abs(clampedDelta) >= 20;
  if (!isDiscreteStep) {
    // 连续触控板/捏合（小幅 deltaMode === 0）按真实比例保留 4 位精度平滑缩放，避免强制 ±0.01 导致轻捏爆表
    const smooth = Math.round(safeCurrent * factor * 10000) / 10000;
    return Math.max(lower, Math.min(MAX_CANVAS_SCALE, smooth));
  }
  let next = Math.round(safeCurrent * factor * 100) / 100;
  if (Math.abs(next - safeCurrent) < 0.01) {
    next = Math.round((safeCurrent + (clampedDelta < 0 ? 0.01 : -0.01)) * 100) / 100;
  }
  return Math.max(lower, Math.min(MAX_CANVAS_SCALE, next));
}

export function stepCanvasZoom(
  currentScale: number,
  direction: 1 | -1,
  minScale = MIN_CANVAS_SCALE,
): number {
  const lower = effectiveMinCanvasScale(minScale);
  const safeCurrent = Number.isFinite(currentScale) && currentScale > 0 ? currentScale : 1;
  const epsilon = 0.005;
  if (direction > 0) {
    for (const preset of CANVAS_ZOOM_PRESETS) {
      if (preset > safeCurrent + epsilon) return Math.min(MAX_CANVAS_SCALE, preset);
    }
    return MAX_CANVAS_SCALE;
  }
  for (let i = CANVAS_ZOOM_PRESETS.length - 1; i >= 0; i -= 1) {
    const preset = CANVAS_ZOOM_PRESETS[i]!;
    if (preset < safeCurrent - epsilon) return Math.max(lower, preset);
  }
  return lower;
}

export function clampCanvasPan(
  stageWidth: number,
  stageHeight: number,
  artboardWidth: number,
  artboardHeight: number,
  panX: number,
  panY: number,
): { panX: number; panY: number } {
  const safeStageW = Math.max(1, Math.round(stageWidth));
  const safeStageH = Math.max(1, Math.round(stageHeight));
  const safeBoardW = Math.max(1, Math.round(artboardWidth));
  const safeBoardH = Math.max(1, Math.round(artboardHeight));
  const maxPanX = Math.ceil(Math.abs(safeBoardW - safeStageW) / 2) + (safeBoardW > safeStageW ? CANVAS_OVERFLOW_PAN_MARGIN : 0);
  const maxPanY = Math.ceil(Math.abs(safeBoardH - safeStageH) / 2) + (safeBoardH > safeStageH ? CANVAS_OVERFLOW_PAN_MARGIN : 0);
  const safeX = Number.isFinite(panX) ? panX : 0;
  const safeY = Number.isFinite(panY) ? panY : 0;
  return {
    panX: Math.round(Math.max(-maxPanX, Math.min(maxPanX, safeX))),
    panY: Math.round(Math.max(-maxPanY, Math.min(maxPanY, safeY))),
  };
}

export function computeZoomPanOffset(options: {
  stageWidth: number;
  stageHeight: number;
  oldScale: number;
  newScale: number;
  oldPanX: number;
  oldPanY: number;
  anchorX?: number;
  anchorY?: number;
}): { panX: number; panY: number } {
  const { stageWidth, stageHeight, oldScale, newScale, oldPanX, oldPanY } = options;
  if (!(oldScale > 0 && newScale > 0 && stageWidth > 0 && stageHeight > 0)) {
    return { panX: 0, panY: 0 };
  }
  const anchorX = Number.isFinite(options.anchorX) ? options.anchorX! : stageWidth / 2;
  const anchorY = Number.isFinite(options.anchorY) ? options.anchorY! : stageHeight / 2;
  const ratio = newScale / oldScale;
  return {
    panX: Math.round((anchorX - stageWidth / 2) * (1 - ratio) + oldPanX * ratio),
    panY: Math.round((anchorY - stageHeight / 2) * (1 - ratio) + oldPanY * ratio),
  };
}

export function clipCanvasViewBounds(
  stageWidth: number,
  stageHeight: number,
  viewBounds: CanvasBounds,
  scale: number,
): { visibleBounds: CanvasBounds; cropOffsetX: number; cropOffsetY: number } {
  const safeStageW = Math.max(0, Math.round(stageWidth));
  const safeStageH = Math.max(0, Math.round(stageHeight));
  const safeScale = Number.isFinite(scale) && scale > 0 ? scale : 1;
  const left = Math.max(0, Math.min(safeStageW, viewBounds.x));
  const top = Math.max(0, Math.min(safeStageH, viewBounds.y));
  const right = Math.max(left, Math.min(safeStageW, viewBounds.x + viewBounds.width));
  const bottom = Math.max(top, Math.min(safeStageH, viewBounds.y + viewBounds.height));
  const cropLeftPx = Math.max(0, left - viewBounds.x);
  const cropTopPx = Math.max(0, top - viewBounds.y);
  return {
    visibleBounds: { x: left, y: top, width: right - left, height: bottom - top },
    cropOffsetX: cropLeftPx > 0 ? Math.round((cropLeftPx / safeScale) * 100) / 100 : 0,
    cropOffsetY: cropTopPx > 0 ? Math.round((cropTopPx / safeScale) * 100) / 100 : 0,
  };
}

export function computeCanvasLayout(
  bounds: CanvasBounds,
  targetWidth: number,
  targetHeight: number,
  desiredScale: number,
  panX = 0,
  panY = 0,
): CanvasLayout {
  const safeTargetW = Math.max(1, Math.round(targetWidth));
  const safeTargetH = Math.max(1, Math.round(targetHeight));
  const scale = Math.max(0.1, Math.min(MAX_CANVAS_SCALE, Number.isFinite(desiredScale) && desiredScale > 0 ? desiredScale : 1));
  const displayWidth = Math.max(1, Math.round(safeTargetW * scale));
  const displayHeight = Math.max(1, Math.round(safeTargetH * scale));
  const clampedPan = clampCanvasPan(bounds.width, bounds.height, displayWidth, displayHeight, panX, panY);
  const centeredX = Math.floor((bounds.width - displayWidth) / 2);
  const centeredY = Math.floor((bounds.height - displayHeight) / 2);
  const viewBounds: CanvasBounds = {
    x: centeredX + clampedPan.panX,
    y: centeredY + clampedPan.panY,
    width: displayWidth,
    height: displayHeight,
  };
  const { visibleBounds, cropOffsetX, cropOffsetY } = clipCanvasViewBounds(bounds.width, bounds.height, viewBounds, scale);

  return {
    clipBounds: { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height },
    viewBounds,
    visibleBounds,
    cropOffsetX,
    cropOffsetY,
    renderMode: 'emulation',
    viewportWidth: safeTargetW,
    viewportHeight: safeTargetH,
    displayScale: scale,
    emulationScale: scale,
    zoomFactor: 1,
    panX: clampedPan.panX,
    panY: clampedPan.panY,
  };
}
