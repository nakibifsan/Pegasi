import type { StackMethod } from '../../types/stacking';

const INV_65535 = 1 / 65535;
const DEFAULT_MAX_CUBE_BYTES = 128 * 1024 * 1024; // 128 MB cap for 100+ frame cubes

/**
 * Computes the strip height (in rows) to use during Pass 2.
 * For `average`, uses the user's configured stripHeight directly (O(1) frames in RAM).
 * For `median` and `kappa-sigma`, bounds the N-frame sample cube to `maxCubeBytes`
 * so 100+ frames of 24MP stay well within browser Worker memory while still
 * computing per-pixel statistics over ALL frames simultaneously.
 */
export function computeEffectiveStripHeight(
  method: StackMethod,
  requestedStripHeight: number,
  frameCount: number,
  width: number,
  channels: number,
  maxCubeBytes = DEFAULT_MAX_CUBE_BYTES
): number {
  if (method === 'average' || frameCount <= 1) {
    return requestedStripHeight;
  }

  const bytesPerRow = frameCount * width * channels * 2; // Uint16Array = 2 bytes/sample
  const maxRows = Math.floor(maxCubeBytes / Math.max(1, bytesPerRow));
  return Math.max(16, Math.min(requestedStripHeight, maxRows));
}

/**
 * Computes per-pixel Median across all valid frames in `cube`.
 * `cube` layout: frame `f` starts at `f * stripFloats`, pixel `p` channel `c` at `p * channels + c`.
 * `validCube` layout: frame `f` pixel `p` at `f * stripPixels + p` (0 or 1).
 */
export function combineMedianStrip(
  cube: Uint16Array,
  validCube: Uint8Array,
  frameCount: number,
  stripPixels: number,
  channels: number,
  out: Float32Array
): void {
  const stripFloats = stripPixels * channels;
  const vals = new Uint16Array(frameCount);

  for (let p = 0; p < stripPixels; p++) {
    for (let c = 0; c < channels; c++) {
      let n = 0;
      const sampleOffset = p * channels + c;
      for (let f = 0; f < frameCount; f++) {
        if (validCube[f * stripPixels + p]) {
          vals[n++] = cube[f * stripFloats + sampleOffset];
        }
      }

      const outIdx = sampleOffset;
      if (n === 0) {
        out[outIdx] = 0;
      } else if (n === 1) {
        out[outIdx] = vals[0] * INV_65535;
      } else {
        const slice = vals.subarray(0, n);
        slice.sort();
        const mid = n >> 1;
        if ((n & 1) === 1) {
          out[outIdx] = slice[mid] * INV_65535;
        } else {
          out[outIdx] = 0.5 * (slice[mid - 1] + slice[mid]) * INV_65535;
        }
      }
    }
  }
}

/**
 * Computes per-pixel iterative Kappa-Sigma clipping across all valid frames in `cube`.
 * Uses the median as the robust center and sample standard deviation for rejection,
 * then averages the remaining inliers.
 */
export function combineKappaSigmaStrip(
  cube: Uint16Array,
  validCube: Uint8Array,
  frameCount: number,
  stripPixels: number,
  channels: number,
  kappa: number,
  iterations: number,
  out: Float32Array
): void {
  const stripFloats = stripPixels * channels;
  const vals = new Float32Array(frameCount);
  const sorted = new Float32Array(frameCount);

  for (let p = 0; p < stripPixels; p++) {
    for (let c = 0; c < channels; c++) {
      let n = 0;
      const sampleOffset = p * channels + c;
      for (let f = 0; f < frameCount; f++) {
        if (validCube[f * stripPixels + p]) {
          vals[n++] = cube[f * stripFloats + sampleOffset] * INV_65535;
        }
      }

      const outIdx = sampleOffset;
      if (n === 0) {
        out[outIdx] = 0;
        continue;
      }
      if (n <= 2) {
        let sum = 0;
        for (let i = 0; i < n; i++) sum += vals[i];
        out[outIdx] = sum / n;
        continue;
      }

      let curLen = n;
      for (let iter = 0; iter < iterations; iter++) {
        if (curLen <= 2) break;

        // Compute median as robust center
        sorted.set(vals.subarray(0, curLen), 0);
        sorted.subarray(0, curLen).sort();
        const mid = curLen >> 1;
        const center =
          (curLen & 1) === 1
            ? sorted[mid]
            : 0.5 * (sorted[mid - 1] + sorted[mid]);

        // Compute mean and sample standard deviation
        let sum = 0;
        for (let i = 0; i < curLen; i++) sum += vals[i];
        const mean = sum / curLen;

        let sqDiff = 0;
        for (let i = 0; i < curLen; i++) {
          const d = vals[i] - mean;
          sqDiff += d * d;
        }
        const sigma = Math.sqrt(sqDiff / (curLen - 1));
        if (sigma <= 1e-7) break;

        const limit = kappa * sigma;
        let kept = 0;
        for (let i = 0; i < curLen; i++) {
          if (Math.abs(vals[i] - center) <= limit) {
            vals[kept++] = vals[i];
          }
        }

        if (kept === curLen || kept === 0) {
          break;
        }
        curLen = kept;
      }

      let finalSum = 0;
      for (let i = 0; i < curLen; i++) finalSum += vals[i];
      out[outIdx] = finalSum / curLen;
    }
  }
}
