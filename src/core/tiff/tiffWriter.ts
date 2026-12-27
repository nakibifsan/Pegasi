import type { ColorMetadata } from '../../types/stacking';

export interface TiffWriteOptions {
  width: number;
  height: number;
  channels: number; // 1 or 3
  rowsPerStrip?: number;
  color?: ColorMetadata;
}

interface TagDef {
  tag: number;
  type: number; // 3=SHORT, 4=LONG, 1=BYTE, 7=UNDEFINED
  count: number;
  inlineValue?: number;
  extraBytes?: Uint8Array;
}

/**
 * Converts a normalized [0..1] Float32Array strip into a 16-bit little-endian Uint8Array.
 */
export function float32ToUint16LEBytes(data: Float32Array): Uint8Array {
  const out = new Uint8Array(data.length * 2);
  const view = new DataView(out.buffer);
  for (let i = 0; i < data.length; i++) {
    const clamped = data[i] < 0 ? 0 : data[i] > 1 ? 1 : data[i];
    const u16 = Math.round(clamped * 65535);
    view.setUint16(i * 2, u16, true);
  }
  return out;
}

/**
 * Builds the TIFF header + IFD + extra tag data for a 16-bit uncompressed TIFF,
 * given the exact dimensions and strip layout. Image strip data immediately follows
 * the returned header bytes.
 */
export function buildTiff16Header(options: TiffWriteOptions): {
  headerBytes: Uint8Array;
  rowsPerStrip: number;
  stripCount: number;
} {
  const { width, height, channels, color } = options;
  const rowsPerStrip = options.rowsPerStrip ?? 256;
  const stripCount = Math.ceil(height / rowsPerStrip);
  const bytesPerRow = width * channels * 2;

  const stripByteCounts = new Uint32Array(stripCount);
  for (let s = 0; s < stripCount; s++) {
    const startRow = s * rowsPerStrip;
    const rows = Math.min(rowsPerStrip, height - startRow);
    stripByteCounts[s] = rows * bytesPerRow;
  }

  const tags: TagDef[] = [];

  // 256: ImageWidth
  tags.push({ tag: 256, type: 4, count: 1, inlineValue: width });
  // 257: ImageLength
  tags.push({ tag: 257, type: 4, count: 1, inlineValue: height });
  // 258: BitsPerSample
  if (channels === 1) {
    tags.push({ tag: 258, type: 3, count: 1, inlineValue: 16 });
  } else {
    const bps = new Uint8Array(channels * 2);
    const dv = new DataView(bps.buffer);
    for (let c = 0; c < channels; c++) dv.setUint16(c * 2, 16, true);
    tags.push({ tag: 258, type: 3, count: channels, extraBytes: bps });
  }
  // 259: Compression = 1 (None)
  tags.push({ tag: 259, type: 3, count: 1, inlineValue: 1 });
  // 262: PhotometricInterpretation (1 = BlackIsZero, 2 = RGB)
  const photometric = color?.photometric ?? (channels === 1 ? 1 : 2);
  tags.push({ tag: 262, type: 3, count: 1, inlineValue: photometric });

  // 273: StripOffsets (placeholder, filled after layout calculation)
  const stripOffsetsBytes = new Uint8Array(stripCount * 4);
  if (stripCount === 1) {
    tags.push({ tag: 273, type: 4, count: 1, inlineValue: 0 });
  } else {
    tags.push({ tag: 273, type: 4, count: stripCount, extraBytes: stripOffsetsBytes });
  }

  // 277: SamplesPerPixel
  tags.push({ tag: 277, type: 3, count: 1, inlineValue: channels });
  // 278: RowsPerStrip
  tags.push({ tag: 278, type: 4, count: 1, inlineValue: rowsPerStrip });

  // 279: StripByteCounts
  if (stripCount === 1) {
    tags.push({ tag: 279, type: 4, count: 1, inlineValue: stripByteCounts[0] });
  } else {
    const sbcBytes = new Uint8Array(stripCount * 4);
    const dv = new DataView(sbcBytes.buffer);
    for (let s = 0; s < stripCount; s++) dv.setUint32(s * 4, stripByteCounts[s], true);
    tags.push({ tag: 279, type: 4, count: stripCount, extraBytes: sbcBytes });
  }

  // 284: PlanarConfiguration = 1 (Chunky)
  tags.push({ tag: 284, type: 3, count: 1, inlineValue: 1 });

  // 301: TransferFunction (preserve tone curve if present)
  if (color?.transferFunction && color.transferFunction.length > 0) {
    const tfBytes = new Uint8Array(color.transferFunction.length * 2);
    const dv = new DataView(tfBytes.buffer);
    for (let i = 0; i < color.transferFunction.length; i++) {
      dv.setUint16(i * 2, color.transferFunction[i], true);
    }
    tags.push({ tag: 301, type: 3, count: color.transferFunction.length, extraBytes: tfBytes });
  }

  // 34675: ICCProfile (preserve color profile if present)
  if (color?.iccProfile && color.iccProfile.length > 0) {
    tags.push({
      tag: 34675,
      type: 7,
      count: color.iccProfile.length,
      extraBytes: color.iccProfile,
    });
  }

  // Tags must be sorted by tag ID
  tags.sort((a, b) => a.tag - b.tag);

  const ifdOffset = 8;
  const ifdSize = 2 + tags.length * 12 + 4;
  let extraOffset = ifdOffset + ifdSize;

  let extraTotal = 0;
  for (const t of tags) {
    if (t.extraBytes) {
      extraTotal += t.extraBytes.length + (t.extraBytes.length % 2); // word-align
    }
  }

  const dataStartOffset = extraOffset + extraTotal;
  const headerBytes = new Uint8Array(dataStartOffset);
  const view = new DataView(headerBytes.buffer);

  // TIFF Header: 'II' + 42 + IFD offset
  view.setUint16(0, 0x4949, false);
  view.setUint16(2, 42, true);
  view.setUint32(4, ifdOffset, true);

  // IFD Entry Count
  view.setUint16(ifdOffset, tags.length, true);

  // Compute strip offsets
  let runningDataOffset = dataStartOffset;
  if (stripCount === 1) {
    const t273 = tags.find((t) => t.tag === 273)!;
    t273.inlineValue = runningDataOffset;
  } else {
    const dv = new DataView(stripOffsetsBytes.buffer);
    for (let s = 0; s < stripCount; s++) {
      dv.setUint32(s * 4, runningDataOffset, true);
      runningDataOffset += stripByteCounts[s];
    }
  }

  let curExtra = extraOffset;
  for (let i = 0; i < tags.length; i++) {
    const t = tags[i];
    const entryPos = ifdOffset + 2 + i * 12;
    view.setUint16(entryPos, t.tag, true);
    view.setUint16(entryPos + 2, t.type, true);
    view.setUint32(entryPos + 4, t.count, true);

    if (t.extraBytes) {
      if (t.extraBytes.length <= 4) {
        headerBytes.set(t.extraBytes, entryPos + 8);
      } else {
        view.setUint32(entryPos + 8, curExtra, true);
        headerBytes.set(t.extraBytes, curExtra);
        curExtra += t.extraBytes.length + (t.extraBytes.length % 2);
      }
    } else {
      if (t.type === 3 && t.count === 1) {
        view.setUint16(entryPos + 8, t.inlineValue ?? 0, true);
      } else {
        view.setUint32(entryPos + 8, t.inlineValue ?? 0, true);
      }
    }
  }

  // Next IFD offset = 0
  view.setUint32(ifdOffset + 2 + tags.length * 12, 0, true);

  return { headerBytes, rowsPerStrip, stripCount };
}

/**
 * Convenience helper to encode a full Float32Array image into a 16-bit TIFF Uint8Array.
 */
export function encodeTiff16(
  data: Float32Array,
  options: TiffWriteOptions
): Uint8Array {
  const { headerBytes } = buildTiff16Header(options);
  const pixelBytes = float32ToUint16LEBytes(data);
  const out = new Uint8Array(headerBytes.length + pixelBytes.length);
  out.set(headerBytes, 0);
  out.set(pixelBytes, headerBytes.length);
  return out;
}
