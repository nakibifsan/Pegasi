import LibRaw from 'libraw-wasm';
import type { CalibrationType } from '../../types/stacking';
import { cacheFrameToOpfs, inspectFrameMetadata, readFrameRowRange } from '../io/frameLoader';
import { isRawFile } from '../raw/rawDecoder';
import { openOpfsWriter, readOpfsRowRange } from '../storage/opfsCache';

export interface RawMasterCalibration {
  width: number;
  height: number;
  masterBias?: Float32Array;
  masterDark?: Float32Array;
  masterFlat?: Float32Array;
}

export interface RgbMasterCalibrationInfo {
  biasKey?: string;
  darkKey?: string;
  flatKey?: string;
  width: number;
  height: number;
  channels: number;
}

/**
 * Extracts visible-area linear ADU (above blackLevel) from a RAW calibration frame
 * before demosaicing.
 */
async function extractRawCalibrationMosaic(file: File): Promise<{
  width: number;
  height: number;
  data: Float32Array;
}> {
  const raw = new LibRaw();
  const buffer = await file.arrayBuffer();
  try {
    await raw.open(new Uint8Array(buffer), { outputBps: 16, noAutoBright: true });
    const meta = await raw.metadata(true);
    const sensor = await raw.rawImageData();
    if (!sensor || !sensor.data) {
      throw new Error(`Could not read raw sensor data from ${file.name}`);
    }
    const black = meta?.color_data?.black ?? 0;
    const out = new Float32Array(sensor.width * sensor.height);
    for (let y = 0; y < sensor.height; y++) {
      const srcRow = (y + sensor.top_margin) * sensor.raw_width + sensor.left_margin;
      const dstRow = y * sensor.width;
      for (let x = 0; x < sensor.width; x++) {
        out[dstRow + x] = sensor.data[srcRow + x] - black;
      }
    }
    return { width: sensor.width, height: sensor.height, data: out };
  } finally {
    raw.dispose();
  }
}

/**
 * Combines a list of RAW calibration files into a single 2D Bayer master frame.
 * For `flat`, normalizes by the median pixel value (and subtracts `subtractFrame` if provided).
 */
export async function buildRawMasterFrame(
  files: File[],
  type: CalibrationType,
  subtractFrame?: Float32Array
): Promise<{ width: number; height: number; data: Float32Array } | null> {
  if (files.length === 0) return null;

  let width = 0;
  let height = 0;
  let sum: Float32Array | null = null;
  let count = 0;

  for (const f of files) {
    if (!isRawFile(f)) continue;
    const frame = await extractRawCalibrationMosaic(f);
    if (!sum) {
      width = frame.width;
      height = frame.height;
      sum = new Float32Array(width * height);
    } else if (frame.width !== width || frame.height !== height) {
      throw new Error(`Calibration frame ${f.name} dimensions do not match (${frame.width}x${frame.height}).`);
    }

    for (let i = 0; i < sum.length; i++) {
      sum[i] += frame.data[i];
    }
    count++;
  }

  if (!sum || count === 0) return null;
  const inv = 1 / count;
  for (let i = 0; i < sum.length; i++) {
    sum[i] *= inv;
    if (subtractFrame) {
      sum[i] -= subtractFrame[i];
    }
  }

  if (type === 'flat') {
    // Normalize flat by its median so dividing a light frame preserves exposure
    const sample: number[] = [];
    const step = Math.max(1, Math.floor(sum.length / 20000));
    for (let i = 0; i < sum.length; i += step) {
      if (sum[i] > 0) sample.push(sum[i]);
    }
    sample.sort((a, b) => a - b);
    const med = sample[sample.length >> 1] || 1;
    const invMed = 1 / med;
    for (let i = 0; i < sum.length; i++) {
      sum[i] = Math.max(0.05, sum[i] * invMed);
    }
  }

  return { width, height, data: sum };
}

/**
 * Combines non-RAW (TIFF/PNG/JPG) calibration frames strip-by-strip and caches the
 * master frame in OPFS as Uint16Array.
 */
export async function buildRgbMasterToOpfs(
  files: File[],
  type: CalibrationType,
  opfsKey: string
): Promise<{ width: number; height: number; channels: number; opfsKey: string } | null> {
  const nonRaw = files.filter((f) => !isRawFile(f));
  if (nonRaw.length === 0) return null;

  const first = await inspectFrameMetadata(nonRaw[0]);
  const { width, height, channels } = first.metadata;

  // Cache any non-streamable calibration frames temporarily
  const sources: Array<{ file: File; meta: typeof first.metadata; tiffInfo?: typeof first.tiffInfo; key?: string }> = [];
  for (let i = 0; i < nonRaw.length; i++) {
    const f = nonRaw[i];
    const insp = i === 0 ? first : await inspectFrameMetadata(f);
    if (insp.metadata.width !== width || insp.metadata.height !== height) {
      throw new Error(`Calibration frame ${f.name} dimensions do not match.`);
    }
    let key: string | undefined;
    if (!insp.metadata.canStreamRowsDirectly) {
      key = `cal_tmp_${type}_${i}.u16`;
      await cacheFrameToOpfs(f, key, insp.metadata, insp.tiffInfo);
    }
    sources.push({ file: f, meta: insp.metadata, tiffInfo: insp.tiffInfo, key });
  }

  const stripH = 256;
  const writable = await openOpfsWriter(opfsKey);

  // For flat normalization, compute median in first pass or approximate from center strip
  let flatScale = 1;
  if (type === 'flat') {
    const midY0 = Math.max(0, Math.floor(height / 2) - 64);
    const midY1 = Math.min(height, midY0 + 128);
    const midRows = await readFrameRowRange(
      sources[0].file,
      sources[0].meta,
      midY0,
      midY1,
      sources[0].tiffInfo,
      sources[0].key
    );
    const samples: number[] = [];
    const step = Math.max(1, Math.floor(midRows.length / 10000));
    for (let i = 0; i < midRows.length; i += step) {
      if (midRows[i] > 0) samples.push(midRows[i]);
    }
    samples.sort((a, b) => a - b);
    const med = samples[samples.length >> 1] || 1;
    // Scale so normalized flat is stored in [0..1] where 0.5 == 1.0x gain (allows up to 2x gain)
    flatScale = 0.5 / med;
  }

  try {
    for (let y0 = 0; y0 < height; y0 += stripH) {
      const y1 = Math.min(height, y0 + stripH);
      const rows = y1 - y0;
      const sum = new Float32Array(width * rows * channels);

      for (const src of sources) {
        const chunk = await readFrameRowRange(
          src.file,
          src.meta,
          y0,
          y1,
          src.tiffInfo,
          src.key
        );
        for (let i = 0; i < sum.length; i++) {
          sum[i] += chunk[i];
        }
      }

      const inv = 1 / sources.length;
      const u16 = new Uint16Array(sum.length);
      for (let i = 0; i < sum.length; i++) {
        const v = sum[i] * inv * flatScale;
        u16[i] = v <= 0 ? 0 : v >= 1 ? 65535 : Math.round(v * 65535);
      }
      await writable.write(new Uint8Array(u16.buffer, u16.byteOffset, u16.byteLength) as BufferSource);
    }
  } finally {
    await writable.close();
  }

  return { width, height, channels, opfsKey };
}

/**
 * Applies Bias/Dark subtraction and Flat division to a linear RGB/Gray strip in-place.
 */
export async function applyRgbCalibrationToStrip(
  stripData: Float32Array,
  width: number,
  channels: number,
  startRow: number,
  endRow: number,
  cal: { biasKey?: string; darkKey?: string; flatKey?: string }
): Promise<void> {
  if (!cal.biasKey && !cal.darkKey && !cal.flatKey) return;

  const bias = cal.biasKey
    ? await readOpfsRowRange(cal.biasKey, width, channels, startRow, endRow)
    : null;
  const dark = cal.darkKey
    ? await readOpfsRowRange(cal.darkKey, width, channels, startRow, endRow)
    : null;
  const flat = cal.flatKey
    ? await readOpfsRowRange(cal.flatKey, width, channels, startRow, endRow)
    : null;

  for (let i = 0; i < stripData.length; i++) {
    let v = stripData[i];
    if (bias) v -= bias[i];
    if (dark) v -= dark[i];
    if (flat) {
      // Master flat was stored with 0.5 == 1.0x gain
      const gain = flat[i] * 2.0;
      if (gain > 0.05) v /= gain;
    }
    stripData[i] = v < 0 ? 0 : v > 1 ? 1 : v;
  }
}
