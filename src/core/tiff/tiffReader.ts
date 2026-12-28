import type { ColorMetadata, FrameMetadata } from '../../types/stacking';
import { decompressTiffBlock, undoHorizontalPredictor } from './tiffDecompress';

const TYPE_SIZES: Record<number, number> = {
  1: 1, // BYTE
  2: 1, // ASCII
  3: 2, // SHORT
  4: 4, // LONG
  5: 8, // RATIONAL
  6: 1, // SBYTE
  7: 1, // UNDEFINED
  8: 2, // SSHORT
  9: 4, // SLONG
  10: 8, // SRATIONAL
  11: 4, // FLOAT
  12: 8, // DOUBLE
};

interface IFDEntry {
  tag: number;
  type: number;
  count: number;
  valueOffset: number;
  rawBytes: Uint8Array;
}

export interface ParsedTiffInfo {
  littleEndian: boolean;
  width: number;
  height: number;
  bitsPerSample: number;
  samplesPerPixel: number;
  compression: number;
  photometric: number;
  planarConfig: number;
  predictor: number;
  rowsPerStrip: number;
  stripOffsets: number[];
  stripByteCounts: number[];
  isTiled: boolean;
  tileWidth: number;
  tileLength: number;
  tileOffsets: number[];
  tileByteCounts: number[];
  color: ColorMetadata;
  metadata: FrameMetadata;
}

async function readSlice(file: Blob, start: number, length: number): Promise<ArrayBuffer> {
  return file.slice(start, start + length).arrayBuffer();
}

function readTagNumbers(
  entry: IFDEntry,
  littleEndian: boolean,
  fileSliceBuffer: (offset: number, length: number) => Promise<ArrayBuffer>
): Promise<number[]> {
  const typeSize = TYPE_SIZES[entry.type] ?? 1;
  const totalBytes = entry.count * typeSize;

  const extract = (dv: DataView, base: number): number[] => {
    const res: number[] = new Array(entry.count);
    for (let i = 0; i < entry.count; i++) {
      const pos = base + i * typeSize;
      switch (entry.type) {
        case 1:
        case 7:
          res[i] = dv.getUint8(pos);
          break;
        case 3:
          res[i] = dv.getUint16(pos, littleEndian);
          break;
        case 4:
          res[i] = dv.getUint32(pos, littleEndian);
          break;
        case 8:
          res[i] = dv.getInt16(pos, littleEndian);
          break;
        case 9:
          res[i] = dv.getInt32(pos, littleEndian);
          break;
        default:
          res[i] = dv.getUint32(pos, littleEndian);
      }
    }
    return res;
  };

  if (totalBytes <= 4) {
    const dv = new DataView(entry.rawBytes.buffer, entry.rawBytes.byteOffset, 4);
    return Promise.resolve(extract(dv, 0));
  }

  return fileSliceBuffer(entry.valueOffset, totalBytes).then((buf) => {
    return extract(new DataView(buf), 0);
  });
}

export async function parseTiffHeader(file: Blob): Promise<ParsedTiffInfo> {
  const headerBuf = await readSlice(file, 0, 8);
  const headerView = new DataView(headerBuf);
  const byteOrder = headerView.getUint16(0, false);
  let littleEndian: boolean;
  if (byteOrder === 0x4949) {
    littleEndian = true;
  } else if (byteOrder === 0x4d4d) {
    littleEndian = false;
  } else {
    throw new Error('Invalid TIFF byte order marker');
  }

  const magic = headerView.getUint16(2, littleEndian);
  if (magic !== 42) {
    throw new Error(`Unsupported TIFF magic version: ${magic}`);
  }

  const ifdOffset = headerView.getUint32(4, littleEndian);
  const countBuf = await readSlice(file, ifdOffset, 2);
  const entryCount = new DataView(countBuf).getUint16(0, littleEndian);

  const ifdBuf = await readSlice(file, ifdOffset + 2, entryCount * 12);
  const ifdView = new DataView(ifdBuf);
  const ifdBytes = new Uint8Array(ifdBuf);

  const entries = new Map<number, IFDEntry>();
  for (let i = 0; i < entryCount; i++) {
    const off = i * 12;
    const tag = ifdView.getUint16(off, littleEndian);
    const type = ifdView.getUint16(off + 2, littleEndian);
    const count = ifdView.getUint32(off + 4, littleEndian);
    const valueOffset = ifdView.getUint32(off + 8, littleEndian);
    entries.set(tag, {
      tag,
      type,
      count,
      valueOffset,
      rawBytes: ifdBytes.subarray(off + 8, off + 12),
    });
  }

  const sliceBuf = (off: number, len: number) => readSlice(file, off, len);
  const getNums = async (tag: number): Promise<number[] | undefined> => {
    const e = entries.get(tag);
    if (!e) return undefined;
    return readTagNumbers(e, littleEndian, sliceBuf);
  };

  const width = (await getNums(256))?.[0] ?? 0;
  const height = (await getNums(257))?.[0] ?? 0;
  if (!width || !height) {
    throw new Error('TIFF missing ImageWidth or ImageLength');
  }

  const bpsArr = (await getNums(258)) ?? [8];
  const bitsPerSample = bpsArr[0];
  if (bitsPerSample !== 8 && bitsPerSample !== 16) {
    throw new Error(`Unsupported BitsPerSample: ${bitsPerSample} (only 8 and 16 supported)`);
  }

  const compression = (await getNums(259))?.[0] ?? 1;
  const photometric = (await getNums(262))?.[0] ?? 1;
  const samplesPerPixel = (await getNums(277))?.[0] ?? 1;
  const planarConfig = (await getNums(284))?.[0] ?? 1;
  const predictor = (await getNums(317))?.[0] ?? 1;
  const rowsPerStrip = (await getNums(278))?.[0] ?? height;

  const stripOffsets = (await getNums(273)) ?? [];
  const stripByteCounts = (await getNums(279)) ?? [];

  const tileWidth = (await getNums(322))?.[0] ?? 0;
  const tileLength = (await getNums(323))?.[0] ?? 0;
  const tileOffsets = (await getNums(324)) ?? [];
  const tileByteCounts = (await getNums(325)) ?? [];
  const isTiled = tileOffsets.length > 0 && tileWidth > 0 && tileLength > 0;

  let iccProfile: Uint8Array | undefined;
  const iccEntry = entries.get(34675);
  if (iccEntry && iccEntry.count > 0) {
    if (iccEntry.count <= 4) {
      iccProfile = new Uint8Array(iccEntry.rawBytes.subarray(0, iccEntry.count));
    } else {
      const iccBuf = await readSlice(file, iccEntry.valueOffset, iccEntry.count);
      iccProfile = new Uint8Array(iccBuf);
    }
  }

  let transferFunction: Uint16Array | undefined;
  const tfNums = await getNums(301);
  if (tfNums && tfNums.length > 0) {
    transferFunction = Uint16Array.from(tfNums);
  }

  const outChannels = samplesPerPixel >= 3 ? 3 : 1;
  const canStreamRowsDirectly =
    compression === 1 && planarConfig === 1 && !isTiled && stripOffsets.length > 0;

  const color: ColorMetadata = {
    iccProfile,
    photometric,
    samplesPerPixel,
    bitsPerSample,
    transferFunction,
  };

  const metadata: FrameMetadata = {
    width,
    height,
    channels: outChannels,
    bitDepth: bitsPerSample as 8 | 16,
    format: 'tiff',
    compression,
    canStreamRowsDirectly,
    color,
  };

  return {
    littleEndian,
    width,
    height,
    bitsPerSample,
    samplesPerPixel,
    compression,
    photometric,
    planarConfig,
    predictor,
    rowsPerStrip,
    stripOffsets,
    stripByteCounts,
    isTiled,
    tileWidth,
    tileLength,
    tileOffsets,
    tileByteCounts,
    color,
    metadata,
  };
}

/**
 * Converts raw decoded pixel bytes (chunky, 8 or 16 bit) into normalized [0..1] Float32Array
 * with `outChannels` (1 or 3).
 */
function decodeRawRowsToFloat32(
  raw: Uint8Array,
  width: number,
  rows: number,
  samplesPerPixel: number,
  outChannels: number,
  bitsPerSample: number,
  littleEndian: boolean
): Float32Array {
  const pixelCount = width * rows;
  const out = new Float32Array(pixelCount * outChannels);
  const scale = bitsPerSample === 16 ? 1 / 65535 : 1 / 255;

  if (bitsPerSample === 8) {
    if (samplesPerPixel === outChannels) {
      for (let i = 0; i < out.length; i++) {
        out[i] = raw[i] * scale;
      }
    } else {
      for (let p = 0; p < pixelCount; p++) {
        const srcBase = p * samplesPerPixel;
        const dstBase = p * outChannels;
        for (let c = 0; c < outChannels; c++) {
          out[dstBase + c] = raw[srcBase + c] * scale;
        }
      }
    }
  } else {
    const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
    if (samplesPerPixel === outChannels) {
      for (let i = 0; i < out.length; i++) {
        out[i] = view.getUint16(i * 2, littleEndian) * scale;
      }
    } else {
      for (let p = 0; p < pixelCount; p++) {
        const srcBase = p * samplesPerPixel;
        const dstBase = p * outChannels;
        for (let c = 0; c < outChannels; c++) {
          out[dstBase + c] = view.getUint16((srcBase + c) * 2, littleEndian) * scale;
        }
      }
    }
  }

  return out;
}

/**
 * Reads a horizontal row range [startRow, endRow) from a TIFF file.
 * For stripped TIFFs (both uncompressed and compressed), only the strips overlapping
 * [startRow, endRow) are sliced from the Blob and decoded.
 */
export async function readTiffRowRange(
  file: Blob,
  info: ParsedTiffInfo,
  startRow: number,
  endRow: number
): Promise<Float32Array> {
  const clampedStart = Math.max(0, startRow);
  const clampedEnd = Math.min(info.height, endRow);
  const rowCount = clampedEnd - clampedStart;
  const outChannels = info.metadata.channels;

  if (rowCount <= 0) {
    return new Float32Array(0);
  }

  if (info.isTiled) {
    return readTiledTiffRowRange(file, info, clampedStart, clampedEnd);
  }

  const bytesPerSample = info.bitsPerSample / 8;
  const out = new Float32Array(info.width * rowCount * outChannels);

  if (info.planarConfig === 1) {
    const firstStrip = Math.floor(clampedStart / info.rowsPerStrip);
    const lastStrip = Math.floor((clampedEnd - 1) / info.rowsPerStrip);
    const samplesPerRow = info.width * info.samplesPerPixel;
    const bytesPerRow = samplesPerRow * bytesPerSample;

    for (let s = firstStrip; s <= lastStrip; s++) {
      const stripStartRow = s * info.rowsPerStrip;
      const stripRowCount = Math.min(info.rowsPerStrip, info.height - stripStartRow);
      const expectedBytes = stripRowCount * bytesPerRow;

      const offset = info.stripOffsets[s];
      const byteCount = info.stripByteCounts[s] ?? expectedBytes;
      const compressedBuf = await readSlice(file, offset, byteCount);
      const raw = decompressTiffBlock(
        new Uint8Array(compressedBuf),
        info.compression,
        expectedBytes
      );

      if (info.predictor === 2) {
        undoHorizontalPredictor(
          raw,
          info.width,
          stripRowCount,
          info.samplesPerPixel,
          info.bitsPerSample,
          info.littleEndian
        );
      }

      const overlapStart = Math.max(clampedStart, stripStartRow);
      const overlapEnd = Math.min(clampedEnd, stripStartRow + stripRowCount);
      const localStart = overlapStart - stripStartRow;
      const localRows = overlapEnd - overlapStart;

      const subRaw = raw.subarray(localStart * bytesPerRow, (localStart + localRows) * bytesPerRow);
      const floatChunk = decodeRawRowsToFloat32(
        subRaw,
        info.width,
        localRows,
        info.samplesPerPixel,
        outChannels,
        info.bitsPerSample,
        info.littleEndian
      );

      const dstOffset = (overlapStart - clampedStart) * info.width * outChannels;
      out.set(floatChunk, dstOffset);
    }

    return out;
  }

  // PlanarConfiguration === 2 (separate planes per channel)
  const stripsPerPlane = Math.ceil(info.height / info.rowsPerStrip);
  const firstStrip = Math.floor(clampedStart / info.rowsPerStrip);
  const lastStrip = Math.floor((clampedEnd - 1) / info.rowsPerStrip);
  const bytesPerRow = info.width * bytesPerSample;
  const scale = info.bitsPerSample === 16 ? 1 / 65535 : 1 / 255;

  for (let c = 0; c < outChannels; c++) {
    for (let s = firstStrip; s <= lastStrip; s++) {
      const stripIdx = c * stripsPerPlane + s;
      const stripStartRow = s * info.rowsPerStrip;
      const stripRowCount = Math.min(info.rowsPerStrip, info.height - stripStartRow);
      const expectedBytes = stripRowCount * bytesPerRow;

      const offset = info.stripOffsets[stripIdx];
      const byteCount = info.stripByteCounts[stripIdx] ?? expectedBytes;
      const compressedBuf = await readSlice(file, offset, byteCount);
      const raw = decompressTiffBlock(
        new Uint8Array(compressedBuf),
        info.compression,
        expectedBytes
      );

      if (info.predictor === 2) {
        undoHorizontalPredictor(raw, info.width, stripRowCount, 1, info.bitsPerSample, info.littleEndian);
      }

      const overlapStart = Math.max(clampedStart, stripStartRow);
      const overlapEnd = Math.min(clampedEnd, stripStartRow + stripRowCount);
      const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);

      for (let r = overlapStart; r < overlapEnd; r++) {
        const localRow = r - stripStartRow;
        const outRow = r - clampedStart;
        for (let x = 0; x < info.width; x++) {
          const srcIdx = localRow * info.width + x;
          const val =
            info.bitsPerSample === 16
              ? view.getUint16(srcIdx * 2, info.littleEndian) * scale
              : raw[srcIdx] * scale;
          out[(outRow * info.width + x) * outChannels + c] = val;
        }
      }
    }
  }

  return out;
}

async function readTiledTiffRowRange(
  file: Blob,
  info: ParsedTiffInfo,
  startRow: number,
  endRow: number
): Promise<Float32Array> {
  const rowCount = endRow - startRow;
  const outChannels = info.metadata.channels;
  const out = new Float32Array(info.width * rowCount * outChannels);
  const tilesAcross = Math.ceil(info.width / info.tileWidth);
  const firstTileRow = Math.floor(startRow / info.tileLength);
  const lastTileRow = Math.floor((endRow - 1) / info.tileLength);
  const bytesPerSample = info.bitsPerSample / 8;
  const tileRowBytes = info.tileWidth * info.samplesPerPixel * bytesPerSample;
  const expectedTileBytes = info.tileLength * tileRowBytes;

  for (let ty = firstTileRow; ty <= lastTileRow; ty++) {
    const tileY0 = ty * info.tileLength;
    const overlapY0 = Math.max(startRow, tileY0);
    const overlapY1 = Math.min(endRow, tileY0 + info.tileLength);

    for (let tx = 0; tx < tilesAcross; tx++) {
      const tileIdx = ty * tilesAcross + tx;
      const offset = info.tileOffsets[tileIdx];
      const byteCount = info.tileByteCounts[tileIdx] ?? expectedTileBytes;
      const compressedBuf = await readSlice(file, offset, byteCount);
      const raw = decompressTiffBlock(
        new Uint8Array(compressedBuf),
        info.compression,
        expectedTileBytes
      );

      if (info.predictor === 2) {
        undoHorizontalPredictor(
          raw,
          info.tileWidth,
          info.tileLength,
          info.samplesPerPixel,
          info.bitsPerSample,
          info.littleEndian
        );
      }

      const tileFloat = decodeRawRowsToFloat32(
        raw,
        info.tileWidth,
        info.tileLength,
        info.samplesPerPixel,
        outChannels,
        info.bitsPerSample,
        info.littleEndian
      );

      const tileX0 = tx * info.tileWidth;
      const copyWidth = Math.min(info.tileWidth, info.width - tileX0);

      for (let y = overlapY0; y < overlapY1; y++) {
        const localY = y - tileY0;
        const outY = y - startRow;
        const srcOff = localY * info.tileWidth * outChannels;
        const dstOff = (outY * info.width + tileX0) * outChannels;
        out.set(tileFloat.subarray(srcOff, srcOff + copyWidth * outChannels), dstOff);
      }
    }
  }

  return out;
}
