export type BackgroundModelType = 'polynomial' | 'rbf';
export type BackgroundCorrectionMode = 'subtract' | 'divide';

export interface SampleBox {
  id: string;
  /** Normalized coordinates in [0, 1] */
  nx: number;
  ny: number;
  active: boolean;
  rejectedReason?: 'border' | 'star' | 'masked' | 'outlier';
  /** Per-channel sigma-clipped median values */
  values: number[];
  /** Local noise (MAD) for auto-rejection */
  localMad: number;
}

export interface BackgroundExtractionConfig {
  modelType: BackgroundModelType;
  polyDegree: 1 | 2 | 3 | 4;
  rbfSmoothing: number; // 0..1
  correctionMode: BackgroundCorrectionMode;
  samplesPerRow: number;
  boxSizePx: number;
}

export interface SirilBackgroundModel {
  modelType: BackgroundModelType;
  polyDegree: 1 | 2 | 3 | 4;
  channels: number;
  /** Polynomial coefficients per channel (when modelType === 'polynomial') */
  polyCoeffs?: number[][];
  /** RBF/TPS weights and linear terms per channel (when modelType === 'rbf') */
  rbfSites?: Array<{ u: number; v: number }>;
  rbfWeights?: number[][]; // [w_0..w_{n-1}, c0, cu, cv] per channel
  /** Constant pedestal per channel to preserve sky level */
  pedestal: number[];
}

// Keep legacy BackgroundModel export for any existing callers
export interface BackgroundModel {
  coeffs: number[][];
  floor: number[];
}

function solveLinearSystem(matrix: Float64Array[], rhs: Float64Array): number[] | null {
  const n = rhs.length;
  const a = matrix.map((row, idx) => {
    const r = new Float64Array(n + 1);
    r.set(row, 0);
    r[n] = rhs[idx];
    return r;
  });

  for (let col = 0; col < n; col++) {
    let pivot = col;
    let maxVal = Math.abs(a[col][col]);
    for (let r = col + 1; r < n; r++) {
      const val = Math.abs(a[r][col]);
      if (val > maxVal) {
        maxVal = val;
        pivot = r;
      }
    }
    if (maxVal < 1e-12) return null;

    if (pivot !== col) {
      [a[col], a[pivot]] = [a[pivot], a[col]];
    }

    const div = a[col][col];
    for (let k = col; k <= n; k++) a[col][k] /= div;

    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const factor = a[r][col];
      if (factor === 0) continue;
      for (let k = col; k <= n; k++) {
        a[r][k] -= factor * a[col][k];
      }
    }
  }

  return a.map((row) => row[n]);
}

function polyBasis(u: number, v: number, degree: 1 | 2 | 3 | 4): number[] {
  const b = [1, u, v];
  if (degree >= 2) {
    b.push(u * u, u * v, v * v);
  }
  if (degree >= 3) {
    b.push(u * u * u, u * u * v, u * v * v, v * v * v);
  }
  if (degree >= 4) {
    b.push(
      u * u * u * u,
      u * u * u * v,
      u * u * v * v,
      u * v * v * v,
      v * v * v * v
    );
  }
  return b;
}

function tpsKernel(r2: number): number {
  if (r2 <= 1e-16) return 0;
  return 0.5 * r2 * Math.log(r2);
}

/**
 * Computes sigma-clipped median and MAD for a 1D array of pixel samples.
 */
function sigmaClippedMedian(samples: number[], kappa = 2.5, iterations = 3): { median: number; mad: number } {
  if (samples.length === 0) return { median: 0, mad: 0 };
  let cur = [...samples].sort((a, b) => a - b);

  for (let it = 0; it < iterations; it++) {
    if (cur.length <= 3) break;
    const mid = cur.length >> 1;
    const med = (cur.length & 1) === 1 ? cur[mid] : 0.5 * (cur[mid - 1] + cur[mid]);
    const devs = cur.map((v) => Math.abs(v - med)).sort((a, b) => a - b);
    const mad = Math.max(1e-7, 1.4826 * devs[mid]);
    const limit = kappa * mad;
    const filtered = cur.filter((v) => Math.abs(v - med) <= limit);
    if (filtered.length === cur.length || filtered.length === 0) break;
    cur = filtered;
  }

  const mid = cur.length >> 1;
  const median = (cur.length & 1) === 1 ? cur[mid] : 0.5 * (cur[mid - 1] + cur[mid]);
  const devs = cur.map((v) => Math.abs(v - median)).sort((a, b) => a - b);
  const mad = 1.4826 * (devs[mid] ?? 0);
  return { median, mad };
}

/**
 * Measures a single sample box centered at normalized (nx, ny) in [0, 1]^2.
 */
export function measureSampleBox(
  rgbFloat: Float32Array,
  width: number,
  height: number,
  channels: number,
  nx: number,
  ny: number,
  boxSizePx: number,
  mask?: Uint8Array
): { values: number[]; localMad: number; isBorder: boolean; isMasked: boolean } {
  const cx = Math.round(nx * width);
  const cy = Math.round(ny * height);
  const half = Math.max(2, Math.floor(boxSizePx / 2));

  const x0 = Math.max(0, cx - half);
  const x1 = Math.min(width, cx + half);
  const y0 = Math.max(0, cy - half);
  const y1 = Math.min(height, cy + half);

  let totalPixels = 0;
  let zeroPixels = 0;
  let maskedPixels = 0;

  const chSamples: number[][] = Array.from({ length: channels }, () => []);

  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      totalPixels++;
      const pIdx = y * width + x;
      if (mask && mask[pIdx] > 0) {
        maskedPixels++;
        continue;
      }
      const base = pIdx * channels;
      let isZero = true;
      for (let c = 0; c < channels; c++) {
        const v = rgbFloat[base + c];
        if (v > 1e-6) isZero = false;
        chSamples[c].push(v);
      }
      if (isZero) zeroPixels++;
    }
  }

  const isMasked = totalPixels > 0 && maskedPixels / totalPixels > 0.25;
  const isBorder = totalPixels === 0 || zeroPixels / totalPixels > 0.25;

  const values: number[] = [];
  let maxMad = 0;
  for (let c = 0; c < channels; c++) {
    const { median, mad } = sigmaClippedMedian(chSamples[c]);
    values.push(median);
    if (mad > maxMad) maxMad = mad;
  }

  return { values, localMad: maxMad, isBorder, isMasked };
}

/**
 * Places a grid of sample boxes over the image and automatically rejects boxes
 * dominated by black borders, stars/nebulae, or masked regions.
 */
export function generateSampleGrid(
  rgbFloat: Float32Array,
  width: number,
  height: number,
  channels: number,
  samplesPerRow: number,
  boxSizePx: number,
  mask?: Uint8Array
): SampleBox[] {
  const cols = Math.max(3, samplesPerRow);
  const rows = Math.max(3, Math.round((cols * height) / width));
  const boxes: SampleBox[] = [];

  for (let gy = 0; gy < rows; gy++) {
    const ny = (gy + 0.5) / rows;
    for (let gx = 0; gx < cols; gx++) {
      const nx = (gx + 0.5) / cols;
      const m = measureSampleBox(rgbFloat, width, height, channels, nx, ny, boxSizePx, mask);
      let active = true;
      let rejectedReason: SampleBox['rejectedReason'];
      if (m.isMasked) {
        active = false;
        rejectedReason = 'masked';
      } else if (m.isBorder) {
        active = false;
        rejectedReason = 'border';
      }
      boxes.push({
        id: `box_${gy}_${gx}`,
        nx,
        ny,
        active,
        rejectedReason,
        values: m.values,
        localMad: m.localMad,
      });
    }
  }

  // Global outlier & star-dominated box rejection
  const validBoxes = boxes.filter((b) => b.active);
  if (validBoxes.length >= 6) {
    const mads = validBoxes.map((b) => b.localMad).sort((a, b) => a - b);
    const medMad = mads[mads.length >> 1] || 1e-5;
    const madLimit = Math.max(medMad * 2.8, 1e-4);

    // Channel 0 (or luminance) median check
    const lumVals = validBoxes.map((b) =>
      b.values.reduce((acc, v) => acc + v, 0) / b.values.length
    );
    const { median: globalMed, mad: globalMad } = sigmaClippedMedian(lumVals, 2.5, 2);
    const upperLimit = globalMed + Math.max(globalMad * 3.5, 0.02);

    for (const b of validBoxes) {
      if (b.localMad > madLimit) {
        b.active = false;
        b.rejectedReason = 'star';
        continue;
      }
      const lum = b.values.reduce((acc, v) => acc + v, 0) / b.values.length;
      if (lum > upperLimit) {
        b.active = false;
        b.rejectedReason = 'outlier';
      }
    }
  }

  return boxes;
}

/**
 * Fits a Siril-style background model (Polynomial degree 1..4 or RBF/Thin-Plate Spline)
 * using only the active sample boxes.
 */
export function fitSirilBackgroundModel(
  boxes: SampleBox[],
  channels: number,
  config: Pick<BackgroundExtractionConfig, 'modelType' | 'polyDegree' | 'rbfSmoothing'>
): SirilBackgroundModel {
  const active = boxes.filter((b) => b.active && b.values.length >= channels);

  if (active.length < 3) {
    return {
      modelType: 'polynomial',
      polyDegree: 1,
      channels,
      polyCoeffs: Array.from({ length: channels }, () => [0, 0, 0]),
      pedestal: new Array(channels).fill(0),
    };
  }

  const sites = active.map((b) => ({ u: b.nx - 0.5, v: b.ny - 0.5 }));

  if (config.modelType === 'polynomial') {
    const degree = config.polyDegree;
    const termCount = polyBasis(0, 0, degree).length;
    const polyCoeffs: number[][] = [];
    const pedestal: number[] = [];

    for (let ch = 0; ch < channels; ch++) {
      const m = Array.from({ length: termCount }, () => new Float64Array(termCount));
      const rhs = new Float64Array(termCount);

      for (let i = 0; i < active.length; i++) {
        const basis = polyBasis(sites[i].u, sites[i].v, degree);
        const yVal = active[i].values[ch];
        for (let r = 0; r < termCount; r++) {
          rhs[r] += basis[r] * yVal;
          for (let c = 0; c < termCount; c++) {
            m[r][c] += basis[r] * basis[c];
          }
        }
      }

      // Tiny ridge for numerical stability on higher degrees
      for (let r = 0; r < termCount; r++) {
        m[r][r] += 1e-10;
      }

      const coeff = solveLinearSystem(m, rhs) ?? new Array(termCount).fill(0);
      polyCoeffs.push(coeff);

      // Pedestal = median of fitted background at active sample sites
      const preds = sites
        .map((s) => {
          const basis = polyBasis(s.u, s.v, degree);
          let sum = 0;
          for (let k = 0; k < termCount; k++) sum += coeff[k] * basis[k];
          return sum;
        })
        .sort((a, b) => a - b);
      pedestal.push(Math.max(0, preds[preds.length >> 1] ?? 0));
    }

    return {
      modelType: 'polynomial',
      polyDegree: degree,
      channels,
      polyCoeffs,
      pedestal,
    };
  }

  // RBF / Thin-Plate Spline (TPS) with smoothing lambda
  const n = active.length;
  const dim = n + 3;
  // Map smoothing slider [0..1] exponentially to regularization lambda
  const lambda = config.rbfSmoothing <= 0 ? 1e-8 : Math.pow(10, -4 + config.rbfSmoothing * 3.5);

  const baseMatrix = Array.from({ length: dim }, () => new Float64Array(dim));
  for (let i = 0; i < n; i++) {
    baseMatrix[i][i] = lambda;
    for (let j = i + 1; j < n; j++) {
      const du = sites[i].u - sites[j].u;
      const dv = sites[i].v - sites[j].v;
      const kVal = tpsKernel(du * du + dv * dv);
      baseMatrix[i][j] = kVal;
      baseMatrix[j][i] = kVal;
    }
    baseMatrix[i][n] = 1;
    baseMatrix[i][n + 1] = sites[i].u;
    baseMatrix[i][n + 2] = sites[i].v;

    baseMatrix[n][i] = 1;
    baseMatrix[n + 1][i] = sites[i].u;
    baseMatrix[n + 2][i] = sites[i].v;
  }

  const rbfWeights: number[][] = [];
  const pedestal: number[] = [];

  for (let ch = 0; ch < channels; ch++) {
    const rhs = new Float64Array(dim);
    for (let i = 0; i < n; i++) {
      rhs[i] = active[i].values[ch];
    }

    const w = solveLinearSystem(baseMatrix, rhs);
    if (!w) {
      // Fallback to linear polynomial if singular
      return fitSirilBackgroundModel(boxes, channels, {
        modelType: 'polynomial',
        polyDegree: 1,
        rbfSmoothing: 0,
      });
    }
    rbfWeights.push(w);

    const preds = sites
      .map((s) => {
        let val = w[n] + w[n + 1] * s.u + w[n + 2] * s.v;
        for (let i = 0; i < n; i++) {
          const du = s.u - sites[i].u;
          const dv = s.v - sites[i].v;
          val += w[i] * tpsKernel(du * du + dv * dv);
        }
        return val;
      })
      .sort((a, b) => a - b);
    pedestal.push(Math.max(0, preds[preds.length >> 1] ?? 0));
  }

  return {
    modelType: 'rbf',
    polyDegree: 1,
    channels,
    rbfSites: sites,
    rbfWeights,
    pedestal,
  };
}

export function evaluateSirilBackgroundAt(
  model: SirilBackgroundModel,
  u: number,
  v: number,
  ch: number
): number {
  if (model.modelType === 'polynomial' && model.polyCoeffs) {
    const c = model.polyCoeffs[ch] ?? model.polyCoeffs[0];
    const basis = polyBasis(u, v, model.polyDegree);
    let sum = 0;
    for (let k = 0; k < basis.length; k++) {
      sum += c[k] * basis[k];
    }
    return sum;
  }

  if (model.modelType === 'rbf' && model.rbfSites && model.rbfWeights) {
    const sites = model.rbfSites;
    const w = model.rbfWeights[ch] ?? model.rbfWeights[0];
    const n = sites.length;
    let sum = w[n] + w[n + 1] * u + w[n + 2] * v;
    for (let i = 0; i < n; i++) {
      const du = u - sites[i].u;
      const dv = v - sites[i].v;
      sum += w[i] * tpsKernel(du * du + dv * dv);
    }
    return sum;
  }

  return 0;
}

/**
 * Applies the Siril background model to a linear Float32Array strip covering [startRow, startRow + rows).
 */
export function applySirilBackgroundStrip(
  src: Float32Array,
  dst: Float32Array,
  width: number,
  rows: number,
  channels: number,
  startRow: number,
  fullHeight: number,
  model: SirilBackgroundModel,
  correctionMode: BackgroundCorrectionMode
): void {
  for (let ly = 0; ly < rows; ly++) {
    const v = (startRow + ly + 0.5) / fullHeight - 0.5;
    const rowOff = ly * width * channels;

    for (let x = 0; x < width; x++) {
      const u = (x + 0.5) / width - 0.5;
      const base = rowOff + x * channels;

      for (let ch = 0; ch < channels; ch++) {
        const bg = evaluateSirilBackgroundAt(model, u, v, ch);
        const ped = model.pedestal[ch] ?? 0;
        let val: number;
        if (correctionMode === 'divide') {
          const safeBg = Math.max(1e-5, bg);
          val = src[base + ch] * (ped / safeBg);
        } else {
          val = src[base + ch] - bg + ped;
        }
        dst[base + ch] = val < 0 ? 0 : val > 1 ? 1 : val;
      }
    }
  }
}

/**
 * Evaluates and renders the fitted 2D background model itself into a Float32Array for preview.
 */
export function renderSirilBackgroundModelBuffer(
  width: number,
  height: number,
  channels: number,
  model: SirilBackgroundModel
): Float32Array {
  const out = new Float32Array(width * height * channels);
  for (let y = 0; y < height; y++) {
    const v = (y + 0.5) / height - 0.5;
    for (let x = 0; x < width; x++) {
      const u = (x + 0.5) / width - 0.5;
      const base = (y * width + x) * channels;
      for (let ch = 0; ch < channels; ch++) {
        const val = evaluateSirilBackgroundAt(model, u, v, ch);
        out[base + ch] = val < 0 ? 0 : val > 1 ? 1 : val;
      }
    }
  }
  return out;
}

// Legacy exports kept for simple auto-preview compatibility
export function fitBackgroundModel(
  rgbFloat: Float32Array,
  width: number,
  height: number,
  channels = 3,
  gridSize = 12
): BackgroundModel {
  const boxes = generateSampleGrid(rgbFloat, width, height, channels, gridSize, 16);
  const model = fitSirilBackgroundModel(boxes, channels, {
    modelType: 'polynomial',
    polyDegree: 2,
    rbfSmoothing: 0,
  });
  return {
    coeffs: model.polyCoeffs ?? [[0, 0, 0, 0, 0, 0]],
    floor: model.pedestal.map((p) => Math.min(p, 0.015)),
  };
}

export function applyBackgroundExtractionStrip(
  src: Float32Array,
  dst: Float32Array,
  width: number,
  rows: number,
  channels: number,
  startRow: number,
  fullHeight: number,
  model: BackgroundModel
): void {
  const sirilModel: SirilBackgroundModel = {
    modelType: 'polynomial',
    polyDegree: 2,
    channels,
    polyCoeffs: model.coeffs,
    pedestal: model.floor,
  };
  applySirilBackgroundStrip(
    src,
    dst,
    width,
    rows,
    channels,
    startRow,
    fullHeight,
    sirilModel,
    'subtract'
  );
}
