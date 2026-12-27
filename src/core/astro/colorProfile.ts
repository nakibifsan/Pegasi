import type { ColorMetadata } from '../../types/stacking';

export type GammaCurveType = 'linear' | 'srgb' | 'transfer-function';

/**
 * Determines whether an image's color metadata indicates a gamma-encoded space
 * (e.g. sRGB 8-bit/ICC or TIFF TransferFunction) vs. linear astrophotography data.
 */
export function detectGammaCurve(color?: ColorMetadata): GammaCurveType {
  if (!color) return 'linear';
  if (color.transferFunction && color.transferFunction.length >= 256) {
    return 'transfer-function';
  }
  if (color.iccProfile && color.iccProfile.length > 0) {
    // Check if ICC profile description contains sRGB (ASCII scan)
    const str = new TextDecoder('latin1').decode(color.iccProfile);
    if (/srgb/i.test(str)) {
      return 'srgb';
    }
  }
  // 8-bit inputs without an explicit linear profile are typically sRGB gamma-encoded
  if (color.bitsPerSample === 8) {
    return 'srgb';
  }
  return 'linear';
}

export function srgbToLinear(c: number): number {
  if (c <= 0.04045) return c / 12.92;
  return Math.pow((c + 0.055) / 1.055, 2.4);
}

export function linearToSrgb(c: number): number {
  if (c <= 0.0031308) return 12.92 * c;
  return 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
}

/**
 * Linearizes a Float32Array buffer in-place according to its color metadata.
 */
export function linearizeInPlace(data: Float32Array, color?: ColorMetadata): GammaCurveType {
  const curve = detectGammaCurve(color);
  if (curve === 'linear') return 'linear';

  if (curve === 'srgb') {
    for (let i = 0; i < data.length; i++) {
      const v = data[i];
      data[i] = v <= 0 ? 0 : v >= 1 ? 1 : srgbToLinear(v);
    }
    return 'srgb';
  }

  // TIFF TransferFunction (16-bit LUT mapping [0..1] -> [0..1])
  const tf = color!.transferFunction!;
  const lutLen = Math.min(tf.length, 65536);
  const maxIdx = lutLen - 1;
  for (let i = 0; i < data.length; i++) {
    const v = data[i];
    if (v <= 0) {
      data[i] = 0;
    } else if (v >= 1) {
      data[i] = 1;
    } else {
      const idx = Math.round(v * maxIdx);
      data[i] = tf[idx] / 65535;
    }
  }
  return 'transfer-function';
}

/**
 * Re-applies the gamma curve to a linear Float32Array buffer in-place.
 */
export function delinearizeInPlace(data: Float32Array, color?: ColorMetadata): void {
  const curve = detectGammaCurve(color);
  if (curve === 'linear') return;

  if (curve === 'srgb') {
    for (let i = 0; i < data.length; i++) {
      const v = data[i];
      data[i] = v <= 0 ? 0 : v >= 1 ? 1 : linearToSrgb(v);
    }
    return;
  }

  // Inverse lookup on TransferFunction LUT (assumed monotonically increasing)
  const tf = color!.transferFunction!;
  const lutLen = Math.min(tf.length, 65536);
  const maxIdx = lutLen - 1;
  for (let i = 0; i < data.length; i++) {
    const target = (data[i] <= 0 ? 0 : data[i] >= 1 ? 1 : data[i]) * 65535;
    let lo = 0;
    let hi = maxIdx;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (tf[mid] < target) lo = mid + 1;
      else hi = mid;
    }
    data[i] = lo / maxIdx;
  }
}
