import type { InterpolationMethod, Transform2D } from '../../types/stacking';
import { applyTransform } from './alignment';

/**
 * Computes the range of source rows [srcStart, srcEnd) needed to warp reference rows
 * [dstStart, dstEnd) using `transform`, including interpolation kernel padding.
 */
export function computeSourceRowRange(
  transform: Transform2D,
  width: number,
  dstStart: number,
  dstEnd: number,
  imageHeight: number,
  interpolation: InterpolationMethod
): { srcStart: number; srcEnd: number } {
  const pad = interpolation === 'lanczos' ? 4 : 2;
  const sampleXs = [0, Math.floor(width * 0.25), Math.floor(width * 0.5), Math.floor(width * 0.75), width - 1];
  const sampleYs = [dstStart, dstEnd - 1];

  let minY = Infinity;
  let maxY = -Infinity;
  for (const py of sampleYs) {
    for (const px of sampleXs) {
      const sy = applyTransform(transform, px, py).y;
      if (sy < minY) minY = sy;
      if (sy > maxY) maxY = sy;
    }
  }

  const srcStart = Math.max(0, Math.floor(minY) - pad);
  const srcEnd = Math.min(imageHeight, Math.ceil(maxY) + pad + 1);
  return { srcStart, srcEnd };
}

function sinc(x: number): number {
  if (x === 0) return 1;
  const px = Math.PI * x;
  return Math.sin(px) / px;
}

function lanczos3(x: number): number {
  const ax = Math.abs(x);
  if (ax >= 3) return 0;
  return sinc(x) * sinc(x / 3);
}

/**
 * Warps a source strip covering [srcStartRow, srcEndRow) into a destination strip
 * covering [dstStartRow, dstEndRow) using backward mapping `transform` (ref -> src).
 * Outputs `dstOut` (Float32Array) and `validMask` (Uint8Array, 1 = valid pixel, 0 = out of bounds).
 */
export function warpStrip(
  srcData: Float32Array,
  width: number,
  fullHeight: number,
  channels: number,
  srcStartRow: number,
  srcEndRow: number,
  dstStartRow: number,
  dstEndRow: number,
  transform: Transform2D,
  interpolation: InterpolationMethod,
  dstOut: Float32Array,
  validMask: Uint8Array,
  sourceSkyMask?: Uint8Array
): void {
  const dstRows = dstEndRow - dstStartRow;
  const srcRows = srcEndRow - srcStartRow;
  dstOut.fill(0);
  validMask.fill(0);

  if (srcRows <= 0) return;

  const { a, b, tx, c, d, ty, poly } = transform;

  // Fast path for exact identity transform when rows align
  if (
    !sourceSkyMask &&
    !poly &&
    a === 1 && b === 0 && tx === 0 &&
    c === 0 && d === 1 && ty === 0 &&
    srcStartRow <= dstStartRow && srcEndRow >= dstEndRow
  ) {
    const localOffset = (dstStartRow - srcStartRow) * width * channels;
    const len = dstRows * width * channels;
    dstOut.set(srcData.subarray(localOffset, localOffset + len), 0);
    validMask.fill(1);
    return;
  }

  if (interpolation === 'bilinear') {
    for (let dy = 0; dy < dstRows; dy++) {
      const refY = dstStartRow + dy;
      const baseSx = b * refY + tx;
      const baseSy = d * refY + ty;
      const dstRowOff = dy * width;
      const pv = poly ? (refY - poly.cy) / poly.scale : 0;
      const pv2 = pv * pv;

      for (let x = 0; x < width; x++) {
        let sx = a * x + baseSx;
        let sy = c * x + baseSy;
        if (poly) {
          const pu = (x - poly.cx) / poly.scale;
          const pu2 = pu * pu;
          const puv = pu * pv;
          sx += poly.qx[0] * pu2 + poly.qx[1] * puv + poly.qx[2] * pv2;
          sy += poly.qy[0] * pu2 + poly.qy[1] * puv + poly.qy[2] * pv2;
        }

        if (sx < 0 || sx >= width - 1 || sy < 0 || sy >= fullHeight - 1) {
          continue;
        }

        if (sourceSkyMask) {
          const msx = Math.round(sx);
          const msy = Math.round(sy);
          if (sourceSkyMask[msy * width + msx] <= 127) {
            continue;
          }
        }

        const x0 = Math.floor(sx);
        const y0 = Math.floor(sy);
        const ly0 = y0 - srcStartRow;
        if (ly0 < 0 || ly0 + 1 >= srcRows) continue;

        const fx = sx - x0;
        const fy = sy - y0;
        const w00 = (1 - fx) * (1 - fy);
        const w10 = fx * (1 - fy);
        const w01 = (1 - fx) * fy;
        const w11 = fx * fy;

        const p00 = (ly0 * width + x0) * channels;
        const p10 = p00 + channels;
        const p01 = p00 + width * channels;
        const p11 = p01 + channels;

        const dstIdx = (dstRowOff + x) * channels;
        for (let ch = 0; ch < channels; ch++) {
          dstOut[dstIdx + ch] =
            srcData[p00 + ch] * w00 +
            srcData[p10 + ch] * w10 +
            srcData[p01 + ch] * w01 +
            srcData[p11 + ch] * w11;
        }
        validMask[dstRowOff + x] = 1;
      }
    }
    return;
  }

  // Lanczos-3 interpolation
  const wx = new Float32Array(6);
  const wy = new Float32Array(6);

  for (let dy = 0; dy < dstRows; dy++) {
    const refY = dstStartRow + dy;
    const baseSx = b * refY + tx;
    const baseSy = d * refY + ty;
    const dstRowOff = dy * width;
    const pv = poly ? (refY - poly.cy) / poly.scale : 0;
    const pv2 = pv * pv;

    for (let x = 0; x < width; x++) {
      let sx = a * x + baseSx;
      let sy = c * x + baseSy;
      if (poly) {
        const pu = (x - poly.cx) / poly.scale;
        const pu2 = pu * pu;
        const puv = pu * pv;
        sx += poly.qx[0] * pu2 + poly.qx[1] * puv + poly.qx[2] * pv2;
        sy += poly.qy[0] * pu2 + poly.qy[1] * puv + poly.qy[2] * pv2;
      }

      if (sx < 0 || sx >= width - 1 || sy < 0 || sy >= fullHeight - 1) {
        continue;
      }

      if (sourceSkyMask) {
        const msx = Math.round(sx);
        const msy = Math.round(sy);
        if (sourceSkyMask[msy * width + msx] <= 127) {
          continue;
        }
      }

      const ix = Math.floor(sx);
      const iy = Math.floor(sy);
      const fx = sx - ix;
      const fy = sy - iy;

      let sumWx = 0;
      let sumWy = 0;
      for (let k = -2; k <= 3; k++) {
        const wkx = lanczos3(fx - k);
        const wky = lanczos3(fy - k);
        wx[k + 2] = wkx;
        wy[k + 2] = wky;
        sumWx += wkx;
        sumWy += wky;
      }

      const invWx = sumWx !== 0 ? 1 / sumWx : 1;
      const invWy = sumWy !== 0 ? 1 / sumWy : 1;
      const dstIdx = (dstRowOff + x) * channels;

      for (let ch = 0; ch < channels; ch++) {
        let acc = 0;
        for (let ky = -2; ky <= 3; ky++) {
          const syClamped = Math.max(srcStartRow, Math.min(srcEndRow - 1, iy + ky));
          const ly = syClamped - srcStartRow;
          const rowOff = ly * width;
          const wyVal = wy[ky + 2] * invWy;

          let rowAcc = 0;
          for (let kx = -2; kx <= 3; kx++) {
            const sxClamped = Math.max(0, Math.min(width - 1, ix + kx));
            rowAcc += srcData[(rowOff + sxClamped) * channels + ch] * wx[kx + 2];
          }
          acc += rowAcc * invWx * wyVal;
        }
        dstOut[dstIdx + ch] = acc < 0 ? 0 : acc > 1 ? 1 : acc;
      }
      validMask[dstRowOff + x] = 1;
    }
  }
}
