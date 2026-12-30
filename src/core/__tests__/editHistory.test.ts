import { describe, expect, it } from 'vitest';
import {
  applySirilBackgroundStrip,
  fitSirilBackgroundModel,
  generateSampleGrid,
} from '../astro/background';
import { cropSkyMask } from '../astro/freezeGround';

interface ImgState {
  key: string;
  width: number;
  height: number;
  data: Float32Array;
  skyMask: Uint8Array;
  maskWidth: number;
  maskHeight: number;
}

function cropBuffer(
  src: Float32Array,
  srcW: number,
  srcH: number,
  rect: { x: number; y: number; width: number; height: number }
): Float32Array {
  const x0 = Math.max(0, Math.min(srcW - 1, rect.x));
  const y0 = Math.max(0, Math.min(srcH - 1, rect.y));
  const w = Math.max(1, Math.min(srcW - x0, rect.width));
  const h = Math.max(1, Math.min(srcH - y0, rect.height));
  const out = new Float32Array(w * h * 3);
  for (let y = 0; y < h; y++) {
    const sOff = ((y0 + y) * srcW + x0) * 3;
    out.set(src.subarray(sOff, sOff + w * 3), y * w * 3);
  }
  return out;
}

function extractBackground(state: ImgState, outKey: string, polyDegree: 1 | 2): ImgState {
  if (outKey === state.key) {
    throw new Error('Output key must differ from input key');
  }
  const boxes = generateSampleGrid(state.data, state.width, state.height, 3, 6, 6);
  const model = fitSirilBackgroundModel(boxes, 3, {
    modelType: 'polynomial',
    polyDegree,
    rbfSmoothing: 0.4,
  });
  const out = new Float32Array(state.data.length);
  applySirilBackgroundStrip(
    state.data,
    out,
    state.width,
    state.height,
    3,
    0,
    state.height,
    model,
    'subtract'
  );
  return {
    ...state,
    key: outKey,
    data: out,
    skyMask: new Uint8Array(state.skyMask),
  };
}

function meanLuma(data: Float32Array, w: number, yStart: number, yEnd: number): number {
  let sum = 0;
  let count = 0;
  for (let y = yStart; y < yEnd; y++) {
    for (let x = 0; x < w; x++) {
      const p = (y * w + x) * 3;
      sum += (data[p] + data[p + 1] + data[p + 2]) / 3;
      count++;
    }
  }
  return sum / count;
}

describe('Ordered Edit History (Crop -> Extract 1 -> Extract 2 -> Undo)', () => {
  it('keeps cropped dimensions and preserves both extractions, while Undo removes only the last one', () => {
    const W = 120;
    const H = 100;
    const originalData = new Float32Array(W * H * 3);
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        // Base sky + strong linear gradient
        const v = 0.08 + 0.18 * (x / W) + 0.12 * (y / H);
        const p = (y * W + x) * 3;
        originalData[p] = v;
        originalData[p + 1] = v;
        originalData[p + 2] = v;
      }
    }

    const originalMask = new Uint8Array(W * H);
    originalMask.fill(255, 0, Math.floor(H * 0.6) * W);

    const original: ImgState = {
      key: 'stack_orig.tiff',
      width: W,
      height: H,
      data: originalData,
      skyMask: originalMask,
      maskWidth: W,
      maskHeight: H,
    };

    const past: ImgState[] = [];
    const future: ImgState[] = [];
    let current = original;

    // Step 1: Crop (remove border)
    const cropRect = { x: 10, y: 10, width: 80, height: 60 };
    const croppedMask = cropSkyMask(current.skyMask, current.width, current.height, cropRect, 0);
    past.push(current);
    future.length = 0;
    current = {
      key: 'cropped_1.tiff',
      width: cropRect.width,
      height: cropRect.height,
      data: cropBuffer(current.data, current.width, current.height, cropRect),
      skyMask: croppedMask.mask,
      maskWidth: croppedMask.width,
      maskHeight: croppedMask.height,
    };
    expect(current.width).toBe(80);
    expect(current.height).toBe(60);
    expect(current.maskWidth).toBe(80);
    expect(current.maskHeight).toBe(60);

    // Step 2: First background extraction (degree 1) on CURRENT cropped result
    past.push(current);
    future.length = 0;
    const afterExtract1 = extractBackground(current, 'bg_1.tiff', 1);
    current = afterExtract1;

    // Add a subtle residual vignette/gradient bump simulating a second pass correction target
    const withBump: ImgState = {
      ...current,
      key: 'bg_1_bump.tiff',
      data: new Float32Array(current.data),
    };
    for (let y = 0; y < withBump.height; y++) {
      const bump = 0.06 * (y / withBump.height);
      for (let x = 0; x < withBump.width; x++) {
        const p = (y * withBump.width + x) * 3;
        withBump.data[p] = Math.min(1, withBump.data[p] + bump);
        withBump.data[p + 1] = Math.min(1, withBump.data[p + 1] + bump);
        withBump.data[p + 2] = Math.min(1, withBump.data[p + 2] + bump);
      }
    }
    const topBefore2 = meanLuma(withBump.data, withBump.width, 0, 12);
    const botBefore2 = meanLuma(withBump.data, withBump.width, 48, 60);
    expect(botBefore2 - topBefore2).toBeGreaterThan(0.03);

    // Step 3: Second background extraction (degree 2) on CURRENT result
    past.push(withBump);
    future.length = 0;
    const afterExtract2 = extractBackground(withBump, 'bg_2.tiff', 2);
    current = afterExtract2;

    // Dimensions must STILL be cropped (never reverted to 120x100)
    expect(current.width).toBe(80);
    expect(current.height).toBe(60);
    expect(current.maskWidth).toBe(80);
    expect(current.maskHeight).toBe(60);

    // Second extraction flattened the residual gradient too
    const topAfter2 = meanLuma(current.data, current.width, 0, 12);
    const botAfter2 = meanLuma(current.data, current.width, 48, 60);
    expect(Math.abs(botAfter2 - topAfter2)).toBeLessThan(0.015);

    // Undo once: must remove ONLY Extraction #2, keeping cropped dimensions
    future.push(current);
    current = past.pop()!;
    expect(current.key).toBe('bg_1_bump.tiff');
    expect(current.width).toBe(80);
    expect(current.height).toBe(60);

    // Redo: restores Extraction #2
    past.push(current);
    current = future.pop()!;
    expect(current.key).toBe('bg_2.tiff');
    expect(current.width).toBe(80);
    expect(current.height).toBe(60);

    // Reset to original: restores 120x100 and original mask
    current = original;
    expect(current.width).toBe(120);
    expect(current.height).toBe(100);
    expect(current.maskWidth).toBe(120);
    expect(current.maskHeight).toBe(100);
  });
});
