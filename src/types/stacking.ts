export type ImageFormat = 'tiff' | 'jpeg' | 'png' | 'raw';

export type InterpolationMethod = 'bilinear' | 'lanczos';

export type StackMethod = 'average' | 'median' | 'kappa-sigma';

export type DistortionMode = 'none' | 'complex';

export type CalibrationType = 'bias' | 'dark' | 'flat';

export type GroundStackMode = 'stack' | 'reference-only';

export type ThemeMode = 'dark' | 'light';

export type QualitySensitivity = 'relaxed' | 'normal' | 'strict';

export type QualityFlag = 'good' | 'check' | 'bad';

export interface FrameQualityMetrics {
  starCount: number;
  medianFwhm: number | null;
  medianEccentricity: number | null;
  medianAngleDeg: number | null;
  angleCoherence: number | null;
  bgLevel: number;
  bgNoise: number;
  bgPerChannel: number[];
  matchedStarRatio: number | null;
  alignmentErrorPx: number | null;
  alignmentFailed: boolean;
}

export interface FrameQualityResult {
  flag: QualityFlag;
  reasons: string[];
  score: number;
}

/**
 * 2D transform mapping reference frame coordinates (x, y)
 * to source frame coordinates (sx, sy) for backward-mapping warp.
 * Base affine:
 *   sx = a * x + b * y + tx
 *   sy = c * x + d * y + ty
 * Optional 2nd-order polynomial terms (for untracked wide-angle lens distortion):
 *   u = (x - cx) / scale, v = (y - cy) / scale
 *   sx += qx[0]*u^2 + qx[1]*u*v + qx[2]*v^2
 *   sy += qy[0]*u^2 + qy[1]*u*v + qy[2]*v^2
 */
export interface Transform2D {
  a: number;
  b: number;
  tx: number;
  c: number;
  d: number;
  ty: number;
  poly?: {
    cx: number;
    cy: number;
    scale: number;
    qx: [number, number, number];
    qy: [number, number, number];
  };
}

export interface DetectedStar {
  x: number;
  y: number;
  flux: number;
  peak: number;
  fwhm: number;
  eccentricity?: number;
  angleRad?: number;
}

export interface ColorMetadata {
  iccProfile?: Uint8Array;
  photometric?: number;
  samplesPerPixel: number;
  bitsPerSample: number;
  /** Optional TIFF TransferFunction (tag 301) if present in input */
  transferFunction?: Uint16Array;
}

export interface FrameMetadata {
  width: number;
  height: number;
  channels: number; // 1 (grayscale) or 3 (RGB)
  bitDepth: 8 | 16;
  format: ImageFormat;
  compression: number; // TIFF compression tag (1 = none, 5 = LZW, 8/32946 = Deflate, 32773 = PackBits)
  canStreamRowsDirectly: boolean;
  color: ColorMetadata;
}

export interface FrameItem {
  id: string;
  file: File;
  name: string;
  size: number;
  included: boolean;
  /** Manual user override: null = automatic quality selection, true/false = user forced */
  manualIncluded: boolean | null;
  isReference: boolean;
  status: 'pending' | 'analyzing' | 'ready' | 'error';
  error?: string;
  metadata?: FrameMetadata;
  starCount: number | null;
  fwhm: number | null;
  qualityMetrics?: FrameQualityMetrics;
  quality?: FrameQualityResult;
  transform: Transform2D | null;
  inliers: number | null;
  residualPx: number | null;
  /** Downsampled RGB(A) preview thumbnail/buffer (linear or sRGB Uint8ClampedArray) */
  preview?: {
    width: number;
    height: number;
    /** Normalized [0..1] RGB float data (3 channels) for auto-stretch preview */
    rgbFloat: Float32Array;
  };
  opfsKey?: string;
}

export interface StackSettings {
  interpolation: InterpolationMethod;
  stackMethod: StackMethod;
  kappa: number;
  kappaLow: number;
  kappaHigh: number;
  kappaIterations: number;
  qualitySensitivity: QualitySensitivity;
  excludeRedFrames: boolean;
  stackBestPercent: number;
  distortionCorrection: DistortionMode;
  freezeGround: boolean;
  groundMode: GroundStackMode;
  maskFeatherPx: number;
  autoStretch: boolean;
  stretchIntensity: number;
  removeLightPollution: boolean;
  exportApplyBackgroundExtraction: boolean;
  exportApplyStretch: boolean;
  detectionThresholdSigma: number;
  maxStars: number;
  ransacTolerancePx: number;
  stripHeight: number;
}

export type PipelinePhase =
  | 'idle'
  | 'checking'
  | 'analyzing'
  | 'stacking'
  | 'exporting'
  | 'done'
  | 'cancelled'
  | 'error';

export interface ProgressState {
  phase: PipelinePhase;
  current: number;
  total: number;
  message: string;
  etaSeconds: number | null;
  startedAt: number | null;
}

export interface StorageCheckResult {
  ok: boolean;
  availableBytes: number;
  requiredBytes: number;
  deviceMemoryGB?: number;
  message?: string;
}
