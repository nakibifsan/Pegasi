import type {
  FrameItem,
  FrameQualityMetrics,
  FrameQualityResult,
  QualityFlag,
  QualitySensitivity,
} from '../../types/stacking';

export interface RobustStats {
  median: number;
  mad: number;
  sigma: number;
}

export interface SessionFrameInput {
  id: string;
  order: number;
  isReference: boolean;
  metrics: FrameQualityMetrics;
}

const SENSITIVITY_PARAMS: Record<
  QualitySensitivity,
  { checkZ: number; badZ: number; absScale: number }
> = {
  relaxed: { checkZ: 3.5, badZ: 5.0, absScale: 1.25 },
  normal: { checkZ: 2.5, badZ: 3.8, absScale: 1.0 },
  strict: { checkZ: 2.0, badZ: 3.0, absScale: 0.8 },
};

/**
 * Computes median, MAD (median absolute deviation), and MAD-based robust sigma (1.4826 * MAD).
 */
export function medianAndMad(values: number[]): RobustStats {
  if (values.length === 0) return { median: 0, mad: 0, sigma: 0 };
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  const median =
    (sorted.length & 1) === 1 ? sorted[mid] : 0.5 * (sorted[mid - 1] + sorted[mid]);

  const devs = sorted.map((v) => Math.abs(v - median)).sort((a, b) => a - b);
  const mad = (devs.length & 1) === 1 ? devs[mid] : 0.5 * (devs[mid - 1] + devs[mid]);
  return { median, mad, sigma: 1.4826 * mad };
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function robustZ(value: number, stats: RobustStats, minFloor: number): number {
  const denom = Math.max(stats.sigma, minFloor);
  return (value - stats.median) / denom;
}

function getNeighbourStats(
  ordered: SessionFrameInput[],
  idx: number,
  radius: number,
  selector: (m: FrameQualityMetrics) => number | null
): RobustStats {
  const vals: number[] = [];
  const start = Math.max(0, idx - radius);
  const end = Math.min(ordered.length - 1, idx + radius);
  for (let i = start; i <= end; i++) {
    if (i === idx && ordered.length > 3) continue;
    const v = selector(ordered[i].metrics);
    if (v !== null && Number.isFinite(v)) vals.push(v);
  }
  return medianAndMad(vals);
}

/**
 * Evaluates frame quality across a session using median + MAD statistics
 * combined with local-neighbour comparisons (allowing gradual changes such as
 * moonrise, twilight, or star altitude drift).
 *
 * Conservative by design: requires both a robust z-score deviation AND a
 * meaningful absolute change so consistent sessions never flag tiny differences.
 */
export function evaluateSessionQuality(
  frames: SessionFrameInput[],
  sensitivity: QualitySensitivity = 'normal'
): Map<string, FrameQualityResult> {
  const results = new Map<string, FrameQualityResult>();
  if (frames.length === 0) return results;

  const params = SENSITIVITY_PARAMS[sensitivity];
  const ordered = [...frames].sort((a, b) => a.order - b.order);

  // Need at least 4 frames for meaningful session-relative MAD statistics
  if (ordered.length < 4) {
    for (const f of ordered) {
      if (f.metrics.alignmentFailed && !f.isReference) {
        results.set(f.id, {
          flag: 'bad',
          reasons: ['Alignment failed'],
          score: 5,
        });
      } else {
        results.set(f.id, {
          flag: 'good',
          reasons: [],
          score: 80,
        });
      }
    }
    return results;
  }

  const globalStars = medianAndMad(ordered.map((f) => f.metrics.starCount));
  const globalFwhm = medianAndMad(
    ordered.map((f) => f.metrics.medianFwhm).filter((v): v is number => v !== null)
  );
  const globalEcc = medianAndMad(
    ordered.map((f) => f.metrics.medianEccentricity).filter((v): v is number => v !== null)
  );
  const globalNoise = medianAndMad(ordered.map((f) => f.metrics.bgNoise));
  const globalMatch = medianAndMad(
    ordered.map((f) => f.metrics.matchedStarRatio).filter((v): v is number => v !== null)
  );
  const globalAlignErr = medianAndMad(
    ordered.map((f) => f.metrics.alignmentErrorPx).filter((v): v is number => v !== null)
  );

  for (let i = 0; i < ordered.length; i++) {
    const f = ordered[i];
    const m = f.metrics;
    let flag: QualityFlag = 'good';
    const reasons: string[] = [];

    const elevate = (next: QualityFlag, reason: string) => {
      if (next === 'bad') flag = 'bad';
      else if (next === 'check' && flag === 'good') flag = 'check';
      reasons.push(reason);
    };

    // 1. Failed alignment (never flag the reference frame itself)
    if (m.alignmentFailed && !f.isReference) {
      elevate('bad', 'Alignment failed');
    }

    // 2. Star count drop (clouds / heavy haze)
    // Use local neighbours too so gradual altitude/twilight shifts are forgiven.
    const localStars = getNeighbourStats(ordered, i, 3, (x) => x.starCount);
    const starBase =
      localStars.median > 0 && Math.abs(m.starCount - localStars.median) < Math.abs(m.starCount - globalStars.median)
        ? localStars
        : globalStars;
    if (starBase.median >= 5) {
      const dropPct = (starBase.median - m.starCount) / Math.max(1, starBase.median);
      const zStarGlobal = robustZ(m.starCount, globalStars, Math.max(2, globalStars.median * 0.08));
      const zStarLocal = robustZ(m.starCount, localStars, Math.max(2, localStars.median * 0.08));
      const zStar = Math.max(zStarGlobal, zStarLocal); // More forgiving of the two

      if (
        (m.starCount <= 3 && globalStars.median >= 10) ||
        (dropPct >= 0.45 * params.absScale && zStar <= -params.badZ)
      ) {
        elevate('bad', `Stars ${Math.round(dropPct * 100)}% below normal`);
      } else if (dropPct >= 0.25 * params.absScale && zStar <= -params.checkZ) {
        elevate('check', `Stars ${Math.round(dropPct * 100)}% below normal`);
      }
    }

    // 3. FWHM jump (defocus / wind shake)
    if (m.medianFwhm !== null && globalFwhm.median > 0) {
      const localFwhm = getNeighbourStats(ordered, i, 3, (x) => x.medianFwhm);
      const fwhmBase =
        localFwhm.median > 0 && m.medianFwhm - localFwhm.median < m.medianFwhm - globalFwhm.median
          ? localFwhm
          : globalFwhm;
      const fwhmDelta = m.medianFwhm - fwhmBase.median;
      const fwhmPct = fwhmDelta / Math.max(0.5, fwhmBase.median);
      const zFwhm = Math.min(
        robustZ(m.medianFwhm, globalFwhm, Math.max(0.25, globalFwhm.median * 0.08)),
        localFwhm.median > 0
          ? robustZ(m.medianFwhm, localFwhm, Math.max(0.25, localFwhm.median * 0.08))
          : Infinity
      );

      if (
        fwhmDelta >= 1.2 * params.absScale &&
        fwhmPct >= 0.35 * params.absScale &&
        zFwhm >= params.badZ
      ) {
        elevate('bad', `FWHM ${Math.round(fwhmPct * 100)}% above normal`);
      } else if (
        fwhmDelta >= 0.7 * params.absScale &&
        fwhmPct >= 0.2 * params.absScale &&
        zFwhm >= params.checkZ
      ) {
        elevate('check', `FWHM ${Math.round(fwhmPct * 100)}% above normal`);
      }
    }

    // 4. High star eccentricity WITH consistent elongation direction (shake / trailing)
    if (m.medianEccentricity !== null && globalEcc.median >= 0) {
      const eccDelta = m.medianEccentricity - globalEcc.median;
      const coherence = m.angleCoherence ?? 0;
      const zEcc = robustZ(m.medianEccentricity, globalEcc, 0.06);

      if (
        m.medianEccentricity >= 0.58 &&
        eccDelta >= 0.16 * params.absScale &&
        coherence >= 0.65 &&
        zEcc >= params.badZ
      ) {
        elevate('bad', `Trailing/shake (ecc ${m.medianEccentricity.toFixed(2)})`);
      } else if (
        m.medianEccentricity >= 0.48 &&
        eccDelta >= 0.1 * params.absScale &&
        coherence >= 0.5 &&
        zEcc >= params.checkZ
      ) {
        elevate('check', `Elongated stars (ecc ${m.medianEccentricity.toFixed(2)})`);
      }
    }

    // 5. Sky background spike vs LOCAL neighbours (allows gradual moonrise/twilight)
    const localBg = getNeighbourStats(ordered, i, 3, (x) => x.bgLevel);
    if (localBg.median > 0) {
      const bgDelta = m.bgLevel - localBg.median;
      const bgPct = bgDelta / Math.max(0.005, localBg.median);
      const zBgLocal = robustZ(m.bgLevel, localBg, Math.max(0.01, localBg.median * 0.1));

      if (
        bgDelta >= 0.08 * params.absScale &&
        bgPct >= 0.6 * params.absScale &&
        zBgLocal >= params.badZ
      ) {
        elevate('bad', `Sky ${Math.round(bgPct * 100)}% brighter than neighbors`);
      } else if (
        bgDelta >= 0.04 * params.absScale &&
        bgPct >= 0.35 * params.absScale &&
        zBgLocal >= params.checkZ
      ) {
        elevate('check', `Sky ${Math.round(bgPct * 100)}% brighter than neighbors`);
      }
    }

    // 6. Sky background noise spike vs local neighbours
    const localNoise = getNeighbourStats(ordered, i, 3, (x) => x.bgNoise);
    if (localNoise.median > 0) {
      const noiseDelta = m.bgNoise - localNoise.median;
      const noisePct = noiseDelta / Math.max(0.0005, localNoise.median);
      const zNoiseLocal = robustZ(m.bgNoise, localNoise, Math.max(0.002, localNoise.median * 0.12));

      if (
        noiseDelta >= 0.005 * params.absScale &&
        noisePct >= 0.45 * params.absScale &&
        zNoiseLocal >= params.checkZ
      ) {
        elevate('check', `Noise ${Math.round(noisePct * 100)}% above neighbors`);
      }
    }

    // 7. Matched-star ratio drop (excluding reference frame)
    if (!f.isReference && !m.alignmentFailed && m.matchedStarRatio !== null && globalMatch.median > 0) {
      const ratioDrop = globalMatch.median - m.matchedStarRatio;
      const zMatch = robustZ(m.matchedStarRatio, globalMatch, 0.08);
      if (
        m.matchedStarRatio < 0.25 &&
        ratioDrop >= 0.35 * params.absScale &&
        zMatch <= -params.badZ
      ) {
        elevate('bad', `Only ${Math.round(m.matchedStarRatio * 100)}% stars matched`);
      } else if (
        m.matchedStarRatio < 0.45 &&
        ratioDrop >= 0.2 * params.absScale &&
        zMatch <= -params.checkZ
      ) {
        elevate('check', `Low star match (${Math.round(m.matchedStarRatio * 100)}%)`);
      }
    }

    // 8. High alignment error (excluding reference frame)
    if (!f.isReference && !m.alignmentFailed && m.alignmentErrorPx !== null && globalAlignErr.median >= 0) {
      const errDelta = m.alignmentErrorPx - globalAlignErr.median;
      const zErr = robustZ(m.alignmentErrorPx, globalAlignErr, 0.35);
      if (
        m.alignmentErrorPx >= 1.5 * params.absScale &&
        errDelta >= 0.8 * params.absScale &&
        zErr >= params.checkZ
      ) {
        elevate('check', `High align error (${m.alignmentErrorPx.toFixed(1)}px)`);
      }
    }

    // Combined quality score (0..100) for "Stack best %" ranking
    const starScore =
      globalStars.median > 0 ? clamp(m.starCount / globalStars.median, 0, 1.2) / 1.2 : 0.8;
    const fwhmScore =
      m.medianFwhm !== null && globalFwhm.median > 0
        ? clamp(globalFwhm.median / Math.max(0.5, m.medianFwhm), 0, 1.2) / 1.2
        : 0.7;
    const eccScore =
      m.medianEccentricity !== null ? clamp(1 - m.medianEccentricity, 0, 1) : 0.75;
    const noiseScore =
      globalNoise.median > 0
        ? clamp(globalNoise.median / Math.max(1e-5, m.bgNoise), 0, 1.2) / 1.2
        : 0.8;
    const alignScore = m.alignmentFailed
      ? 0
      : m.matchedStarRatio !== null
        ? clamp(m.matchedStarRatio, 0, 1)
        : 0.9;

    const rawScore =
      100 *
      (0.3 * starScore + 0.3 * fwhmScore + 0.2 * eccScore + 0.1 * noiseScore + 0.1 * alignScore);

    results.set(f.id, {
      flag,
      reasons,
      score: Math.round(clamp(rawScore, 0, 100)),
    });
  }

  return results;
}

/**
 * Resolves which frame IDs should be included in the stack.
 * Manual overrides (`manualIncluded !== null`) always win.
 * Yellow `'check'` frames remain included by default.
 */
export function resolveIncludedFrameIds(
  frames: Pick<FrameItem, 'id' | 'status' | 'manualIncluded' | 'quality'>[],
  excludeRedFrames: boolean,
  stackBestPercent: number
): Set<string> {
  const ready = frames.filter((f) => f.status === 'ready');
  const included = new Set<string>();

  if (ready.length === 0) return included;

  // Manually included frames are always kept
  const manualOn = new Set<string>();
  const manualOff = new Set<string>();
  for (const f of ready) {
    if (f.manualIncluded === true) {
      manualOn.add(f.id);
      included.add(f.id);
    } else if (f.manualIncluded === false) {
      manualOff.add(f.id);
    }
  }

  // Auto-eligible frames: not manually overridden, and not red if excludeRedFrames is on
  const autoEligible = ready.filter((f) => {
    if (manualOn.has(f.id) || manualOff.has(f.id)) return false;
    if (excludeRedFrames && f.quality?.flag === 'bad') return false;
    return true;
  });

  // Apply "Stack best %" cap over ready frames
  const pct = clamp(stackBestPercent, 10, 100);
  if (pct >= 100) {
    for (const f of autoEligible) included.add(f.id);
  } else {
    const targetCount = Math.max(1, Math.ceil((ready.length * pct) / 100));
    const remainingSlots = Math.max(0, targetCount - manualOn.size);
    const ranked = [...autoEligible].sort(
      (a, b) => (b.quality?.score ?? 50) - (a.quality?.score ?? 50)
    );
    for (let i = 0; i < Math.min(remainingSlots, ranked.length); i++) {
      included.add(ranked[i].id);
    }
  }

  return included;
}
