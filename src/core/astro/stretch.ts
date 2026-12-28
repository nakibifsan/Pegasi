import { applyBackgroundExtractionStrip, fitBackgroundModel, type BackgroundModel } from './background';

export interface StretchParams {
  shadows: [number, number, number];
  midtones: [number, number, number];
}

/**
 * Midtone Transfer Function (MTF) used for preview and optional stretched export.
 */
export function mtf(x: number, m: number): number {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  if (m <= 0) return 0;
  if (m >= 1) return 1;
  return ((m - 1) * x) / ((2 * m - 1) * x - m);
}

/**
 * Computes auto-stretch parameters (shadows clip `c0` and midtone balance `m`)
 * per channel from an RGB Float32Array.
 */
export function computeAutoStretchParams(
  rgbFloat: Float32Array,
  width: number,
  height: number,
  targetBg = 0.2
): StretchParams {
  const pixelCount = width * height;
  const step = Math.max(1, Math.floor(pixelCount / 15000));
  const clampedTarget = Math.max(0.03, Math.min(0.65, targetBg));
  const shadowsSigma = -2.8;

  const shadows: [number, number, number] = [0, 0, 0];
  const midtones: [number, number, number] = [0.5, 0.5, 0.5];

  for (let ch = 0; ch < 3; ch++) {
    const samples: number[] = [];
    for (let p = 0; p < pixelCount; p += step) {
      samples.push(rgbFloat[p * 3 + ch]);
    }
    samples.sort((a, b) => a - b);
    const mid = samples.length >> 1;
    const median = samples[mid] ?? 0;

    const devs = samples.map((v) => Math.abs(v - median)).sort((a, b) => a - b);
    const mad = Math.max(1e-5, 1.4826 * (devs[mid] ?? 0.001));

    const c0 = Math.max(0, median + shadowsSigma * mad);
    const x = Math.max(1e-5, Math.min(0.999, median - c0));
    const solvedM = ((clampedTarget - 1) * x) / ((2 * clampedTarget - 1) * x - clampedTarget);
    shadows[ch] = c0;
    midtones[ch] = Math.max(0.0005, Math.min(0.999, Number.isFinite(solvedM) ? solvedM : 0.25));
  }

  return { shadows, midtones };
}

/**
 * Applies auto-stretch parameters to a Float32Array strip in-place.
 */
export function applyAutoStretchToStrip(
  data: Float32Array,
  channels: number,
  params: StretchParams
): void {
  const pixelCount = Math.floor(data.length / channels);
  for (let p = 0; p < pixelCount; p++) {
    const base = p * channels;
    for (let ch = 0; ch < channels; ch++) {
      const sIdx = channels === 1 ? 0 : ch;
      const c0 = params.shadows[sIdx];
      const m = params.midtones[sIdx];
      const norm = Math.max(0, Math.min(1, (data[base + ch] - c0) / (1 - c0 || 1)));
      data[base + ch] = mtf(norm, m);
    }
  }
}

/**
 * Renders an RGB Float32Array into an RGBA Uint8ClampedArray for Canvas preview,
 * optionally applying 2D background extraction (light pollution removal) and MTF auto-stretch.
 */
export function renderPreviewRgba(
  rgbFloat: Float32Array,
  width: number,
  height: number,
  autoStretch: boolean,
  removeLightPollution = false,
  fixedStretchParams?: StretchParams | null,
  stretchIntensity = 0.2
): Uint8ClampedArray {
  const pixelCount = width * height;
  const rgba = new Uint8ClampedArray(pixelCount * 4);

  let working = rgbFloat;
  if (removeLightPollution) {
    const model: BackgroundModel = fitBackgroundModel(rgbFloat, width, height, 3);
    working = new Float32Array(rgbFloat.length);
    applyBackgroundExtractionStrip(rgbFloat, working, width, height, 3, 0, height, model);
  }

  if (!autoStretch) {
    for (let p = 0, s = 0, d = 0; p < pixelCount; p++, s += 3, d += 4) {
      rgba[d] = Math.max(0, Math.min(255, Math.round(working[s] * 255)));
      rgba[d + 1] = Math.max(0, Math.min(255, Math.round(working[s + 1] * 255)));
      rgba[d + 2] = Math.max(0, Math.min(255, Math.round(working[s + 2] * 255)));
      rgba[d + 3] = 255;
    }
    return rgba;
  }

  const { shadows, midtones } =
    fixedStretchParams ?? computeAutoStretchParams(working, width, height, stretchIntensity);

  for (let p = 0, s = 0, d = 0; p < pixelCount; p++, s += 3, d += 4) {
    for (let ch = 0; ch < 3; ch++) {
      const norm = Math.max(0, Math.min(1, (working[s + ch] - shadows[ch]) / (1 - shadows[ch] || 1)));
      const stretched = mtf(norm, midtones[ch]);
      rgba[d + ch] = Math.max(0, Math.min(255, Math.round(stretched * 255)));
    }
    rgba[d + 3] = 255;
  }

  return rgba;
}
