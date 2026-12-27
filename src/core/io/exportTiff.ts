import {
  applyBackgroundExtractionStrip,
  fitBackgroundModel,
} from '../astro/background';
import {
  applyAutoStretchToStrip,
  computeAutoStretchParams,
} from '../astro/stretch';
import { getOpfsFile } from '../storage/opfsCache';
import { parseTiffHeader, readTiffRowRange } from '../tiff/tiffReader';
import { buildTiff16Header, float32ToUint16LEBytes } from '../tiff/tiffWriter';

export interface ExportTiffOptions {
  suggestedName?: string;
  applyBackgroundExtraction?: boolean;
  applyStretch?: boolean;
  preview?: {
    width: number;
    height: number;
    rgbFloat: Float32Array;
  };
}

export async function exportStackedTiff(
  outputOpfsKey: string,
  options: ExportTiffOptions = {}
): Promise<'picker' | 'blob' | 'cancelled'> {
  const {
    suggestedName = 'stacked_output.tiff',
    applyBackgroundExtraction = false,
    applyStretch = false,
    preview,
  } = options;

  const opfsFile = await getOpfsFile(outputOpfsKey);

  // Fast path: raw linear export, stream directly from OPFS/cache file
  const needsProcessing = (applyBackgroundExtraction || applyStretch) && preview;

  const picker = (
    window as unknown as {
      showSaveFilePicker?: (options: {
        suggestedName: string;
        types: Array<{ description: string; accept: Record<string, string[]> }>;
      }) => Promise<FileSystemFileHandle>;
    }
  ).showSaveFilePicker;

  let writable: FileSystemWritableFileStream | null = null;
  let blobChunks: Uint8Array[] | null = null;

  if (typeof picker === 'function') {
    try {
      const handle = await picker({
        suggestedName,
        types: [
          {
            description: '16-bit TIFF Image',
            accept: { 'image/tiff': ['.tif', '.tiff'] },
          },
        ],
      });
      writable = await handle.createWritable();
    } catch (err) {
      if ((err as DOMException)?.name === 'AbortError') {
        return 'cancelled';
      }
      // Fall through to Blob download
    }
  }

  if (!needsProcessing) {
    if (writable) {
      await opfsFile.stream().pipeTo(writable);
      return 'picker';
    }
    const url = URL.createObjectURL(opfsFile);
    const a = document.createElement('a');
    a.href = url;
    a.download = suggestedName;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 10000);
    return 'blob';
  }

  // Fit background model and/or stretch parameters from the preview
  let bgModel = null;
  let stretchSource = preview.rgbFloat;

  if (applyBackgroundExtraction) {
    bgModel = fitBackgroundModel(preview.rgbFloat, preview.width, preview.height, 3);
    if (applyStretch) {
      stretchSource = new Float32Array(preview.rgbFloat.length);
      applyBackgroundExtractionStrip(
        preview.rgbFloat,
        stretchSource,
        preview.width,
        preview.height,
        3,
        0,
        preview.height,
        bgModel
      );
    }
  }

  const stretchParams = applyStretch
    ? computeAutoStretchParams(stretchSource, preview.width, preview.height)
    : null;

  // Stream-process the full-res TIFF strip-by-strip
  const tiffInfo = await parseTiffHeader(opfsFile);
  const stripHeight = 256;
  const { headerBytes } = buildTiff16Header({
    width: tiffInfo.width,
    height: tiffInfo.height,
    channels: tiffInfo.metadata.channels,
    rowsPerStrip: stripHeight,
    color: tiffInfo.color,
  });

  if (!writable) {
    blobChunks = [headerBytes];
  } else {
    await writable.write(headerBytes as BufferSource);
  }

  try {
    for (let y0 = 0; y0 < tiffInfo.height; y0 += stripHeight) {
      const y1 = Math.min(tiffInfo.height, y0 + stripHeight);
      const rows = y1 - y0;
      let strip = await readTiffRowRange(opfsFile, tiffInfo, y0, y1);

      if (bgModel) {
        applyBackgroundExtractionStrip(
          strip,
          strip,
          tiffInfo.width,
          rows,
          tiffInfo.metadata.channels,
          y0,
          tiffInfo.height,
          bgModel
        );
      }

      if (stretchParams) {
        applyAutoStretchToStrip(strip, tiffInfo.metadata.channels, stretchParams);
      }

      const u16Bytes = float32ToUint16LEBytes(strip);
      if (writable) {
        await writable.write(u16Bytes as BufferSource);
      } else if (blobChunks) {
        blobChunks.push(u16Bytes);
      }
    }
  } finally {
    if (writable) {
      await writable.close();
    }
  }

  if (writable) return 'picker';

  const blob = new Blob(blobChunks as BlobPart[], { type: 'image/tiff' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = suggestedName;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 10000);
  return 'blob';
}
