/**
 * Computes feathered sky alpha [0..1] for rows [startRow, endRow) from a full-resolution
 * binary sky mask (Uint8Array, 255 = sky, 0 = ground).
 * Runs strip-by-strip with `featherPx` padding so no full-res Float32Array is needed.
 */
export function computeFeatheredMaskStrip(
  skyMask: Uint8Array,
  width: number,
  height: number,
  startRow: number,
  endRow: number,
  featherPx: number
): Float32Array {
  const rows = endRow - startRow;
  const out = new Float32Array(width * rows);

  if (featherPx <= 0) {
    for (let ly = 0; ly < rows; ly++) {
      const srcOff = (startRow + ly) * width;
      const dstOff = ly * width;
      for (let x = 0; x < width; x++) {
        out[dstOff + x] = skyMask[srcOff + x] > 127 ? 1 : 0;
      }
    }
    return out;
  }

  const r = Math.min(64, Math.round(featherPx));
  const padStart = Math.max(0, startRow - r);
  const padEnd = Math.min(height, endRow + r);
  const padRows = padEnd - padStart;

  // Horizontal box blur into temp buffer
  const horiz = new Float32Array(width * padRows);
  const winW = 2 * r + 1;

  for (let py = 0; py < padRows; py++) {
    const srcRow = (padStart + py) * width;
    const dstRow = py * width;
    let sum = 0;
    for (let dx = -r; dx <= r; dx++) {
      const cx = dx < 0 ? 0 : dx >= width ? width - 1 : dx;
      sum += skyMask[srcRow + cx] > 127 ? 1 : 0;
    }
    horiz[dstRow] = sum / winW;

    for (let x = 1; x < width; x++) {
      const addX = Math.min(width - 1, x + r);
      const remX = Math.max(0, x - r - 1);
      sum += (skyMask[srcRow + addX] > 127 ? 1 : 0) - (skyMask[srcRow + remX] > 127 ? 1 : 0);
      horiz[dstRow + x] = sum / winW;
    }
  }

  // Vertical box blur for [startRow, endRow)
  for (let ly = 0; ly < rows; ly++) {
    const gy = startRow + ly;
    const y0 = Math.max(padStart, gy - r) - padStart;
    const y1 = Math.min(padEnd - 1, gy + r) - padStart;
    const count = y1 - y0 + 1;
    const dstRow = ly * width;

    for (let x = 0; x < width; x++) {
      let sum = 0;
      for (let py = y0; py <= y1; py++) {
        sum += horiz[py * width + x];
      }
      out[dstRow + x] = sum / count;
    }
  }

  return out;
}

/**
 * Applies a horizon line from (x1, y1) to (x2, y2) in normalized [0..1] coordinates
 * onto a full-resolution sky mask (255 = sky above the line, 0 = ground below).
 */
export function applyHorizonLineToMask(
  mask: Uint8Array,
  width: number,
  height: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number
): void {
  const px1 = x1 * width;
  const py1 = y1 * height;
  const px2 = x2 * width;
  const py2 = y2 * height;
  const dx = px2 - px1;
  const dy = py2 - py1;

  // Ensure sky is "above" (smaller Y): if dx >= 0, cross < 0 is above; if dx < 0, flip sign
  const sign = dx >= 0 ? 1 : -1;

  for (let y = 0; y < height; y++) {
    const rowOff = y * width;
    for (let x = 0; x < width; x++) {
      const cross = (dx * (y - py1) - dy * (x - px1)) * sign;
      mask[rowOff + x] = cross <= 0 ? 255 : 0;
    }
  }
}

/**
 * Paints a circular brush stroke onto a full-resolution sky mask at normalized (nx, ny).
 */
export function paintSkyMaskBrush(
  mask: Uint8Array,
  width: number,
  height: number,
  nx: number,
  ny: number,
  radiusPx: number,
  value: 0 | 255
): void {
  const cx = Math.round(nx * width);
  const cy = Math.round(ny * height);
  const r = Math.max(1, Math.round(radiusPx));
  const r2 = r * r;

  const x0 = Math.max(0, cx - r);
  const x1 = Math.min(width - 1, cx + r);
  const y0 = Math.max(0, cy - r);
  const y1 = Math.min(height - 1, cy + r);

  for (let y = y0; y <= y1; y++) {
    const dy = y - cy;
    const rowOff = y * width;
    for (let x = x0; x <= x1; x++) {
      const dx = x - cx;
      if (dx * dx + dy * dy <= r2) {
        mask[rowOff + x] = value;
      }
    }
  }
}

/**
 * Crops (and optionally rotates) a binary sky mask using the exact same
 * backward-mapping transform as `cropTiffFullRes`.
 */
export function cropSkyMask(
  mask: Uint8Array,
  srcW: number,
  srcH: number,
  cropRect: { x: number; y: number; width: number; height: number },
  rotationDeg = 0
): { mask: Uint8Array; width: number; height: number } {
  const cropX = Math.max(0, Math.min(srcW - 1, Math.round(cropRect.x)));
  const cropY = Math.max(0, Math.min(srcH - 1, Math.round(cropRect.y)));
  const cropW = Math.max(1, Math.min(srcW - cropX, Math.round(cropRect.width)));
  const cropH = Math.max(1, Math.min(srcH - cropY, Math.round(cropRect.height)));
  const out = new Uint8Array(cropW * cropH);

  if (Math.abs(rotationDeg) <= 1e-4) {
    for (let y = 0; y < cropH; y++) {
      const srcOff = (cropY + y) * srcW + cropX;
      out.set(mask.subarray(srcOff, srcOff + cropW), y * cropW);
    }
    return { mask: out, width: cropW, height: cropH };
  }

  const rad = (-rotationDeg * Math.PI) / 180;
  const cosA = Math.cos(rad);
  const sinA = Math.sin(rad);
  const srcCx = srcW * 0.5;
  const srcCy = srcH * 0.5;
  const tx = srcCx - cosA * (srcCx - cropX) + sinA * (srcCy - cropY);
  const ty = srcCy - sinA * (srcCx - cropX) - cosA * (srcCy - cropY);

  for (let y = 0; y < cropH; y++) {
    const baseSx = -sinA * y + tx;
    const baseSy = cosA * y + ty;
    const dstRow = y * cropW;
    for (let x = 0; x < cropW; x++) {
      const sx = Math.round(cosA * x + baseSx);
      const sy = Math.round(sinA * x + baseSy);
      if (sx >= 0 && sx < srcW && sy >= 0 && sy < srcH) {
        out[dstRow + x] = mask[sy * srcW + sx];
      }
    }
  }

  return { mask: out, width: cropW, height: cropH };
}
