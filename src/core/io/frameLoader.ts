import type { FrameMetadata, ImageFormat } from '../../types/stacking';
import {
  openOpfsWriter,
  readOpfsRowRange,
} from '../storage/opfsCache';
import {
  parseTiffHeader,
  readTiffRowRange,
  type ParsedTiffInfo,
} from '../tiff/tiffReader';

export interface LoadedFrameContext {
  metadata: FrameMetadata;
  tiffInfo?: ParsedTiffInfo;
  opfsKey?: string;
}

export function detectImageFormat(file: File): ImageFormat {
  const name = file.name.toLowerCase();
  if (name.endsWith('.tif') || name.endsWith('.tiff') || file.type === 'image/tiff') {
    return 'tiff';
  }
  if (name.endsWith('.png') || file.type === 'image/png') {
    return 'png';
  }
  return 'jpeg';
}

/**
 * Inspects a file's header (without loading full image into RAM for TIFFs).
 */
export async function inspectFrameMetadata(file: File): Promise<{
  metadata: FrameMetadata;
  tiffInfo?: ParsedTiffInfo;
}> {
  const format = detectImageFormat(file);
  if (format === 'tiff') {
    const tiffInfo = await parseTiffHeader(file);
    return { metadata: tiffInfo.metadata, tiffInfo };
  }

  // JPEG / PNG: decode dimensions via createImageBitmap
  const bmp = await createImageBitmap(file);
  const width = bmp.width;
  const height = bmp.height;
  bmp.close();

  return {
    metadata: {
      width,
      height,
      channels: 3,
      bitDepth: 8,
      format,
      compression: 0,
      canStreamRowsDirectly: false,
      color: {
        photometric: 2,
        samplesPerPixel: 3,
        bitsPerSample: 8,
      },
    },
  };
}

/**
 * Caches a non-streamable frame (compressed/tiled TIFF, JPEG, PNG) into OPFS as Uint16 RGB/Gray
 * in horizontal chunks so peak RAM stays low.
 */
export async function cacheFrameToOpfs(
  file: File,
  opfsKey: string,
  meta: FrameMetadata,
  tiffInfo?: ParsedTiffInfo
): Promise<void> {
  const writable = await openOpfsWriter(opfsKey);
  try {
    if (tiffInfo) {
      const chunkRows = 256;
      for (let y = 0; y < meta.height; y += chunkRows) {
        const yEnd = Math.min(meta.height, y + chunkRows);
        const f32 = await readTiffRowRange(file, tiffInfo, y, yEnd);
        const u16 = new Uint16Array(f32.length);
        for (let i = 0; i < f32.length; i++) {
          const v = f32[i] < 0 ? 0 : f32[i] > 1 ? 1 : f32[i];
          u16[i] = Math.round(v * 65535);
        }
        await writable.write(new Uint8Array(u16.buffer, u16.byteOffset, u16.byteLength));
      }
    } else {
      // JPEG / PNG via createImageBitmap + OffscreenCanvas in row chunks
      const bmp = await createImageBitmap(file);
      try {
        const chunkRows = 256;
        const canvas = new OffscreenCanvas(meta.width, Math.min(chunkRows, meta.height));
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        if (!ctx) throw new Error('Failed to acquire OffscreenCanvas 2D context');

        for (let y = 0; y < meta.height; y += chunkRows) {
          const rows = Math.min(chunkRows, meta.height - y);
          if (canvas.height !== rows) canvas.height = rows;
          ctx.clearRect(0, 0, meta.width, rows);
          ctx.drawImage(bmp, 0, y, meta.width, rows, 0, 0, meta.width, rows);
          const imgData = ctx.getImageData(0, 0, meta.width, rows).data;
          const u16 = new Uint16Array(meta.width * rows * 3);
          for (let p = 0, s = 0, d = 0; p < meta.width * rows; p++, s += 4, d += 3) {
            u16[d] = imgData[s] * 257;
            u16[d + 1] = imgData[s + 1] * 257;
            u16[d + 2] = imgData[s + 2] * 257;
          }
          await writable.write(new Uint8Array(u16.buffer, u16.byteOffset, u16.byteLength));
        }
      } finally {
        bmp.close();
      }
    }
  } finally {
    await writable.close();
  }
}

/**
 * Reads a horizontal row range [startRow, endRow) as normalized [0..1] Float32Array.
 * Uses direct File.slice() for uncompressed stripped TIFFs, or OPFS for cached frames.
 */
export async function readFrameRowRange(
  file: File,
  meta: FrameMetadata,
  startRow: number,
  endRow: number,
  tiffInfo?: ParsedTiffInfo,
  opfsKey?: string
): Promise<Float32Array> {
  const clampedStart = Math.max(0, startRow);
  const clampedEnd = Math.min(meta.height, endRow);
  if (clampedEnd <= clampedStart) return new Float32Array(0);

  if (opfsKey && !meta.canStreamRowsDirectly) {
    return readOpfsRowRange(opfsKey, meta.width, meta.channels, clampedStart, clampedEnd);
  }

  if (tiffInfo) {
    return readTiffRowRange(file, tiffInfo, clampedStart, clampedEnd);
  }

  throw new Error(`Cannot read row range for ${file.name}: no TIFF info or OPFS cache`);
}

/**
 * Builds a downsampled RGB Float32Array preview (max dimension `maxDim`) by sampling rows.
 */
export async function buildDownsampledPreview(
  file: File,
  meta: FrameMetadata,
  tiffInfo?: ParsedTiffInfo,
  opfsKey?: string,
  maxDim = 1200
): Promise<{ width: number; height: number; rgbFloat: Float32Array }> {
  const scale = Math.min(1, maxDim / Math.max(meta.width, meta.height));
  const dstW = Math.max(1, Math.round(meta.width * scale));
  const dstH = Math.max(1, Math.round(meta.height * scale));
  const rgbFloat = new Float32Array(dstW * dstH * 3);

  const chunkRows = 128;
  for (let dy = 0; dy < dstH; ) {
    const sy0 = Math.floor((dy / dstH) * meta.height);
    const syEnd = Math.min(meta.height, sy0 + chunkRows);
    const rowData = await readFrameRowRange(file, meta, sy0, syEnd, tiffInfo, opfsKey);

    while (dy < dstH) {
      const sy = Math.floor((dy / dstH) * meta.height);
      if (sy >= syEnd) break;
      const localY = sy - sy0;
      for (let dx = 0; dx < dstW; dx++) {
        const sx = Math.floor((dx / dstW) * meta.width);
        const srcBase = (localY * meta.width + sx) * meta.channels;
        const dstBase = (dy * dstW + dx) * 3;
        if (meta.channels === 1) {
          const v = rowData[srcBase];
          rgbFloat[dstBase] = v;
          rgbFloat[dstBase + 1] = v;
          rgbFloat[dstBase + 2] = v;
        } else {
          rgbFloat[dstBase] = rowData[srcBase];
          rgbFloat[dstBase + 1] = rowData[srcBase + 1];
          rgbFloat[dstBase + 2] = rowData[srcBase + 2];
        }
      }
      dy++;
    }
  }

  return { width: dstW, height: dstH, rgbFloat };
}
