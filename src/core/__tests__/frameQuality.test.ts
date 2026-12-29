import { describe, expect, it } from 'vitest';
import {
  combineKappaSigmaStrip,
  computeFrameBackgroundOffsets,
} from '../astro/combine';
import {
  evaluateSessionQuality,
  resolveIncludedFrameIds,
  type SessionFrameInput,
} from '../astro/frameQuality';
import {
  detectStars,
  detectStarsInStrip,
  estimateBackgroundStats,
  finalizeStarList,
} from '../astro/starDetection';
import type { FrameQualityMetrics } from '../../types/stacking';

function makeRng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s += 0x6d2b79f5;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t ^= t + Math.imul(t ^ (t >>> 7), 61 | t);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface StarDef {
  x: number;
  y: number;
  peak: number;
  sigmaX: number;
  sigmaY: number;
  angleRad?: number;
}

function renderStars(
  w: number,
  h: number,
  stars: StarDef[],
  bg: number,
  noiseAmp: number,
  seed: number,
  addSatelliteTrail = false
): Float32Array {
  const rng = makeRng(seed);
  const img = new Float32Array(w * h);
  for (let i = 0; i < img.length; i++) {
    img[i] = Math.max(0, Math.min(1, bg + (rng() + rng() - 1) * noiseAmp));
  }

  for (const st of stars) {
    const cosA = Math.cos(st.angleRad ?? 0);
    const sinA = Math.sin(st.angleRad ?? 0);
    const maxS = Math.max(st.sigmaX, st.sigmaY);
    const r = Math.ceil(maxS * 4.5);
    const x0 = Math.max(0, Math.floor(st.x - r));
    const x1 = Math.min(w - 1, Math.ceil(st.x + r));
    const y0 = Math.max(0, Math.floor(st.y - r));
    const y1 = Math.min(h - 1, Math.ceil(st.y + r));

    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const dx = x - st.x;
        const dy = y - st.y;
        const u = dx * cosA + dy * sinA;
        const v = -dx * sinA + dy * cosA;
        const val =
          st.peak *
          Math.exp(-0.5 * ((u * u) / (st.sigmaX * st.sigmaX) + (v * v) / (st.sigmaY * st.sigmaY)));
        img[y * w + x] = Math.min(1, img[y * w + x] + val);
      }
    }
  }

  if (addSatelliteTrail) {
    for (let x = 0; x < w; x++) {
      const y = Math.round(0.75 * x + 20);
      for (let dy = -1; dy <= 1; dy++) {
        const yy = y + dy;
        if (yy >= 0 && yy < h) {
          img[yy * w + x] = Math.min(1, img[yy * w + x] + (dy === 0 ? 0.7 : 0.25));
        }
      }
    }
  }

  return img;
}

function makeBaseStars(count: number, w: number, h: number, seed: number): StarDef[] {
  const rng = makeRng(seed);
  const stars: StarDef[] = [];
  for (let i = 0; i < count; i++) {
    stars.push({
      x: 24 + rng() * (w - 48),
      y: 24 + rng() * (h - 48),
      peak: 0.45 + rng() * 0.45,
      sigmaX: 1.3,
      sigmaY: 1.3,
    });
  }
  return stars;
}

function metricsFromImage(img: Float32Array, w: number, h: number): FrameQualityMetrics {
  const bg = estimateBackgroundStats(img);
  const res = detectStars(img, w, h, 5.0, 120);
  return {
    starCount: res.totalCount,
    medianFwhm: res.medianFwhm,
    medianEccentricity: res.medianEccentricity,
    medianAngleDeg: res.medianAngleDeg,
    angleCoherence: res.angleCoherence,
    bgLevel: bg.median,
    bgNoise: bg.sigma,
    bgPerChannel: [bg.median],
    matchedStarRatio: 0.9,
    alignmentErrorPx: 0.2,
    alignmentFailed: false,
  };
}

describe('Automatic Frame Quality Analysis', () => {
  it('flags clouds, shake, and defocus as bad while keeping normal frames and satellite trails good', () => {
    const W = 384;
    const H = 384;
    const baseStars = makeBaseStars(28, W, H, 100);
    const session: SessionFrameInput[] = [];

    // 10 normal frames with slight variation
    for (let i = 0; i < 10; i++) {
      const s = baseStars.map((st) => ({
        ...st,
        sigmaX: 1.25 + (i % 3) * 0.08,
        sigmaY: 1.25 + (i % 3) * 0.08,
      }));
      const img = renderStars(W, H, s, 0.04 + (i % 4) * 0.002, 0.005, 1000 + i);
      session.push({
        id: `good_${i}`,
        order: i,
        isReference: i === 0,
        metrics: metricsFromImage(img, W, H),
      });
    }

    // Cloud frame: only 6 of 28 stars visible
    const cloudImg = renderStars(W, H, baseStars.slice(0, 6), 0.04, 0.005, 2001);
    session.push({
      id: 'clouds',
      order: 10,
      isReference: false,
      metrics: metricsFromImage(cloudImg, W, H),
    });

    // Shake / trailing frame: strongly elongated stars in a consistent 30° direction
    const shakeStars = baseStars.map((st) => ({
      ...st,
      sigmaX: 2.8,
      sigmaY: 0.95,
      angleRad: Math.PI / 6,
    }));
    const shakeImg = renderStars(W, H, shakeStars, 0.04, 0.005, 2002);
    session.push({
      id: 'shake',
      order: 11,
      isReference: false,
      metrics: metricsFromImage(shakeImg, W, H),
    });

    // Defocus frame: much larger round FWHM
    const defocusStars = baseStars.map((st) => ({
      ...st,
      sigmaX: 3.1,
      sigmaY: 3.1,
    }));
    const defocusImg = renderStars(W, H, defocusStars, 0.04, 0.005, 2003);
    session.push({
      id: 'defocus',
      order: 12,
      isReference: false,
      metrics: metricsFromImage(defocusImg, W, H),
    });

    // Good frame WITH a bright satellite trail — must NOT be flagged!
    const trailImg = renderStars(W, H, baseStars, 0.04, 0.005, 2004, true);
    session.push({
      id: 'satellite_trail',
      order: 13,
      isReference: false,
      metrics: metricsFromImage(trailImg, W, H),
    });

    const results = evaluateSessionQuality(session, 'normal');

    for (let i = 0; i < 10; i++) {
      expect(results.get(`good_${i}`)?.flag).toBe('good');
    }
    expect(results.get('satellite_trail')?.flag).toBe('good');

    expect(results.get('clouds')?.flag).toBe('bad');
    expect(results.get('clouds')?.reasons.some((r) => /Stars \d+% below normal/.test(r))).toBe(true);

    expect(results.get('shake')?.flag).toBe('bad');
    expect(results.get('shake')?.reasons.some((r) => /Trailing\/shake/i.test(r))).toBe(true);

    expect(results.get('defocus')?.flag).toBe('bad');
    expect(results.get('defocus')?.reasons.some((r) => /FWHM \d+% above normal/.test(r))).toBe(true);
  });

  it('does not flag gradual moonrise/twilight drift or tiny noise in ultra-consistent sessions', () => {
    const drifting: SessionFrameInput[] = Array.from({ length: 12 }, (_, i) => ({
      id: `drift_${i}`,
      order: i,
      isReference: i === 0,
      metrics: {
        starCount: Math.round(60 - i * 2), // gradual star altitude/twilight drop
        medianFwhm: 2.8 + i * 0.03,
        medianEccentricity: 0.18 + (i % 2) * 0.01,
        medianAngleDeg: 10,
        angleCoherence: 0.25,
        bgLevel: 0.03 + i * 0.012, // gradual moonrise brightening
        bgNoise: 0.004 + i * 0.0002,
        bgPerChannel: [0.03 + i * 0.012],
        matchedStarRatio: 0.92,
        alignmentErrorPx: 0.25,
        alignmentFailed: false,
      },
    }));

    const driftRes = evaluateSessionQuality(drifting, 'normal');
    for (const f of drifting) {
      expect(driftRes.get(f.id)?.flag).not.toBe('bad');
    }

    // Ultra-consistent session with tiny 1% variations
    const consistent: SessionFrameInput[] = Array.from({ length: 10 }, (_, i) => ({
      id: `c_${i}`,
      order: i,
      isReference: i === 0,
      metrics: {
        starCount: 50 + (i % 2),
        medianFwhm: 2.5 + (i % 3) * 0.02,
        medianEccentricity: 0.2 + (i % 2) * 0.01,
        medianAngleDeg: 0,
        angleCoherence: 0.2,
        bgLevel: 0.05 + (i % 2) * 0.001,
        bgNoise: 0.004 + (i % 2) * 0.0001,
        bgPerChannel: [0.05],
        matchedStarRatio: 0.95,
        alignmentErrorPx: 0.2,
        alignmentFailed: false,
      },
    }));

    const cRes = evaluateSessionQuality(consistent, 'strict');
    for (const f of consistent) {
      expect(cRes.get(f.id)?.flag).toBe('good');
    }
  });

  it('respects Freeze Ground sky mask during star detection', () => {
    const W = 200;
    const H = 200;
    const stars: StarDef[] = [
      { x: 50, y: 40, peak: 0.8, sigmaX: 1.3, sigmaY: 1.3 }, // sky
      { x: 150, y: 60, peak: 0.8, sigmaX: 1.3, sigmaY: 1.3 }, // sky
      { x: 100, y: 160, peak: 0.9, sigmaX: 1.3, sigmaY: 1.3 }, // ground (should be masked out)
    ];
    const img = renderStars(W, H, stars, 0.03, 0.004, 77);
    const mask = new Uint8Array(W * H);
    // Top half is sky (255), bottom half is ground (0)
    mask.fill(255, 0, Math.floor(H * 0.5) * W);

    const raw = detectStarsInStrip(img, W, H, 0, 0, H, 5.0, mask);
    const res = finalizeStarList(raw, 50);
    expect(res.totalCount).toBe(2);
    expect(res.stars.every((s) => s.y < H * 0.5)).toBe(true);
  });

  it('manual overrides always win and stackBestPercent ranks by score', () => {
    const frames = [
      {
        id: 'f1',
        status: 'ready' as const,
        manualIncluded: false, // user explicitly excluded best frame
        quality: { flag: 'good' as const, reasons: [], score: 95 },
      },
      {
        id: 'f2',
        status: 'ready' as const,
        manualIncluded: null,
        quality: { flag: 'good' as const, reasons: [], score: 85 },
      },
      {
        id: 'f3',
        status: 'ready' as const,
        manualIncluded: null,
        quality: { flag: 'check' as const, reasons: ['Low star match (40%)'], score: 65 },
      },
      {
        id: 'f4',
        status: 'ready' as const,
        manualIncluded: true, // user explicitly included bad frame
        quality: { flag: 'bad' as const, reasons: ['Stars 60% below normal'], score: 20 },
      },
    ];

    const includedAll = resolveIncludedFrameIds(frames, true, 100);
    expect(includedAll.has('f1')).toBe(false); // manual off wins
    expect(includedAll.has('f2')).toBe(true);
    expect(includedAll.has('f3')).toBe(true); // yellow check stays included by default
    expect(includedAll.has('f4')).toBe(true); // manual on wins

    const includedTop50 = resolveIncludedFrameIds(frames, true, 50);
    expect(includedTop50.has('f1')).toBe(false);
    expect(includedTop50.has('f4')).toBe(true);
    expect(includedTop50.has('f2')).toBe(true);
    expect(includedTop50.has('f3')).toBe(false);
  });
});

describe('Upgraded MAD Sigma Clipping & Background Normalization', () => {
  it('rejects asymmetric outliers using separate low/high sigma and MAD', () => {
    // 10 frames, 1 pixel, 1 channel
    const values = [0.2, 0.201, 0.199, 0.202, 0.198, 0.2, 0.201, 0.199, 0.95, 0.01];
    const frameCount = values.length;
    const cube = new Uint16Array(frameCount);
    const valid = new Uint8Array(frameCount).fill(1);
    values.forEach((v, i) => {
      cube[i] = Math.round(v * 65535);
    });

    const out = new Float32Array(1);
    combineKappaSigmaStrip(cube, valid, frameCount, 1, 1, 2.5, 5, out, 2.5);
    expect(out[0]).toBeCloseTo(0.2, 2);

    // With very loose kappaLow=20 and tight kappaHigh=2.5, the low outlier (0.01) stays
    const outAsym = new Float32Array(1);
    combineKappaSigmaStrip(cube, valid, frameCount, 1, 1, 200, 5, outAsym, 2.5);
    expect(outAsym[0]).toBeLessThan(0.19);
  });

  it('normalizes background levels across frames before rejection', () => {
    // 6 frames with baseline signal + varying sky offset + 1 outlier spike
    const bgPerFrame = [0.05, 0.1, 0.15, 0.2, 0.25, 0.15];
    const offsets = computeFrameBackgroundOffsets(
      bgPerFrame.map((b) => [b]),
      1
    );
    const cube = new Uint16Array(bgPerFrame.length);
    const valid = new Uint8Array(bgPerFrame.length).fill(1);
    bgPerFrame.forEach((b, i) => {
      const val = i === 5 ? b + 0.6 : b; // frame 5 has satellite spike
      cube[i] = Math.round(val * 65535);
    });

    const out = new Float32Array(1);
    combineKappaSigmaStrip(cube, valid, bgPerFrame.length, 1, 1, 2.5, 5, out, 2.5, offsets);
    // Median background is 0.15; spike should be rejected leaving ~0.15
    expect(out[0]).toBeCloseTo(0.15, 2);
  });
});
