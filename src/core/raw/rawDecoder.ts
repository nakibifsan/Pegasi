import LibRaw from 'libraw-wasm';
import type { FrameMetadata } from '../../types/stacking';
import { openOpfsWriter } from '../storage/opfsCache';
import { calibrateRawBayer, demosaicBayerToStrips } from './bayer';

export const RAW_EXTENSIONS = /\.(nef|cr2|cr3|arw|dng|raf|orf|rw2|pef|srw)$/i;

export function isRawFile(file: File): boolean {
  return RAW_EXTENSIONS.test(file.name);
}

/**
 * Decodes a camera RAW file (NEF, CR2, ARW, DNG, etc.) via libraw-wasm,
 * extracts raw undebayered sensor data (`rawImageData()`), calibrates in
 * linear Bayer space BEFORE demosaicing, demosaics strip-by-strip, and
 * caches the resulting 16-bit RGB image in OPFS.
 */
export async function decodeRawToOpfs(
  id: string,
  file: File,
  calibration?: {
    masterBias?: Float32Array;
    masterDark?: Float32Array;
    masterFlat?: Float32Array;
  }
): Promise<{ metadata: FrameMetadata; opfsKey: string }> {
  const raw = new LibRaw();
  const buffer = await file.arrayBuffer();

  try {
    await raw.open(new Uint8Array(buffer), {
      outputBps: 16,
      noAutoBright: true,
      useCameraWb: true,
    });

    const meta = await raw.metadata(true);
    const sensor = await raw.rawImageData();
    if (!sensor || !sensor.data || sensor.data.length === 0) {
      throw new Error(`libraw-wasm could not extract raw sensor data from ${file.name}`);
    }

    const filters = meta?.filters ?? 0x94949494; // fallback RGGB
    const cdesc = meta?.cdesc ?? 'RGBG';
    const blackLevel = meta?.color_data?.black ?? 0;
    const whiteLevel = meta?.color_data?.maximum || 65535;

    // Normalize camera WB multipliers so green = 1.0
    let wbMultipliers: [number, number, number] = [1, 1, 1];
    const camMul = meta?.color_data?.cam_mul;
    if (camMul && camMul.length >= 3 && camMul[1] > 0) {
      const g = camMul[1];
      wbMultipliers = [
        camMul[0] > 0 ? camMul[0] / g : 1,
        1,
        camMul[2] > 0 ? camMul[2] / g : 1,
      ];
    }

    const calibratedBayer = calibrateRawBayer(sensor.data, {
      rawWidth: sensor.raw_width,
      rawHeight: sensor.raw_height,
      topMargin: sensor.top_margin,
      leftMargin: sensor.left_margin,
      width: sensor.width,
      height: sensor.height,
      filters,
      cdesc,
      blackLevel,
      whiteLevel,
      wbMultipliers,
      masterBias: calibration?.masterBias,
      masterDark: calibration?.masterDark,
      masterFlat: calibration?.masterFlat,
    });

    const opfsKey = `frame_${id}.u16`;
    const writable = await openOpfsWriter(opfsKey);
    try {
      await demosaicBayerToStrips(
        calibratedBayer,
        sensor.width,
        sensor.height,
        filters,
        cdesc,
        256,
        async (u16Strip) => {
          await writable.write(
            new Uint8Array(u16Strip.buffer, u16Strip.byteOffset, u16Strip.byteLength) as BufferSource
          );
        }
      );
    } finally {
      await writable.close();
    }

    const iccProfile = meta?.color_data?.profile ?? undefined;

    const frameMetadata: FrameMetadata = {
      width: sensor.width,
      height: sensor.height,
      channels: 3,
      bitDepth: 16,
      format: 'raw',
      compression: 0,
      canStreamRowsDirectly: false,
      color: {
        photometric: 2,
        samplesPerPixel: 3,
        bitsPerSample: 16,
        iccProfile: iccProfile ? new Uint8Array(iccProfile) : undefined,
      },
    };

    return { metadata: frameMetadata, opfsKey };
  } finally {
    raw.dispose();
  }
}
