import { inflate } from 'pako';

/**
 * Decompresses TIFF PackBits (Compression = 32773).
 */
export function decompressPackBits(input: Uint8Array, expectedBytes: number): Uint8Array {
  const out = new Uint8Array(expectedBytes);
  let inPos = 0;
  let outPos = 0;

  while (inPos < input.length && outPos < expectedBytes) {
    const header = (input[inPos++] << 24) >> 24; // signed int8
    if (header >= 0) {
      const count = header + 1;
      const copyLen = Math.min(count, input.length - inPos, expectedBytes - outPos);
      out.set(input.subarray(inPos, inPos + copyLen), outPos);
      inPos += count;
      outPos += copyLen;
    } else if (header !== -128) {
      const count = -header + 1;
      if (inPos >= input.length) break;
      const val = input[inPos++];
      const fillLen = Math.min(count, expectedBytes - outPos);
      out.fill(val, outPos, outPos + fillLen);
      outPos += fillLen;
    }
  }

  return out;
}

/**
 * Decompresses TIFF LZW (Compression = 5, MSB-first, early-change).
 */
export function decompressLZW(input: Uint8Array, expectedBytes: number): Uint8Array {
  const out = new Uint8Array(expectedBytes);
  let outPos = 0;

  const CLEAR_CODE = 256;
  const EOI_CODE = 257;

  // Dictionary: each entry stores prefix index (-1 for root) and byte value
  const prefix = new Int32Array(4096);
  const suffix = new Uint8Array(4096);
  const stack = new Uint8Array(4096);

  let nextCode = 258;
  let codeSize = 9;
  let bitBuffer = 0;
  let bitsInBuffer = 0;
  let bytePos = 0;

  const resetTable = () => {
    for (let i = 0; i < 256; i++) {
      prefix[i] = -1;
      suffix[i] = i;
    }
    nextCode = 258;
    codeSize = 9;
  };

  const readCode = (): number => {
    while (bitsInBuffer < codeSize) {
      if (bytePos >= input.length) return EOI_CODE;
      bitBuffer = (bitBuffer << 8) | input[bytePos++];
      bitsInBuffer += 8;
    }
    bitsInBuffer -= codeSize;
    return (bitBuffer >>> bitsInBuffer) & ((1 << codeSize) - 1);
  };

  resetTable();

  let oldCode = -1;
  let firstChar = 0;

  while (outPos < expectedBytes) {
    const code = readCode();
    if (code === EOI_CODE) break;

    if (code === CLEAR_CODE) {
      resetTable();
      oldCode = -1;
      continue;
    }

    let stackPtr = 0;
    let curCode = code;

    if (curCode >= nextCode) {
      if (oldCode === -1) break;
      stack[stackPtr++] = firstChar;
      curCode = oldCode;
    }

    while (curCode >= 256 && stackPtr < 4096) {
      stack[stackPtr++] = suffix[curCode];
      curCode = prefix[curCode];
    }
    firstChar = suffix[curCode];
    stack[stackPtr++] = firstChar;

    for (let i = stackPtr - 1; i >= 0 && outPos < expectedBytes; i--) {
      out[outPos++] = stack[i];
    }

    if (oldCode !== -1 && nextCode < 4096) {
      prefix[nextCode] = oldCode;
      suffix[nextCode] = firstChar;
      nextCode++;
      // TIFF LZW uses early-change: bump codeSize when nextCode hits 511, 1023, 2047
      if (nextCode === 511 || nextCode === 1023 || nextCode === 2047) {
        codeSize++;
      }
    }

    oldCode = code;
  }

  return out;
}

/**
 * Decompresses a TIFF strip/tile payload according to its compression tag.
 */
export function decompressTiffBlock(
  compressed: Uint8Array,
  compression: number,
  expectedBytes: number
): Uint8Array {
  switch (compression) {
    case 1: // Uncompressed
      return compressed;
    case 5: // LZW
      return decompressLZW(compressed, expectedBytes);
    case 8: // Deflate (Adobe)
    case 32946: // Deflate (PKZIP)
      return inflate(compressed);
    case 32773: // PackBits
      return decompressPackBits(compressed, expectedBytes);
    default:
      throw new Error(`Unsupported TIFF compression: ${compression}`);
  }
}

/**
 * Reverses TIFF horizontal differencing predictor (Predictor = 2) in-place.
 */
export function undoHorizontalPredictor(
  data: Uint8Array,
  width: number,
  rows: number,
  samplesPerPixel: number,
  bitsPerSample: number,
  littleEndian: boolean
): void {
  if (bitsPerSample === 8) {
    const rowStride = width * samplesPerPixel;
    for (let r = 0; r < rows; r++) {
      const rowOffset = r * rowStride;
      for (let i = samplesPerPixel; i < rowStride; i++) {
        data[rowOffset + i] = (data[rowOffset + i] + data[rowOffset + i - samplesPerPixel]) & 0xff;
      }
    }
  } else if (bitsPerSample === 16) {
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    const rowSamples = width * samplesPerPixel;
    for (let r = 0; r < rows; r++) {
      const rowByteOffset = r * rowSamples * 2;
      for (let i = samplesPerPixel; i < rowSamples; i++) {
        const curPos = rowByteOffset + i * 2;
        const prevPos = rowByteOffset + (i - samplesPerPixel) * 2;
        const sum = (view.getUint16(curPos, littleEndian) + view.getUint16(prevPos, littleEndian)) & 0xffff;
        view.setUint16(curPos, sum, littleEndian);
      }
    }
  }
}
