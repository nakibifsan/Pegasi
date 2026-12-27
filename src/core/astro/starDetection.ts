import type { DetectedStar } from '../../types/stacking';

export interface StarDetectionResult {
  stars: DetectedStar[];
  totalCount: number;
  medianFwhm: number | null;
}

/**
 * Computes approximate median and MAD-based standard deviation from a sample array.
 */
export function estimateBackgroundStats(samples: Float32Array): { median: number; sigma: number } {
  if (samples.length === 0) return { median: 0, sigma: 0.001 };
  const sorted = Float32Array.from(samples).sort();
  const mid = sorted.length >> 1;
  const median = sorted.length % 2 === 0 ? 0.5 * (sorted[mid - 1] + sorted[mid]) : sorted[mid];

  const devs = new Float32Array(sorted.length);
  for (let i = 0; i < sorted.length; i++) {
    devs[i] = Math.abs(sorted[i] - median);
  }
  devs.sort();
  const mad = devs.length % 2 === 0 ? 0.5 * (devs[mid - 1] + devs[mid]) : devs[mid];
  const sigma = Math.max(1e-5, 1.4826 * mad);
  return { median, sigma };
}

/**
 * Converts interleaved RGB (or 1-channel) row data into a single-channel luminance Float32Array.
 */
export function toLuminance(data: Float32Array, width: number, height: number, channels: number): Float32Array {
  if (channels === 1) return data;
  const lum = new Float32Array(width * height);
  for (let i = 0, p = 0; i < lum.length; i++, p += channels) {
    lum[i] = 0.2126 * data[p] + 0.7152 * data[p + 1] + 0.0722 * data[p + 2];
  }
  return lum;
}

/**
 * Detects stars in a luminance buffer covering rows [globalRowOffset, globalRowOffset + height).
 * Only stars whose centers fall inside [validLocalStart, validLocalEnd) are emitted,
 * allowing strip-by-strip detection with overlap without duplicates.
 */
export function detectStarsInStrip(
  lum: Float32Array,
  width: number,
  height: number,
  globalRowOffset: number,
  validLocalStart: number,
  validLocalEnd: number,
  thresholdSigma = 5.0
): DetectedStar[] {
  // Sample every 4th pixel in X and Y for fast background estimation
  const sampleList: number[] = [];
  for (let y = 0; y < height; y += 4) {
    const rowOff = y * width;
    for (let x = 0; x < width; x += 4) {
      sampleList.push(lum[rowOff + x]);
    }
  }
  const { median: bg, sigma } = estimateBackgroundStats(new Float32Array(sampleList));
  const threshold = bg + thresholdSigma * sigma;
  const neighborThresh = bg + 1.5 * sigma;

  const stars: DetectedStar[] = [];
  const margin = 6;

  for (let y = Math.max(margin, validLocalStart); y < Math.min(height - margin, validLocalEnd); y++) {
    const rowOff = y * width;
    for (let x = margin; x < width - margin; x++) {
      const val = lum[rowOff + x];
      if (val <= threshold) continue;

      // Check 3x3 local maximum
      let isMax = true;
      let brightNeighbors = 0;
      for (let dy = -1; dy <= 1 && isMax; dy++) {
        const nRow = (y + dy) * width;
        for (let dx = -1; dx <= 1; dx++) {
          if (dx === 0 && dy === 0) continue;
          const nv = lum[nRow + x + dx];
          if (nv > val || (nv === val && (dy < 0 || (dy === 0 && dx < 0)))) {
            isMax = false;
            break;
          }
          if (nv > neighborThresh) brightNeighbors++;
        }
      }
      if (!isMax || brightNeighbors < 2) continue;

      // Estimate local background from ring at radius 5..6
      let ringSum = 0;
      let ringCount = 0;
      for (let dy = -6; dy <= 6; dy++) {
        const nRow = (y + dy) * width;
        for (let dx = -6; dx <= 6; dx++) {
          const r2 = dx * dx + dy * dy;
          if (r2 >= 25 && r2 <= 36) {
            ringSum += lum[nRow + x + dx];
            ringCount++;
          }
        }
      }
      const localBg = ringCount > 0 ? ringSum / ringCount : bg;
      const peakAboveBg = val - localBg;
      if (peakAboveBg <= thresholdSigma * sigma * 0.6) continue;

      // Sub-pixel centroid & second moment within radius 4
      const cut = 0.1 * peakAboveBg;
      let sumI = 0;
      let sumX = 0;
      let sumY = 0;
      for (let dy = -4; dy <= 4; dy++) {
        const nRow = (y + dy) * width;
        for (let dx = -4; dx <= 4; dx++) {
          if (dx * dx + dy * dy > 18) continue;
          const intensity = lum[nRow + x + dx] - localBg;
          if (intensity > cut) {
            sumI += intensity;
            sumX += intensity * (x + dx);
            sumY += intensity * (y + dy);
          }
        }
      }

      if (sumI <= 0) continue;
      const cx = sumX / sumI;
      const cy = sumY / sumI;

      // Second moment for FWHM
      let m2 = 0;
      for (let dy = -4; dy <= 4; dy++) {
        const nRow = (y + dy) * width;
        for (let dx = -4; dx <= 4; dx++) {
          if (dx * dx + dy * dy > 18) continue;
          const intensity = lum[nRow + x + dx] - localBg;
          if (intensity > cut) {
            const ddx = x + dx - cx;
            const ddy = y + dy - cy;
            m2 += intensity * (ddx * ddx + ddy * ddy);
          }
        }
      }
      const sigmaEst = Math.sqrt(Math.max(0.1, m2 / (2 * sumI)));
      const fwhm = 2.35482 * sigmaEst;
      if (fwhm < 0.8 || fwhm > 25) continue;

      stars.push({
        x: cx,
        y: cy + globalRowOffset,
        flux: sumI,
        peak: peakAboveBg,
        fwhm,
      });
    }
  }

  return stars;
}

/**
 * Deduplicates nearby stars (keeping brighter), computes median FWHM,
 * and returns top `maxStars` sorted by flux descending.
 */
export function finalizeStarList(allStars: DetectedStar[], maxStars = 80): StarDetectionResult {
  // Sort by flux descending
  const sorted = [...allStars].sort((a, b) => b.flux - a.flux);
  const kept: DetectedStar[] = [];
  const minDistSq = 16; // 4 px minimum separation

  for (const s of sorted) {
    let tooClose = false;
    for (const k of kept) {
      const dx = s.x - k.x;
      const dy = s.y - k.y;
      if (dx * dx + dy * dy < minDistSq) {
        tooClose = true;
        break;
      }
    }
    if (!tooClose) kept.push(s);
  }

  const totalCount = kept.length;
  let medianFwhm: number | null = null;
  if (kept.length > 0) {
    const fwhms = kept.map((s) => s.fwhm).sort((a, b) => a - b);
    const mid = fwhms.length >> 1;
    medianFwhm = fwhms.length % 2 === 0 ? 0.5 * (fwhms[mid - 1] + fwhms[mid]) : fwhms[mid];
  }

  return {
    stars: kept.slice(0, maxStars),
    totalCount,
    medianFwhm,
  };
}

/**
 * Convenience helper for detecting stars in a full in-memory luminance image (used in unit tests).
 */
export function detectStars(
  lum: Float32Array,
  width: number,
  height: number,
  thresholdSigma = 5.0,
  maxStars = 80
): StarDetectionResult {
  const raw = detectStarsInStrip(lum, width, height, 0, 0, height, thresholdSigma);
  return finalizeStarList(raw, maxStars);
}
