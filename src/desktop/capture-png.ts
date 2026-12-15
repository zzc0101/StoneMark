export const MAX_CAPTURE_PNG_BYTES = 8 * 1024 * 1024;
export const DEFAULT_CAPTURE_MAX_STEPS = 8;
export const DEFAULT_CAPTURE_SCALE_FACTOR = 0.75;

export interface CapturableNativeImage {
  toPNG(): Buffer;
  getSize(): { width: number; height: number };
  resize(options: { width?: number; height?: number; quality?: 'good' | 'better' | 'best' }): CapturableNativeImage;
}

export interface CapturePngOptions {
  maxBytes?: number;
  maxSteps?: number;
  scaleFactor?: number;
  overflowMessage?: string;
}

export interface EncodedCapturePng {
  png: Buffer;
  width: number;
  height: number;
}

function readPngHeaderDimensions(png: Buffer): { width: number; height: number } | null {
  if (png.byteLength < 24) return null;
  if (png.toString('hex', 0, 8) !== '89504e470d0a1a0a') return null;
  if (png.toString('ascii', 12, 16) !== 'IHDR') return null;
  const width = png.readUInt32BE(16);
  const height = png.readUInt32BE(20);
  if (!width || !height) return null;
  return { width, height };
}

/**
 * 将 Electron NativeImage 编码为不超过体积上限的 PNG。
 * 在 macOS Retina (2x) 屏幕下若原始 PNG 超出 8 MiB，则按比例渐进降采样，
 * 并返回与最终 PNG 像素一致的宽高。
 */
export function encodeCapturePng(
  image: CapturableNativeImage,
  options: CapturePngOptions = {},
): EncodedCapturePng {
  const maxBytes = options.maxBytes ?? MAX_CAPTURE_PNG_BYTES;
  const maxSteps = options.maxSteps ?? DEFAULT_CAPTURE_MAX_STEPS;
  const scaleFactor = options.scaleFactor ?? DEFAULT_CAPTURE_SCALE_FACTOR;
  const overflowMessage = options.overflowMessage ?? '截图超过 8 MiB';

  let current = image;
  let png = Buffer.from(current.toPNG());

  for (let step = 0; png.byteLength > maxBytes && step < maxSteps; step += 1) {
    const size = current.getSize();
    if (size.width <= 1 && size.height <= 1) break;
    const nextWidth = size.width > 1
      ? Math.max(1, Math.min(size.width - 1, Math.floor(size.width * scaleFactor)))
      : 1;
    const nextHeight = size.height > 1
      ? Math.max(1, Math.min(size.height - 1, Math.floor(size.height * scaleFactor)))
      : 1;
    current = current.resize({ width: nextWidth, height: nextHeight });
    png = Buffer.from(current.toPNG());
  }

  if (png.byteLength > maxBytes) {
    throw new Error(overflowMessage);
  }

  const parsed = readPngHeaderDimensions(png);
  const fallbackSize = current.getSize();
  return {
    png,
    width: parsed?.width ?? fallbackSize.width,
    height: parsed?.height ?? fallbackSize.height,
  };
}
