export interface BayerCalibrationParams {
  rawWidth: number;
  rawHeight: number;
  topMargin: number;
  leftMargin: number;
  width: number;
  height: number;
  filters: number;
  cdesc: string;
  blackLevel: number;
  whiteLevel: number;
  /** Optional [R, G, B] white-balance multipliers (normalized so G = 1). */
  wbMultipliers?: [number, number, number];
  /** Optional pre-demosaic calibration frames (same visible width x height). */
  masterBias?: Float32Array;
  masterDark?: Float32Array;
  masterFlat?: Float32Array;
}

/**
 * Decodes LibRaw's `filters` bitmask and `cdesc` string into a 2x2 Bayer pattern
 * where 0 = Red, 1 = Green, 2 = Blue.
 */
export function getBayerPattern(
  filters: number,
  cdesc = 'RGBG'
): [[number, number], [number, number]] {
  const mapChar = (idx: number): number => {
    const ch = cdesc[idx] ?? 'G';
    if (ch === 'R') return 0;
    if (ch === 'B') return 2;
    return 1;
  };

  const fc = (row: number, col: number): number => {
    const shift = (((row & 1) << 1) + (col & 1)) << 1;
    return mapChar((filters >>> shift) & 3);
  };

  return [
    [fc(0, 0), fc(0, 1)],
    [fc(1, 0), fc(1, 1)],
  ];
}

/**
 * Calibrates raw 16-bit Bayer sensor data BEFORE demosaicing:
 * 1. Crops visible sensor area [topMargin..topMargin+height, leftMargin..leftMargin+width].
 * 2. Subtracts black level (and optional Master Bias / Master Dark).
 * 3. Divides by optional Master Flat (normalized).
 * 4. Normalizes to [0..1] and applies optional WB multipliers.
 * Returns a calibrated single-channel Float32Array mosaic (width * height).
 */
export function calibrateRawBayer(
  rawData: Uint16Array,
  params: BayerCalibrationParams
): Float32Array {
  const {
    rawWidth,
    topMargin,
    leftMargin,
    width,
    height,
    filters,
    cdesc,
    blackLevel,
    whiteLevel,
    wbMultipliers,
    masterBias,
    masterDark,
    masterFlat,
  } = params;

  const pattern = getBayerPattern(filters, cdesc);
  const scale = 1 / Math.max(1, whiteLevel - blackLevel);
  const wb = wbMultipliers ?? [1, 1, 1];
  const calibrated = new Float32Array(width * height);

  for (let y = 0; y < height; y++) {
    const srcRow = (y + topMargin) * rawWidth + leftMargin;
    const dstRow = y * width;
    const patRow = pattern[y & 1];

    for (let x = 0; x < width; x++) {
      const idx = dstRow + x;
      let val = rawData[srcRow + x] - blackLevel;

      if (masterBias) val -= masterBias[idx];
      if (masterDark) val -= masterDark[idx];
      if (masterFlat) {
        const f = masterFlat[idx];
        if (f > 1e-5) val /= f;
      }

      const ch = patRow[x & 1];
      const norm = val * scale * wb[ch];
      calibrated[idx] = norm < 0 ? 0 : norm > 1 ? 1 : norm;
    }
  }

  return calibrated;
}

/**
 * Demosaics a calibrated Bayer Float32Array strip-by-strip using bilinear CFA interpolation,
 * invoking `onStrip(u16Strip, startRow, endRow)` for each horizontal strip so no full
 * 3-channel float buffer is ever allocated.
 */
export async function demosaicBayerToStrips(
  bayer: Float32Array,
  width: number,
  height: number,
  filters: number,
  cdesc: string,
  stripHeight: number,
  onStrip: (u16Strip: Uint16Array, startRow: number, endRow: number) => Promise<void> | void
): Promise<void> {
  const pattern = getBayerPattern(filters, cdesc);
  const maxStripFloats = width * stripHeight * 3;
  const u16Buf = new Uint16Array(maxStripFloats);

  const at = (x: number, y: number): number => {
    const cx = x < 0 ? 0 : x >= width ? width - 1 : x;
    const cy = y < 0 ? 0 : y >= height ? height - 1 : y;
    return bayer[cy * width + cx];
  };

  for (let y0 = 0; y0 < height; y0 += stripHeight) {
    const y1 = Math.min(height, y0 + stripHeight);
    const rows = y1 - y0;

    for (let ly = 0; ly < rows; ly++) {
      const y = y0 + ly;
      const rowBase = ly * width * 3;
      const patRow = pattern[y & 1];

      for (let x = 0; x < width; x++) {
        const ch = patRow[x & 1];
        const center = bayer[y * width + x];
        let r = 0, g = 0, b = 0;

        if (ch === 0) {
          // Red pixel
          r = center;
          g = 0.25 * (at(x - 1, y) + at(x + 1, y) + at(x, y - 1) + at(x, y + 1));
          b =
            0.25 *
            (at(x - 1, y - 1) + at(x + 1, y - 1) + at(x - 1, y + 1) + at(x + 1, y + 1));
        } else if (ch === 2) {
          // Blue pixel
          b = center;
          g = 0.25 * (at(x - 1, y) + at(x + 1, y) + at(x, y - 1) + at(x, y + 1));
          r =
            0.25 *
            (at(x - 1, y - 1) + at(x + 1, y - 1) + at(x - 1, y + 1) + at(x + 1, y + 1));
        } else {
          // Green pixel: check horizontal vs vertical neighbors
          g = center;
          const leftCh = patRow[(x - 1) & 1];
          if (leftCh === 0) {
            r = 0.5 * (at(x - 1, y) + at(x + 1, y));
            b = 0.5 * (at(x, y - 1) + at(x, y + 1));
          } else {
            b = 0.5 * (at(x - 1, y) + at(x + 1, y));
            r = 0.5 * (at(x, y - 1) + at(x, y + 1));
          }
        }

        const dst = rowBase + x * 3;
        u16Buf[dst] = r <= 0 ? 0 : r >= 1 ? 65535 : Math.round(r * 65535);
        u16Buf[dst + 1] = g <= 0 ? 0 : g >= 1 ? 65535 : Math.round(g * 65535);
        u16Buf[dst + 2] = b <= 0 ? 0 : b >= 1 ? 65535 : Math.round(b * 65535);
      }
    }

    await onStrip(u16Buf.subarray(0, rows * width * 3), y0, y1);
  }
}
