import type { DetectedStar, DistortionMode, Transform2D } from '../../types/stacking';

export interface AlignmentResult {
  transform: Transform2D;
  inliers: number;
  residualPx: number;
}

interface TriangleDesc {
  /** Normalized ratios: u = mid/max, v = min/max */
  u: number;
  v: number;
  /** Star indices ordered as: [opposite max side, opposite mid side, opposite min side] */
  i0: number;
  i1: number;
  i2: number;
}

export const IDENTITY_TRANSFORM: Transform2D = {
  a: 1,
  b: 0,
  tx: 0,
  c: 0,
  d: 1,
  ty: 0,
};

export function applyTransform(t: Transform2D, x: number, y: number): { x: number; y: number } {
  let sx = t.a * x + t.b * y + t.tx;
  let sy = t.c * x + t.d * y + t.ty;
  if (t.poly) {
    const u = (x - t.poly.cx) / t.poly.scale;
    const v = (y - t.poly.cy) / t.poly.scale;
    const u2 = u * u;
    const uv = u * v;
    const v2 = v * v;
    sx += t.poly.qx[0] * u2 + t.poly.qx[1] * uv + t.poly.qx[2] * v2;
    sy += t.poly.qy[0] * u2 + t.poly.qy[1] * uv + t.poly.qy[2] * v2;
  }
  return { x: sx, y: sy };
}

function buildTriangles(stars: DetectedStar[], maxStars = 36): TriangleDesc[] {
  const n = Math.min(stars.length, maxStars);
  const tris: TriangleDesc[] = [];

  for (let a = 0; a < n; a++) {
    for (let b = a + 1; b < n; b++) {
      const dab = Math.hypot(stars[a].x - stars[b].x, stars[a].y - stars[b].y);
      if (dab < 15) continue;
      for (let c = b + 1; c < n; c++) {
        const dac = Math.hypot(stars[a].x - stars[c].x, stars[a].y - stars[c].y);
        const dbc = Math.hypot(stars[b].x - stars[c].x, stars[b].y - stars[c].y);
        if (dac < 15 || dbc < 15) continue;

        // Sides opposite to (a, b, c) are (dbc, dac, dab)
        const sides = [
          { len: dbc, opp: a },
          { len: dac, opp: b },
          { len: dab, opp: c },
        ].sort((s1, s2) => s2.len - s1.len); // descending: [max, mid, min]

        const maxLen = sides[0].len;
        const midLen = sides[1].len;
        const minLen = sides[2].len;

        // Skip nearly degenerate or nearly isosceles triangles (ambiguous vertex order)
        if (minLen / maxLen < 0.08) continue;
        if ((maxLen - midLen) / maxLen < 0.01 || (midLen - minLen) / maxLen < 0.01) continue;

        tris.push({
          u: midLen / maxLen,
          v: minLen / maxLen,
          i0: sides[0].opp,
          i1: sides[1].opp,
          i2: sides[2].opp,
        });
      }
    }
  }

  return tris;
}

/**
 * Solves a 2D similarity transform (translation, rotation, uniform scale) from >= 2 point pairs
 * mapping (rx, ry) -> (sx, sy).
 */
function fitSimilarityTransform(
  pairs: Array<{ rx: number; ry: number; sx: number; sy: number }>
): Transform2D | null {
  const n = pairs.length;
  if (n < 2) return null;

  let meanRx = 0, meanRy = 0, meanSx = 0, meanSy = 0;
  for (const p of pairs) {
    meanRx += p.rx;
    meanRy += p.ry;
    meanSx += p.sx;
    meanSy += p.sy;
  }
  meanRx /= n;
  meanRy /= n;
  meanSx /= n;
  meanSy /= n;

  let numA = 0, numB = 0, den = 0;
  for (const p of pairs) {
    const drx = p.rx - meanRx;
    const dry = p.ry - meanRy;
    const dsx = p.sx - meanSx;
    const dsy = p.sy - meanSy;
    numA += drx * dsx + dry * dsy;
    numB += drx * dsy - dry * dsx;
    den += drx * drx + dry * dry;
  }

  if (den < 1e-6) return null;
  const a = numA / den;
  const c = numB / den;
  const b = -c;
  const d = a;
  const tx = meanSx - (a * meanRx + b * meanRy);
  const ty = meanSy - (c * meanRx + d * meanRy);

  return { a, b, tx, c, d, ty };
}

/**
 * Solves a least-squares 2D affine transform mapping (rx, ry) -> (sx, sy) from >= 3 point pairs.
 */
export function fitAffineTransform(
  pairs: Array<{ rx: number; ry: number; sx: number; sy: number }>
): Transform2D | null {
  const n = pairs.length;
  if (n < 3) return fitSimilarityTransform(pairs);

  // Normal equations for [rx, ry, 1] * [a, b, tx]^T = sx and [c, d, ty]^T = sy
  let sxx = 0, sxy = 0, sx1 = 0;
  let syy = 0, sy1 = 0;
  let bx0 = 0, bx1 = 0, bx2 = 0;
  let by0 = 0, by1 = 0, by2 = 0;

  for (const p of pairs) {
    sxx += p.rx * p.rx;
    sxy += p.rx * p.ry;
    sx1 += p.rx;
    syy += p.ry * p.ry;
    sy1 += p.ry;

    bx0 += p.rx * p.sx;
    bx1 += p.ry * p.sx;
    bx2 += p.sx;

    by0 += p.rx * p.sy;
    by1 += p.ry * p.sy;
    by2 += p.sy;
  }

  const m = [
    [sxx, sxy, sx1],
    [sxy, syy, sy1],
    [sx1, sy1, n],
  ];

  const solve3x3 = (rhs: [number, number, number]): [number, number, number] | null => {
    const a = m.map((row, idx) => [...row, rhs[idx]]);
    for (let col = 0; col < 3; col++) {
      let pivot = col;
      for (let r = col + 1; r < 3; r++) {
        if (Math.abs(a[r][col]) > Math.abs(a[pivot][col])) pivot = r;
      }
      if (Math.abs(a[pivot][col]) < 1e-9) return null;
      [a[col], a[pivot]] = [a[pivot], a[col]];
      const div = a[col][col];
      for (let k = col; k < 4; k++) a[col][k] /= div;
      for (let r = 0; r < 3; r++) {
        if (r === col) continue;
        const factor = a[r][col];
        for (let k = col; k < 4; k++) a[r][k] -= factor * a[col][k];
      }
    }
    return [a[0][3], a[1][3], a[2][3]];
  };

  const rxCoeff = solve3x3([bx0, bx1, bx2]);
  const ryCoeff = solve3x3([by0, by1, by2]);
  if (!rxCoeff || !ryCoeff) return null;

  return {
    a: rxCoeff[0],
    b: rxCoeff[1],
    tx: rxCoeff[2],
    c: ryCoeff[0],
    d: ryCoeff[1],
    ty: ryCoeff[2],
  };
}

/**
 * Solves a 6-term 2D quadratic polynomial transform mapping (rx, ry) -> (sx, sy)
 * for untracked wide-angle lens/perspective distortion correction.
 */
export function fitPolynomialTransform(
  pairs: Array<{ rx: number; ry: number; sx: number; sy: number }>
): Transform2D | null {
  const n = pairs.length;
  if (n < 8) return fitAffineTransform(pairs);

  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const p of pairs) {
    if (p.rx < minX) minX = p.rx;
    if (p.rx > maxX) maxX = p.rx;
    if (p.ry < minY) minY = p.ry;
    if (p.ry > maxY) maxY = p.ry;
  }
  const cx = 0.5 * (minX + maxX);
  const cy = 0.5 * (minY + maxY);
  const scale = Math.max(100, 0.5 * Math.hypot(maxX - minX, maxY - minY));

  const m = Array.from({ length: 6 }, () => new Float64Array(6));
  const bx = new Float64Array(6);
  const by = new Float64Array(6);

  for (const p of pairs) {
    const u = (p.rx - cx) / scale;
    const v = (p.ry - cy) / scale;
    const basis = [1, u, v, u * u, u * v, v * v];
    for (let r = 0; r < 6; r++) {
      bx[r] += basis[r] * p.sx;
      by[r] += basis[r] * p.sy;
      for (let c = 0; c < 6; c++) {
        m[r][c] += basis[r] * basis[c];
      }
    }
  }

  const solve6x6 = (rhs: Float64Array): number[] | null => {
    const a = m.map((row, idx) => [...row, rhs[idx]]);
    for (let col = 0; col < 6; col++) {
      let pivot = col;
      for (let r = col + 1; r < 6; r++) {
        if (Math.abs(a[r][col]) > Math.abs(a[pivot][col])) pivot = r;
      }
      if (Math.abs(a[pivot][col]) < 1e-10) return null;
      [a[col], a[pivot]] = [a[pivot], a[col]];
      const div = a[col][col];
      for (let k = col; k < 7; k++) a[col][k] /= div;
      for (let r = 0; r < 6; r++) {
        if (r === col) continue;
        const factor = a[r][col];
        for (let k = col; k < 7; k++) a[r][k] -= factor * a[col][k];
      }
    }
    return a.map((row) => row[6]);
  };

  const px = solve6x6(bx);
  const py = solve6x6(by);
  if (!px || !py) return null;

  const invS = 1 / scale;
  const aLin = px[1] * invS;
  const bLin = px[2] * invS;
  const tx = px[0] - aLin * cx - bLin * cy;

  const cLin = py[1] * invS;
  const dLin = py[2] * invS;
  const ty = py[0] - cLin * cx - dLin * cy;

  return {
    a: aLin,
    b: bLin,
    tx,
    c: cLin,
    d: dLin,
    ty,
    poly: {
      cx,
      cy,
      scale,
      qx: [px[3], px[4], px[5]],
      qy: [py[3], py[4], py[5]],
    },
  };
}

function countInliers(
  transform: Transform2D,
  refStars: DetectedStar[],
  srcStars: DetectedStar[],
  tolSq: number
): Array<{ rx: number; ry: number; sx: number; sy: number; errSq: number }> {
  const inliers: Array<{ rx: number; ry: number; sx: number; sy: number; errSq: number }> = [];
  const usedSrc = new Set<number>();

  for (const r of refStars) {
    const pred = applyTransform(transform, r.x, r.y);
    let bestIdx = -1;
    let bestErrSq = tolSq;
    for (let j = 0; j < srcStars.length; j++) {
      if (usedSrc.has(j)) continue;
      const dx = srcStars[j].x - pred.x;
      const dy = srcStars[j].y - pred.y;
      const errSq = dx * dx + dy * dy;
      if (errSq < bestErrSq) {
        bestErrSq = errSq;
        bestIdx = j;
      }
    }
    if (bestIdx !== -1) {
      usedSrc.add(bestIdx);
      inliers.push({
        rx: r.x,
        ry: r.y,
        sx: srcStars[bestIdx].x,
        sy: srcStars[bestIdx].y,
        errSq: bestErrSq,
      });
    }
  }

  return inliers;
}

/**
 * Aligns `srcStars` to `refStars` using triangle asterism matching + RANSAC,
 * returning the transform mapping reference coordinates -> source coordinates.
 */
export function alignStars(
  refStars: DetectedStar[],
  srcStars: DetectedStar[],
  tolerancePx = 2.5,
  distortionMode: DistortionMode = 'none'
): AlignmentResult | null {
  if (refStars.length < 4 || srcStars.length < 4) return null;

  const refTris = buildTriangles(refStars, 36);
  const srcTris = buildTriangles(srcStars, 36);
  if (refTris.length === 0 || srcTris.length === 0) return null;

  // Spatial bucket index on (u, v) for srcTris
  const binSize = 0.015;
  const buckets = new Map<string, TriangleDesc[]>();
  for (const t of srcTris) {
    const bu = Math.floor(t.u / binSize);
    const bv = Math.floor(t.v / binSize);
    const key = `${bu},${bv}`;
    let list = buckets.get(key);
    if (!list) {
      list = [];
      buckets.set(key, list);
    }
    list.push(t);
  }

  // Collect candidate triangle matches
  const candidates: Array<{ rt: TriangleDesc; st: TriangleDesc; dist: number }> = [];
  const uvTol = 0.015;

  for (const rt of refTris) {
    const bu = Math.floor(rt.u / binSize);
    const bv = Math.floor(rt.v / binSize);
    for (let du = -1; du <= 1; du++) {
      for (let dv = -1; dv <= 1; dv++) {
        const list = buckets.get(`${bu + du},${bv + dv}`);
        if (!list) continue;
        for (const st of list) {
          const dU = Math.abs(rt.u - st.u);
          const dV = Math.abs(rt.v - st.v);
          if (dU < uvTol && dV < uvTol) {
            candidates.push({ rt, st, dist: dU + dV });
          }
        }
      }
    }
  }

  if (candidates.length === 0) return null;
  candidates.sort((a, b) => a.dist - b.dist);

  const tolSq = tolerancePx * tolerancePx;
  const maxTrials = Math.min(candidates.length, 300);

  let bestTransform: Transform2D | null = null;
  let bestInliers: Array<{ rx: number; ry: number; sx: number; sy: number; errSq: number }> = [];

  for (let i = 0; i < maxTrials; i++) {
    const { rt, st } = candidates[i];
    const pairs = [
      {
        rx: refStars[rt.i0].x,
        ry: refStars[rt.i0].y,
        sx: srcStars[st.i0].x,
        sy: srcStars[st.i0].y,
      },
      {
        rx: refStars[rt.i1].x,
        ry: refStars[rt.i1].y,
        sx: srcStars[st.i1].x,
        sy: srcStars[st.i1].y,
      },
      {
        rx: refStars[rt.i2].x,
        ry: refStars[rt.i2].y,
        sx: srcStars[st.i2].x,
        sy: srcStars[st.i2].y,
      },
    ];

    const hypothesis = fitSimilarityTransform(pairs);
    if (!hypothesis) continue;

    // Reject extreme scale distortion (> 10% scale change)
    const scale = Math.hypot(hypothesis.a, hypothesis.c);
    if (scale < 0.9 || scale > 1.1) continue;

    const inliers = countInliers(hypothesis, refStars, srcStars, tolSq);
    if (inliers.length > bestInliers.length) {
      bestInliers = inliers;
      bestTransform = hypothesis;
      // Early exit if we matched almost all stars
      if (bestInliers.length >= Math.min(refStars.length, srcStars.length) * 0.85 && bestInliers.length >= 12) {
        break;
      }
    }
  }

  if (!bestTransform || bestInliers.length < 4) return null;

  // Refine with least-squares affine or 2nd-order polynomial fit on all inliers
  const refined =
    distortionMode === 'complex' && bestInliers.length >= 10
      ? fitPolynomialTransform(bestInliers) ?? fitAffineTransform(bestInliers)
      : fitAffineTransform(bestInliers);
  if (refined) {
    const refinedInliers = countInliers(refined, refStars, srcStars, tolSq);
    if (refinedInliers.length >= bestInliers.length) {
      bestTransform = refined;
      bestInliers = refinedInliers;
    }
  }

  let sumErrSq = 0;
  for (const inl of bestInliers) sumErrSq += inl.errSq;
  const residualPx = Math.sqrt(sumErrSq / bestInliers.length);

  return {
    transform: bestTransform,
    inliers: bestInliers.length,
    residualPx,
  };
}
