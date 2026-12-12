export type ViewportMode = 'responsive' | 'desktop' | 'mobile' | 'custom';
export type ViewportZoom = 'fit' | 25 | 50 | 75 | 100;
export type ViewportPreference = { mode: ViewportMode; width?: number; height?: number; zoom: ViewportZoom };
export type CanvasArtboardRect = { x: number; y: number; width: number; height: number };
export type ViewportState = {
  mode: ViewportMode;
  width: number;
  height: number;
  zoom: ViewportZoom;
  displayScale: number;
  isCustomZoom?: boolean;
  panX?: number;
  panY?: number;
  isPanned?: boolean;
  handMode?: boolean;
  artboardRect?: CanvasArtboardRect;
  stageSize?: { width: number; height: number };
};

export function validateViewport(value: unknown): ViewportPreference {
  if (!value || typeof value !== 'object') throw new Error('预览尺寸设置无效');
  const input = value as Record<string, unknown>;
  const mode = input.mode;
  const zoom = input.zoom;
  if (!['responsive', 'desktop', 'mobile', 'custom'].includes(String(mode))) throw new Error('预览尺寸模式无效');
  if (!['fit', 25, 50, 75, 100].includes(zoom as never)) throw new Error('预览显示比例无效');
  if (mode === 'responsive') return { mode: 'responsive', zoom: 'fit' };
  if (mode === 'desktop') return { mode: 'desktop', width: 1440, height: 900, zoom: zoom as ViewportZoom };
  if (mode === 'mobile') return { mode: 'mobile', width: 390, height: 844, zoom: zoom as ViewportZoom };
  if (!Number.isSafeInteger(input.width) || !Number.isSafeInteger(input.height) || (input.width as number) < 240 || (input.width as number) > 2560 || (input.height as number) < 240 || (input.height as number) > 2560) throw new Error('自定义预览宽高需为 240–2560 的整数');
  return { mode: 'custom', width: input.width as number, height: input.height as number, zoom: zoom as ViewportZoom };
}
