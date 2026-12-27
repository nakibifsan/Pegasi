import { describe, expect, it } from 'vitest';
import { alignStars, applyTransform } from '../astro/alignment';
import {
  applyBackgroundExtractionStrip,
  applySirilBackgroundStrip,
  fitBackgroundModel,
  fitSirilBackgroundModel,
  generateSampleGrid,
} from '../astro/background';
import {
  applyHorizonLineToMask,
  computeFeatheredMaskStrip,
} from '../astro/freezeGround';
import { linearToSrgb, srgbToLinear } from '../astro/colorProfile';
import {
  combineKappaSigmaStrip,
  combineMedianStrip,
  computeEffectiveStripHeight,
} from '../astro/combine';
import { calibrateRawBayer, demosaicBayerToStrips } from '../raw/bayer';
import { detectStars } from '../astro/starDetection';
import { computeSourceRowRange, warpStrip } from '../astro/warp';
import { parseTiffHeader, readTiffRowRange } from '../tiff/tiffReader';
import { encodeTiff16 } from '../tiff/tiffWriter';

interface SyntheticStar {
  x: number;
  y: number;
  peak: number;
  sigma: number;
}

/** Deterministic PRNG (Mulberry32) so tests are 100% reproducible. */
function makeRng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s += 0x6d2b79f5;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t ^= t + Math.imul(t ^ (t >>> 7), 61 | t);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function renderSyntheticStarField(
  width: number,
  height: number,
  stars: SyntheticStar[],
  bgLevel: number,
  noiseAmp: number,
  seed: number
): Float32Array {
  const rng = makeRng(seed);
  const img = new Float32Array(width * height);

  for (let i = 0; i < img.length; i++) {
    // Approximate Gaussian noise via sum of 2 uniforms
    const n = (rng() + rng() - 1) * noiseAmp;
    img[i] = Math.max(0, bgLevel + n);
  }

  for (const st of stars) {
    const r = Math.ceil(st.sigma * 4.5);
    const x0 = Math.max(0, Math.floor(st.x - r));
    const x1 = Math.min(width - 1, Math.ceil(st.x + r));
    const y0 = Math.max(0, Math.floor(st.y - r));
    const y1 = Math.min(height - 1, Math.ceil(st.y + r));
    const inv2s2 = 1 / (2 * st.sigma * st.sigma);

    for (let y = y0; y <= y1; y++) {
      const dy = y - st.y;
      for (let x = x0; x <= x1; x++) {
        const dx = x - st.x;
        const val = st.peak * Math.exp(-(dx * dx + dy * dy) * inv2s2);
        img[y * width + x] = Math.min(1, img[y * width + x] + val);
      }
    }
  }

  return img;
}

const SAMPLE_STARS: SyntheticStar[] = [
  { x: 82.35, y: 74.8, peak: 0.72, sigma: 1.4 },
  { x: 145.6, y: 112.2, peak: 0.65, sigma: 1.4 },
  { x: 230.15, y: 68.45, peak: 0.85, sigma: 1.4 },
  { x: 310.7, y: 155.9, peak: 0.58, sigma: 1.4 },
  { x: 420.25, y: 95.1, peak: 0.78, sigma: 1.4 },
  { x: 96.4, y: 265.3, peak: 0.68, sigma: 1.4 },
  { x: 198.8, y: 240.75, peak: 0.9, sigma: 1.4 },
  { x: 285.1, y: 310.4, peak: 0.62, sigma: 1.4 },
  { x: 390.55, y: 275.85, peak: 0.74, sigma: 1.4 },
  { x: 130.9, y: 410.2, peak: 0.8, sigma: 1.4 },
  { x: 260.45, y: 430.65, peak: 0.7, sigma: 1.4 },
  { x: 405.15, y: 395.3, peak: 0.66, sigma: 1.4 },
];

describe('Astrophotography Star Detection & Alignment', () => {
  it('detects synthetic Gaussian stars with sub-pixel centroid accuracy', () => {
    const W = 512;
    const H = 512;
    const img = renderSyntheticStarField(W, H, SAMPLE_STARS, 0.03, 0.004, 42);
    const res = detectStars(img, W, H, 5.0, 50);

    expect(res.totalCount).toBeGreaterThanOrEqual(SAMPLE_STARS.length);
    expect(res.medianFwhm).not.toBeNull();
    // Expected FWHM ~ 2.3548 * 1.4 = 3.30 px
    expect(res.medianFwhm!).toBeGreaterThan(2.4);
    expect(res.medianFwhm!).toBeLessThan(4.2);

    // Every synthetic star should have a detected match within 0.25 px
    for (const gt of SAMPLE_STARS) {
      const nearest = res.stars.reduce(
        (best, s) => {
          const d = Math.hypot(s.x - gt.x, s.y - gt.y);
          return d < best ? d : best;
        },
        Infinity
      );
      expect(nearest).toBeLessThan(0.25);
    }
  });

  it('aligns rotated and translated star fields via triangle matching + RANSAC', () => {
    const W = 512;
    const H = 512;
    const refImg = renderSyntheticStarField(W, H, SAMPLE_STARS, 0.03, 0.004, 101);
    const refDet = detectStars(refImg, W, H, 5.0, 50);

    // Ground truth transform mapping ref (x, y) -> src (sx, sy) around center (256, 256)
    const angle = (7.5 * Math.PI) / 180;
    const cosA = Math.cos(angle);
    const sinA = Math.sin(angle);
    const shiftX = 16.4;
    const shiftY = -11.8;

    const gtTransform = {
      a: cosA,
      b: -sinA,
      tx: 256 - (cosA * 256 - sinA * 256) + shiftX,
      c: sinA,
      d: cosA,
      ty: 256 - (sinA * 256 + cosA * 256) + shiftY,
    };

    const srcStarsGt: SyntheticStar[] = SAMPLE_STARS.map((s) => {
      const p = applyTransform(gtTransform, s.x, s.y);
      return { ...s, x: p.x, y: p.y };
    });

    const srcImg = renderSyntheticStarField(W, H, srcStarsGt, 0.03, 0.004, 202);
    const srcDet = detectStars(srcImg, W, H, 5.0, 50);

    const alignment = alignStars(refDet.stars, srcDet.stars, 2.5);
    expect(alignment).not.toBeNull();
    expect(alignment!.inliers).toBeGreaterThanOrEqual(10);
    expect(alignment!.residualPx).toBeLessThan(0.3);

    // Verify predicted coordinates match ground truth transform
    const testPt = applyTransform(alignment!.transform, 200, 300);
    const gtPt = applyTransform(gtTransform, 200, 300);
    expect(Math.hypot(testPt.x - gtPt.x, testPt.y - gtPt.y)).toBeLessThan(0.4);
  });

  it('warps and average-stacks multiple shifted frames in horizontal strips, reducing noise', () => {
    const W = 256;
    const H = 256;
    const localStars: SyntheticStar[] = [
      { x: 64.2, y: 64.7, peak: 0.7, sigma: 1.4 },
      { x: 180.5, y: 72.1, peak: 0.75, sigma: 1.4 },
      { x: 90.4, y: 175.8, peak: 0.65, sigma: 1.4 },
      { x: 195.1, y: 190.3, peak: 0.8, sigma: 1.4 },
      { x: 130.6, y: 120.4, peak: 0.85, sigma: 1.4 },
    ];

    const shifts = [
      { dx: 0, dy: 0 },
      { dx: 5.4, dy: -3.2 },
      { dx: -4.1, dy: 6.7 },
      { dx: 3.8, dy: 4.5 },
    ];

    const frames = shifts.map((sh, idx) => {
      const shiftedStars = localStars.map((s) => ({
        ...s,
        x: s.x + sh.dx,
        y: s.y + sh.dy,
      }));
      return {
        data: renderSyntheticStarField(W, H, shiftedStars, 0.05, 0.015, 300 + idx),
        transform: { a: 1, b: 0, tx: sh.dx, c: 0, d: 1, ty: sh.dy },
      };
    });

    // Stack in 64-row strips using Lanczos-3
    const stripHeight = 64;
    const stacked = new Float32Array(W * H);
    const warpBuf = new Float32Array(W * stripHeight);
    const maskBuf = new Uint8Array(W * stripHeight);

    for (let dstStart = 0; dstStart < H; dstStart += stripHeight) {
      const dstEnd = Math.min(H, dstStart + stripHeight);
      const rows = dstEnd - dstStart;
      const sum = new Float32Array(W * rows);
      const cnt = new Uint16Array(W * rows);

      for (const fr of frames) {
        const { srcStart, srcEnd } = computeSourceRowRange(
          fr.transform,
          W,
          dstStart,
          dstEnd,
          H,
          'lanczos'
        );
        const srcSlice = fr.data.subarray(srcStart * W, srcEnd * W);
        warpStrip(
          srcSlice,
          W,
          H,
          1,
          srcStart,
          srcEnd,
          dstStart,
          dstEnd,
          fr.transform,
          'lanczos',
          warpBuf,
          maskBuf
        );

        for (let p = 0; p < W * rows; p++) {
          if (maskBuf[p]) {
            sum[p] += warpBuf[p];
            cnt[p]++;
          }
        }
      }

      for (let p = 0; p < W * rows; p++) {
        stacked[dstStart * W + p] = cnt[p] > 0 ? sum[p] / cnt[p] : 0;
      }
    }

    // Check noise reduction in a star-free patch [15..45, 15..45]
    const calcStd = (buf: Float32Array) => {
      const vals: number[] = [];
      for (let y = 15; y < 45; y++) {
        for (let x = 15; x < 45; x++) vals.push(buf[y * W + x]);
      }
      const mean = vals.reduce((a, b) => a + b, 0) / vals.length;
      const variance = vals.reduce((a, b) => a + (b - mean) ** 2, 0) / vals.length;
      return Math.sqrt(variance);
    };

    const singleStd = calcStd(frames[0].data);
    const stackedStd = calcStd(stacked);
    expect(stackedStd).toBeLessThan(singleStd * 0.65);

    // Check stars remain aligned at reference positions
    const det = detectStars(stacked, W, H, 5.0, 20);
    expect(det.totalCount).toBe(localStars.length);
  });
});

describe('16-bit TIFF Roundtrip (Write + Streaming Row-Range Read)', () => {
  it('writes a 16-bit RGB TIFF with ICC profile and reads row slices accurately', async () => {
    const W = 32;
    const H = 24;
    const channels = 3;
    const data = new Float32Array(W * H * channels);
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const idx = (y * W + x) * 3;
        data[idx] = x / (W - 1);
        data[idx + 1] = y / (H - 1);
        data[idx + 2] = 0.5;
      }
    }

    const dummyIcc = new Uint8Array([0x01, 0x02, 0x03, 0x04, 0x05, 0x06]);
    const tiffBytes = encodeTiff16(data, {
      width: W,
      height: H,
      channels,
      rowsPerStrip: 8,
      color: {
        samplesPerPixel: 3,
        bitsPerSample: 16,
        photometric: 2,
        iccProfile: dummyIcc,
      },
    });

    const blob = new Blob([tiffBytes.buffer as ArrayBuffer], { type: 'image/tiff' });
    const parsed = await parseTiffHeader(blob);

    expect(parsed.width).toBe(W);
    expect(parsed.height).toBe(H);
    expect(parsed.bitsPerSample).toBe(16);
    expect(parsed.metadata.canStreamRowsDirectly).toBe(true);
    expect(parsed.color.iccProfile).toEqual(dummyIcc);

    // Read middle rows [6, 14)
    const slice = await readTiffRowRange(blob, parsed, 6, 14);
    expect(slice.length).toBe(W * 8 * 3);

    // Check pixel at (x=15, y=10 -> local row 4)
    const localIdx = (4 * W + 15) * 3;
    expect(slice[localIdx]).toBeCloseTo(15 / (W - 1), 3);
    expect(slice[localIdx + 1]).toBeCloseTo(10 / (H - 1), 3);
    expect(slice[localIdx + 2]).toBeCloseTo(0.5, 3);
  });
});

describe('Phase 2: 100-Frame Median & Kappa-Sigma Clipping', () => {
  it('bounds cube strip height for 100 frames of 24MP RGB within 128 MB', () => {
    const stripH = computeEffectiveStripHeight('kappa-sigma', 256, 100, 6000, 3);
    expect(stripH).toBeGreaterThanOrEqual(16);
    expect(stripH).toBeLessThanOrEqual(38);
    const cubeBytes = 100 * 6000 * stripH * 3 * 2;
    expect(cubeBytes).toBeLessThanOrEqual(128 * 1024 * 1024);
  });

  it('stacks 100 shifted frames with Median and Kappa-Sigma, rejecting satellite trails', () => {
    const W = 128;
    const H = 128;
    const N = 100;
    const bgLevel = 0.05;
    const noiseAmp = 0.02;
    const rng = makeRng(9001);

    const stars: SyntheticStar[] = [
      { x: 34.2, y: 38.7, peak: 0.72, sigma: 1.3 },
      { x: 92.6, y: 42.1, peak: 0.68, sigma: 1.3 },
      { x: 45.4, y: 95.8, peak: 0.75, sigma: 1.3 },
      { x: 88.1, y: 89.3, peak: 0.8, sigma: 1.3 },
    ];

    const frames = Array.from({ length: N }, (_, idx) => {
      const dx = (rng() - 0.5) * 4;
      const dy = (rng() - 0.5) * 4;
      const shiftedStars = stars.map((s) => ({ ...s, x: s.x + dx, y: s.y + dy }));
      const data = renderSyntheticStarField(W, H, shiftedStars, bgLevel, noiseAmp, 1000 + idx);

      // Inject bright satellite trails on 5 of the 100 frames across y = 64
      if (idx < 5) {
        const trailRow = Math.round(64 + dy);
        if (trailRow >= 0 && trailRow < H) {
          for (let x = 10; x < W - 10; x++) {
            data[trailRow * W + x] = 0.95;
          }
        }
      }

      return {
        data,
        transform: { a: 1, b: 0, tx: dx, c: 0, d: 1, ty: dy },
      };
    });

    const stripH = 32;
    const medianOut = new Float32Array(W * H);
    const kappaOut = new Float32Array(W * H);
    const cube = new Uint16Array(N * W * stripH);
    const validCube = new Uint8Array(N * W * stripH);
    const warpBuf = new Float32Array(W * stripH);
    const maskBuf = new Uint8Array(W * stripH);

    for (let dstStart = 0; dstStart < H; dstStart += stripH) {
      const dstEnd = Math.min(H, dstStart + stripH);
      const stripPixels = W * (dstEnd - dstStart);
      validCube.fill(0, 0, N * stripPixels);

      for (let fi = 0; fi < N; fi++) {
        const fr = frames[fi];
        const { srcStart, srcEnd } = computeSourceRowRange(
          fr.transform,
          W,
          dstStart,
          dstEnd,
          H,
          'bilinear'
        );
        const srcSlice = fr.data.subarray(srcStart * W, srcEnd * W);
        warpStrip(
          srcSlice,
          W,
          H,
          1,
          srcStart,
          srcEnd,
          dstStart,
          dstEnd,
          fr.transform,
          'bilinear',
          warpBuf,
          maskBuf
        );

        const cubeOff = fi * stripPixels;
        const validOff = fi * stripPixels;
        for (let p = 0; p < stripPixels; p++) {
          if (maskBuf[p]) {
            validCube[validOff + p] = 1;
            const v = warpBuf[p];
            cube[cubeOff + p] = v <= 0 ? 0 : v >= 1 ? 65535 : Math.round(v * 65535);
          }
        }
      }

      combineMedianStrip(
        cube,
        validCube,
        N,
        stripPixels,
        1,
        medianOut.subarray(dstStart * W, dstEnd * W)
      );
      combineKappaSigmaStrip(
        cube,
        validCube,
        N,
        stripPixels,
        1,
        2.5,
        5,
        kappaOut.subarray(dstStart * W, dstEnd * W)
      );
    }

    // Satellite trail at y=64, x=60..70 should be completely rejected by both Median and Kappa-Sigma
    for (let x = 55; x <= 75; x++) {
      expect(medianOut[64 * W + x]).toBeCloseTo(bgLevel, 2);
      expect(kappaOut[64 * W + x]).toBeCloseTo(bgLevel, 2);
    }

    // Kappa-Sigma background noise should be significantly lower than single-frame noise
    const bgPatchStd = (buf: Float32Array) => {
      const vals: number[] = [];
      for (let y = 10; y < 25; y++) {
        for (let x = 10; x < 25; x++) vals.push(buf[y * W + x]);
      }
      const mean = vals.reduce((a, b) => a + b, 0) / vals.length;
      return Math.sqrt(vals.reduce((a, b) => a + (b - mean) ** 2, 0) / vals.length);
    };

    const singleStd = bgPatchStd(frames[10].data);
    const kappaStd = bgPatchStd(kappaOut);
    expect(kappaStd).toBeLessThan(singleStd * 0.2);

    // Stars should remain intact
    const det = detectStars(kappaOut, W, H, 5.0, 20);
    expect(det.totalCount).toBe(stars.length);
  });
});

describe('RAW Bayer Calibration & Demosaicing', () => {
  it('calibrates raw sensor mosaic before demosaicing and reconstructs RGB strips', async () => {
    const rawW = 12;
    const rawH = 12;
    const topMargin = 2;
    const leftMargin = 2;
    const W = 8;
    const H = 8;
    const black = 500;
    const white = 16383;
    // RGGB pattern: 0x94949494 -> (0,0)=R, (0,1)=G, (1,0)=G, (1,1)=B
    const filters = 0x94949494;
    const cdesc = 'RGBG';

    const rawData = new Uint16Array(rawW * rawH).fill(black);
    // Fill visible area with a uniform gray signal (R=2000, G=2000, B=2000 above black)
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        rawData[(y + topMargin) * rawW + (x + leftMargin)] = black + 2000;
      }
    }

    const calibrated = calibrateRawBayer(rawData, {
      rawWidth: rawW,
      rawHeight: rawH,
      topMargin,
      leftMargin,
      width: W,
      height: H,
      filters,
      cdesc,
      blackLevel: black,
      whiteLevel: white,
      wbMultipliers: [1, 1, 1],
    });

    const expectedVal = 2000 / (white - black);
    expect(calibrated[0]).toBeCloseTo(expectedVal, 5);

    const outRgb = new Uint16Array(W * H * 3);
    await demosaicBayerToStrips(calibrated, W, H, filters, cdesc, 4, (strip, y0) => {
      outRgb.set(strip, y0 * W * 3);
    });

    const expectedU16 = Math.round(expectedVal * 65535);
    // Interior pixel (x=3, y=3) should have exact R, G, B
    const idx = (3 * W + 3) * 3;
    expect(Math.abs(outRgb[idx] - expectedU16)).toBeLessThanOrEqual(2);
    expect(Math.abs(outRgb[idx + 1] - expectedU16)).toBeLessThanOrEqual(2);
    expect(Math.abs(outRgb[idx + 2] - expectedU16)).toBeLessThanOrEqual(2);
  });

  it('calibrates RAW Bayer mosaic with Master Bias, Dark, and Flat before demosaicing', () => {
    const W = 8;
    const H = 8;
    const black = 100;
    const white = 10100;
    const filters = 0x94949494;
    const cdesc = 'RGBG';

    const rawData = new Uint16Array(W * H);
    const masterBias = new Float32Array(W * H).fill(50);
    const masterDark = new Float32Array(W * H).fill(30);
    const masterFlat = new Float32Array(W * H).fill(0.5); // vignetted 0.5x

    // Signal = 1000 ADU * 0.5 (flat) + 50 (bias) + 30 (dark) + 100 (black) = 680
    rawData.fill(680);

    const calibrated = calibrateRawBayer(rawData, {
      rawWidth: W,
      rawHeight: H,
      topMargin: 0,
      leftMargin: 0,
      width: W,
      height: H,
      filters,
      cdesc,
      blackLevel: black,
      whiteLevel: white,
      masterBias,
      masterDark,
      masterFlat,
    });

    // After subtracting black(100), bias(50), dark(30) => 500, divided by flat(0.5) => 1000 / 10000 = 0.1
    expect(calibrated[0]).toBeCloseTo(0.1, 4);
  });
});

describe('Distortion Correction & Light Pollution Removal', () => {
  it('fits 2nd-order polynomial distortion for untracked wide-angle star fields', () => {
    const W = 512;
    const H = 512;
    const refImg = renderSyntheticStarField(W, H, SAMPLE_STARS, 0.03, 0.003, 555);
    const refDet = detectStars(refImg, W, H, 5.0, 50);

    // Apply a nonlinear quadratic distortion + shift
    const distort = (x: number, y: number) => {
      const u = (x - 256) / 256;
      const v = (y - 256) / 256;
      return {
        x: x + 10.5 + 4.2 * u * u - 2.1 * u * v,
        y: y - 7.3 + 3.5 * v * v + 1.8 * u * v,
      };
    };

    const srcStarsGt = SAMPLE_STARS.map((s) => {
      const p = distort(s.x, s.y);
      return { ...s, x: p.x, y: p.y };
    });
    const srcImg = renderSyntheticStarField(W, H, srcStarsGt, 0.03, 0.003, 666);
    const srcDet = detectStars(srcImg, W, H, 5.0, 50);

    const res = alignStars(refDet.stars, srcDet.stars, 5.0, 'complex');
    expect(res).not.toBeNull();
    expect(res!.transform.poly).toBeDefined();
    expect(res!.residualPx).toBeLessThan(0.5);
  });

  it('extracts and removes 2D light pollution gradient while preserving stars', () => {
    const W = 128;
    const H = 128;
    const img = new Float32Array(W * H * 3);

    // Create synthetic RGB image with a strong diagonal light pollution gradient
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const lp = 0.05 + 0.35 * (x / W) + 0.25 * (y / H);
        const idx = (y * W + x) * 3;
        img[idx] = lp;
        img[idx + 1] = lp * 0.8;
        img[idx + 2] = lp * 0.6;
      }
    }
    // Add a bright star at (64, 64)
    img[(64 * W + 64) * 3] = 0.95;
    img[(64 * W + 64) * 3 + 1] = 0.95;
    img[(64 * W + 64) * 3 + 2] = 0.95;

    const model = fitBackgroundModel(img, W, H, 3);
    const out = new Float32Array(img.length);
    applyBackgroundExtractionStrip(img, out, W, H, 3, 0, H, model);

    // Corners should now be flat near the sky floor (~0.015)
    expect(out[0]).toBeLessThan(0.03);
    expect(out[((H - 1) * W + (W - 1)) * 3]).toBeLessThan(0.03);
    // Star peak should remain bright
    expect(out[(64 * W + 64) * 3]).toBeGreaterThan(0.5);
  });
});

describe('Siril-Style Background Extraction (Polynomial, RBF/TPS, Linearization)', () => {
  it('removes a known linear/quadratic gradient while preserving star brightness', () => {
    const W = 256;
    const H = 256;
    const stars: SyntheticStar[] = [
      { x: 64.5, y: 64.5, peak: 0.45, sigma: 1.5 },
      { x: 192.5, y: 70.5, peak: 0.45, sigma: 1.5 },
      { x: 75.5, y: 190.5, peak: 0.45, sigma: 1.5 },
      { x: 185.5, y: 185.5, peak: 0.45, sigma: 1.5 },
    ];

    const starField = renderSyntheticStarField(W, H, stars, 0.0, 0.001, 777);
    const img = new Float32Array(W * H);

    // Add a known quadratic light pollution gradient + black border on left 8px
    for (let y = 0; y < H; y++) {
      const v = y / H - 0.5;
      for (let x = 0; x < W; x++) {
        if (x < 8) {
          img[y * W + x] = 0;
          continue;
        }
        const u = x / W - 0.5;
        const grad = 0.12 + 0.18 * u + 0.14 * v + 0.1 * u * u;
        img[y * W + x] = Math.min(1, starField[y * W + x] + grad);
      }
    }

    const boxes = generateSampleGrid(img, W, H, 1, 10, 16);
    // Border boxes near x < 8 should be automatically rejected
    const borderRejected = boxes.filter((b) => b.rejectedReason === 'border');
    expect(borderRejected.length).toBeGreaterThan(0);

    const model = fitSirilBackgroundModel(boxes, 1, {
      modelType: 'polynomial',
      polyDegree: 2,
      rbfSmoothing: 0,
    });

    const out = new Float32Array(W * H);
    applySirilBackgroundStrip(img, out, W, H, 1, 0, H, model, 'subtract');

    // Measure background flatness at 4 star-free corners (away from 8px border)
    const bgA = out[20 * W + 24];
    const bgB = out[20 * W + 230];
    const bgC = out[230 * W + 24];
    const bgD = out[230 * W + 230];
    expect(Math.max(bgA, bgB, bgC, bgD) - Math.min(bgA, bgB, bgC, bgD)).toBeLessThan(0.01);

    // Verify star brightness above local background is preserved (~0.45)
    for (const st of stars) {
      const sx = Math.round(st.x);
      const sy = Math.round(st.y);
      const localBg = out[(sy + 12) * W + sx];
      const starPeakAboveBg = out[sy * W + sx] - localBg;
      expect(starPeakAboveBg).toBeCloseTo(0.45, 1);
    }
  });

  it('corrects radial vignetting via RBF / Thin-Plate Spline in Division mode', () => {
    const W = 192;
    const H = 192;
    const img = new Float32Array(W * H);
    const starX = 48;
    const starY = 48;

    for (let y = 0; y < H; y++) {
      const dy = (y - H / 2) / (H / 2);
      for (let x = 0; x < W; x++) {
        const dx = (x - W / 2) / (W / 2);
        const vig = Math.max(0.4, 1.0 - 0.35 * (dx * dx + dy * dy));
        const star = x === starX && y === starY ? 0.3 : 0;
        img[y * W + x] = (0.2 + star) * vig;
      }
    }

    const boxes = generateSampleGrid(img, W, H, 1, 8, 12);
    const model = fitSirilBackgroundModel(boxes, 1, {
      modelType: 'rbf',
      polyDegree: 1,
      rbfSmoothing: 0.05,
    });

    const out = new Float32Array(W * H);
    applySirilBackgroundStrip(img, out, W, H, 1, 0, H, model, 'divide');

    const centerBg = out[96 * W + 96];
    const cornerBg = out[15 * W + 15];
    expect(Math.abs(centerBg - cornerBg)).toBeLessThan(0.015);
  });

  it('roundtrips sRGB linearization and delinearization accurately', () => {
    for (const v of [0, 0.02, 0.18, 0.5, 0.85, 1]) {
      expect(linearToSrgb(srgbToLinear(v))).toBeCloseTo(v, 5);
    }
  });

  it('crops a 16-bit TIFF strip-by-strip while preserving pixel values and ICC profile', async () => {
    const W = 32;
    const H = 24;
    const channels = 3;
    const data = new Float32Array(W * H * channels);
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const idx = (y * W + x) * 3;
        data[idx] = x / (W - 1);
        data[idx + 1] = y / (H - 1);
        data[idx + 2] = 0.25;
      }
    }

    const dummyIcc = new Uint8Array([0x0a, 0x0b, 0x0c, 0x0d]);
    const tiffBytes = encodeTiff16(data, {
      width: W,
      height: H,
      channels,
      rowsPerStrip: 8,
      color: { samplesPerPixel: 3, bitsPerSample: 16, photometric: 2, iccProfile: dummyIcc },
    });
    const srcBlob = new Blob([tiffBytes.buffer as ArrayBuffer], { type: 'image/tiff' });
    const parsed = await parseTiffHeader(srcBlob);

    const cropX = 6;
    const cropY = 4;
    const cropW = 16;
    const cropH = 12;
    const srcSlice = await readTiffRowRange(srcBlob, parsed, cropY, cropY + cropH);
    const cropped = new Float32Array(cropW * cropH * channels);
    for (let r = 0; r < cropH; r++) {
      const srcOff = (r * W + cropX) * channels;
      cropped.set(srcSlice.subarray(srcOff, srcOff + cropW * channels), r * cropW * channels);
    }

    const outBytes = encodeTiff16(cropped, {
      width: cropW,
      height: cropH,
      channels,
      rowsPerStrip: 8,
      color: parsed.color,
    });
    const outParsed = await parseTiffHeader(
      new Blob([outBytes.buffer as ArrayBuffer], { type: 'image/tiff' })
    );

    expect(outParsed.width).toBe(cropW);
    expect(outParsed.height).toBe(cropH);
    expect(outParsed.color.iccProfile).toEqual(dummyIcc);

    const verifySlice = await readTiffRowRange(
      new Blob([outBytes.buffer as ArrayBuffer], { type: 'image/tiff' }),
      outParsed,
      0,
      cropH
    );
    // Pixel (0, 0) of cropped image should equal (cropX, cropY) of source
    expect(verifySlice[0]).toBeCloseTo(cropX / (W - 1), 3);
    expect(verifySlice[1]).toBeCloseTo(cropY / (H - 1), 3);
    expect(verifySlice[2]).toBeCloseTo(0.25, 3);
  });
});

describe('Freeze Ground (Landscape Astrophotography)', () => {
  it('rejects warped pixels whose source position falls inside the ground mask', () => {
    const W = 32;
    const H = 32;
    const skyMask = new Uint8Array(W * H);
    // Top half (y < 16) is sky (255), bottom half (y >= 16) is ground (0)
    skyMask.fill(255, 0, 16 * W);

    const src = new Float32Array(W * H);
    src.fill(0.1, 0, 16 * W); // dark sky
    src.fill(0.9, 16 * W); // bright ground

    // Shift sky downward in source (+4 rows): ref y=14 maps to src sy=18 (which is in the ground!)
    const transform = { a: 1, b: 0, tx: 0, c: 0, d: 1, ty: 4 };
    const dst = new Float32Array(W * H);
    const valid = new Uint8Array(W * H);

    warpStrip(src, W, H, 1, 0, H, 0, H, transform, 'bilinear', dst, valid, skyMask);

    // ref y=10 -> src y=14 (sky) -> valid
    expect(valid[10 * W + 16]).toBe(1);
    expect(dst[10 * W + 16]).toBeCloseTo(0.1, 3);

    // ref y=14 -> src y=18 (ground) -> MUST be rejected so bright ground doesn't smear into sky!
    expect(valid[14 * W + 16]).toBe(0);
  });

  it('feathers the sky mask boundary per strip and applies horizon line', () => {
    const W = 32;
    const H = 32;
    const mask = new Uint8Array(W * H);
    applyHorizonLineToMask(mask, W, H, 0, 0.5, 1, 0.5);

    expect(mask[4 * W + 16]).toBe(255); // above horizon
    expect(mask[28 * W + 16]).toBe(0); // below horizon

    const feathered = computeFeatheredMaskStrip(mask, W, H, 12, 20, 4);
    // At y=12 (local 0), fully sky
    expect(feathered[0 * W + 16]).toBe(1);
    // At horizon transition y=16 (local 4), smoothly feathered ~0.5
    expect(feathered[4 * W + 16]).toBeGreaterThan(0.2);
    expect(feathered[4 * W + 16]).toBeLessThan(0.8);
  });
});
