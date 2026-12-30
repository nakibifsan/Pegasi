import * as Comlink from 'comlink';
import { alignStars, type AlignmentResult } from '../core/astro/alignment';
import {
  applySirilBackgroundStrip,
  fitSirilBackgroundModel,
  renderSirilBackgroundModelBuffer,
  type BackgroundExtractionConfig,
  type SampleBox,
  type SirilBackgroundModel,
} from '../core/astro/background';
import { applyRgbCalibrationToStrip } from '../core/astro/calibration';
import { delinearizeInPlace, linearizeInPlace } from '../core/astro/colorProfile';
import { computeFeatheredMaskStrip } from '../core/astro/freezeGround';
import {
  combineKappaSigmaStrip,
  combineMedianStrip,
  computeEffectiveStripHeight,
  computeFrameBackgroundOffsets,
} from '../core/astro/combine';
import {
  detectStarsInStrip,
  estimateBackgroundStats,
  finalizeStarList,
  toLuminance,
  type StarDetectionResult,
} from '../core/astro/starDetection';
import { computeSourceRowRange, warpStrip } from '../core/astro/warp';
import {
  buildDownsampledPreview,
  inspectFrameMetadata,
  readFrameRowRange,
  cacheFrameToOpfs,
} from '../core/io/frameLoader';
import { clearOpfsCache, getOpfsFile, openOpfsWriter, setCustomCacheDir } from '../core/storage/opfsCache';
import { parseTiffHeader, readTiffRowRange, type ParsedTiffInfo } from '../core/tiff/tiffReader';
import { buildTiff16Header, float32ToUint16LEBytes } from '../core/tiff/tiffWriter';
import type {
  DetectedStar,
  DistortionMode,
  FrameMetadata,
  StackSettings,
  Transform2D,
} from '../types/stacking';

export interface AnalyzedFramePayload {
  metadata: FrameMetadata;
  opfsKey?: string;
  starResult: StarDetectionResult;
  bgLevel: number;
  bgNoise: number;
  bgPerChannel: number[];
  preview: {
    width: number;
    height: number;
    rgbFloat: Float32Array;
  };
}

export interface StackFrameInput {
  id: string;
  file: File;
  metadata: FrameMetadata;
  opfsKey?: string;
  transform: Transform2D;
  bgPerChannel?: number[];
}

export interface StackResultPayload {
  outputOpfsKey: string;
  width: number;
  height: number;
  channels: number;
  preview: {
    width: number;
    height: number;
    rgbFloat: Float32Array;
  };
  skyPreview?: {
    width: number;
    height: number;
    rgbFloat: Float32Array;
  };
  groundPreview?: {
    width: number;
    height: number;
    rgbFloat: Float32Array;
  };
}

let cancelRequested = false;

const workerApi = {
  requestCancel() {
    cancelRequested = true;
  },

  resetCancel() {
    cancelRequested = false;
  },

  async clearCache() {
    await clearOpfsCache();
  },

  setCacheDirHandle(dirHandle: FileSystemDirectoryHandle | null) {
    setCustomCacheDir(dirHandle);
  },

  async analyzeFrame(
    id: string,
    file: File,
    thresholdSigma: number,
    maxStars: number,
    predecoded?: { metadata: FrameMetadata; opfsKey: string },
    skyMask?: Uint8Array
  ): Promise<AnalyzedFramePayload> {
    let metadata: FrameMetadata;
    let tiffInfo: ParsedTiffInfo | undefined;
    let opfsKey: string | undefined;

    if (predecoded) {
      metadata = predecoded.metadata;
      opfsKey = predecoded.opfsKey;
    } else {
      const inspected = await inspectFrameMetadata(file);
      metadata = inspected.metadata;
      tiffInfo = inspected.tiffInfo;

      if (!metadata.canStreamRowsDirectly) {
        opfsKey = `frame_${id}.u16`;
        await cacheFrameToOpfs(file, opfsKey, metadata, tiffInfo);
      }
    }

    // Only apply sky mask when its dimensions match this frame
    const activeMask =
      skyMask && skyMask.length === metadata.width * metadata.height ? skyMask : undefined;

    // Pass 1 star detection & sky background sampling in 512-row strips with 16-row overlap
    const stripH = 512;
    const overlap = 16;
    const allStars: DetectedStar[] = [];
    const bgLumSamples: number[] = [];
    const bgChSamples: number[][] = Array.from({ length: metadata.channels }, () => []);
    const bgStep = Math.max(4, Math.floor(Math.max(metadata.width, metadata.height) / 160));

    for (let y = 0; y < metadata.height; y += stripH) {
      if (cancelRequested) {
        throw new Error('Cancelled');
      }
      const readStart = Math.max(0, y - overlap);
      const readEnd = Math.min(metadata.height, y + stripH + overlap);
      const rowData = await readFrameRowRange(
        file,
        metadata,
        readStart,
        readEnd,
        tiffInfo,
        opfsKey
      );
      const chunkH = readEnd - readStart;
      const lum = toLuminance(rowData, metadata.width, chunkH, metadata.channels);

      const validLocalStart = y - readStart;
      const validLocalEnd = Math.min(metadata.height, y + stripH) - readStart;
      const stripStars = detectStarsInStrip(
        lum,
        metadata.width,
        chunkH,
        readStart,
        validLocalStart,
        validLocalEnd,
        thresholdSigma,
        activeMask
      );
      allStars.push(...stripStars);

      for (let ly = validLocalStart; ly < validLocalEnd; ly += bgStep) {
        const globalY = readStart + ly;
        const lumRowOff = ly * metadata.width;
        const dataRowOff = lumRowOff * metadata.channels;
        for (let x = 0; x < metadata.width; x += bgStep) {
          if (activeMask && activeMask[globalY * metadata.width + x] <= 127) continue;
          bgLumSamples.push(lum[lumRowOff + x]);
          const pxOff = dataRowOff + x * metadata.channels;
          for (let c = 0; c < metadata.channels; c++) {
            bgChSamples[c].push(rowData[pxOff + c]);
          }
        }
      }
    }

    const bgStats = estimateBackgroundStats(new Float32Array(bgLumSamples));
    const bgPerChannel = bgChSamples.map(
      (arr) => estimateBackgroundStats(new Float32Array(arr)).median
    );

    const starResult = finalizeStarList(allStars, maxStars);
    const preview = await buildDownsampledPreview(file, metadata, tiffInfo, opfsKey, 1200);

    return Comlink.transfer(
      {
        metadata,
        opfsKey,
        starResult,
        bgLevel: bgStats.median,
        bgNoise: bgStats.sigma,
        bgPerChannel,
        preview,
      },
      [preview.rgbFloat.buffer]
    );
  },

  alignFrameStars(
    refStars: DetectedStar[],
    srcStars: DetectedStar[],
    tolerancePx: number,
    distortionMode: DistortionMode = 'none'
  ): AlignmentResult | null {
    return alignStars(refStars, srcStars, tolerancePx, distortionMode);
  },

  async stackFrames(
    frames: StackFrameInput[],
    refMeta: FrameMetadata,
    settings: StackSettings,
    outputOpfsKey: string,
    onProgress: (completedUnits: number, totalUnits: number, message: string) => void,
    rgbCalibration?: { biasKey?: string; darkKey?: string; flatKey?: string },
    freezeGroundData?: { skyMask: Uint8Array; refFrameId: string }
  ): Promise<StackResultPayload> {
    cancelRequested = false;

    const width = refMeta.width;
    const height = refMeta.height;
    const channels = refMeta.channels;
    const stripHeight = computeEffectiveStripHeight(
      settings.stackMethod,
      settings.stripHeight || 256,
      frames.length,
      width,
      channels
    );

    // Pre-compute per-frame background normalization offsets for kappa-sigma clipping
    const hasBgData = frames.every((f) => f.bgPerChannel && f.bgPerChannel.length > 0);
    const frameBgOffsets =
      settings.stackMethod === 'kappa-sigma' && hasBgData
        ? computeFrameBackgroundOffsets(
            frames.map((f) => f.bgPerChannel!),
            channels
          )
        : undefined;
    const kappaLow = settings.kappaLow ?? settings.kappa ?? 2.5;
    const kappaHigh = settings.kappaHigh ?? settings.kappa ?? 2.5;

    // Pre-parse TIFF headers for direct-streaming frames
    const tiffInfos = new Map<string, ParsedTiffInfo>();
    for (const f of frames) {
      if (f.metadata.canStreamRowsDirectly) {
        tiffInfos.set(f.id, await parseTiffHeader(f.file));
      }
    }

    // Prepare 16-bit TIFF header in OPFS
    const { headerBytes, stripCount } = buildTiff16Header({
      width,
      height,
      channels,
      rowsPerStrip: stripHeight,
      color: refMeta.color,
    });

    const writable = await openOpfsWriter(outputOpfsKey);
    await writable.write(headerBytes as BufferSource);

    // Downsampled preview buffer for the final stacked image
    const previewMaxDim = 1200;
    const pScale = Math.min(1, previewMaxDim / Math.max(width, height));
    const dstW = Math.max(1, Math.round(width * pScale));
    const dstH = Math.max(1, Math.round(height * pScale));
    const previewRgb = new Float32Array(dstW * dstH * 3);
    const useFreezeGround = Boolean(settings.freezeGround && freezeGroundData?.skyMask);
    const skyPreviewRgb = useFreezeGround ? new Float32Array(dstW * dstH * 3) : undefined;
    const groundPreviewRgb = useFreezeGround ? new Float32Array(dstW * dstH * 3) : undefined;
    let nextPreviewY = 0;

    const totalUnits = stripCount * frames.length;
    let completedUnits = 0;

    // Reusable buffers for a single strip
    const maxStripPixels = width * stripHeight;
    const useCube = settings.stackMethod !== 'average';
    const sumBuf = new Float32Array(maxStripPixels * channels);
    const countBuf = useCube ? null : new Uint16Array(maxStripPixels);
    const cubeBuf = useCube ? new Uint16Array(frames.length * maxStripPixels * channels) : null;
    const validCube = useCube ? new Uint8Array(frames.length * maxStripPixels) : null;
    const warpBuf = new Float32Array(maxStripPixels * channels);
    const maskBuf = new Uint8Array(maxStripPixels);

    // Extra reusable buffers for Ground layer when Freeze Ground is enabled
    const groundSumBuf = useFreezeGround ? new Float32Array(maxStripPixels * channels) : null;
    const groundCountBuf = useFreezeGround && !useCube ? new Uint16Array(maxStripPixels) : null;
    const groundCubeBuf =
      useFreezeGround && useCube && settings.groundMode === 'stack'
        ? new Uint16Array(frames.length * maxStripPixels * channels)
        : null;
    const groundValidCube =
      useFreezeGround && useCube && settings.groundMode === 'stack'
        ? new Uint8Array(frames.length * maxStripPixels)
        : null;
    const refStripBuf = useFreezeGround ? new Float32Array(maxStripPixels * channels) : null;
    const skyCountPerPixel = useFreezeGround ? new Uint16Array(maxStripPixels) : null;

    try {
      for (let s = 0; s < stripCount; s++) {
        const dstStart = s * stripHeight;
        const dstEnd = Math.min(height, dstStart + stripHeight);
        const stripRows = dstEnd - dstStart;
        const stripPixels = width * stripRows;
        const stripFloats = stripPixels * channels;

        if (useCube) {
          validCube!.fill(0, 0, frames.length * stripPixels);
        } else {
          sumBuf.fill(0, 0, stripFloats);
          countBuf!.fill(0, 0, stripPixels);
        }
        if (useFreezeGround) {
          skyCountPerPixel!.fill(0, 0, stripPixels);
          groundSumBuf!.fill(0, 0, stripFloats);
          groundCountBuf?.fill(0, 0, stripPixels);
          groundValidCube?.fill(0, 0, frames.length * stripPixels);
        }

        for (let fi = 0; fi < frames.length; fi++) {
          if (cancelRequested) {
            throw new Error('Cancelled');
          }

          const frame = frames[fi];
          const isRefFrame = useFreezeGround && frame.id === freezeGroundData!.refFrameId;

          // Read unaligned strip for Ground layer (or reference gap-fill) when Freeze Ground is active
          if (useFreezeGround && (settings.groundMode === 'stack' || isRefFrame)) {
            const unalignedData = await readFrameRowRange(
              frame.file,
              frame.metadata,
              dstStart,
              dstEnd,
              tiffInfos.get(frame.id),
              frame.opfsKey
            );
            if (frame.metadata.format !== 'raw' && rgbCalibration) {
              await applyRgbCalibrationToStrip(
                unalignedData,
                width,
                frame.metadata.channels,
                dstStart,
                dstEnd,
                rgbCalibration
              );
            }
            if (isRefFrame) {
              // Store reference strip in output channel count
              if (channels === frame.metadata.channels) {
                refStripBuf!.set(unalignedData.subarray(0, stripFloats), 0);
              } else {
                for (let p = 0; p < stripPixels; p++) {
                  const dstBase = p * channels;
                  if (channels === 3 && frame.metadata.channels === 1) {
                    const v = unalignedData[p];
                    refStripBuf![dstBase] = v;
                    refStripBuf![dstBase + 1] = v;
                    refStripBuf![dstBase + 2] = v;
                  } else if (channels === 1 && frame.metadata.channels === 3) {
                    const sBase = p * 3;
                    refStripBuf![p] =
                      0.2126 * unalignedData[sBase] +
                      0.7152 * unalignedData[sBase + 1] +
                      0.0722 * unalignedData[sBase + 2];
                  }
                }
              }
            }

            if (settings.groundMode === 'stack') {
              const frameCh = frame.metadata.channels;
              if (useCube) {
                const cubeOff = fi * stripFloats;
                const validOff = fi * stripPixels;
                for (let p = 0; p < stripPixels; p++) {
                  groundValidCube![validOff + p] = 1;
                  const dstBase = cubeOff + p * channels;
                  if (channels === frameCh) {
                    const srcBase = p * channels;
                    for (let c = 0; c < channels; c++) {
                      const v = unalignedData[srcBase + c];
                      groundCubeBuf![dstBase + c] = v <= 0 ? 0 : v >= 1 ? 65535 : Math.round(v * 65535);
                    }
                  } else if (channels === 3 && frameCh === 1) {
                    const v = unalignedData[p];
                    const u = v <= 0 ? 0 : v >= 1 ? 65535 : Math.round(v * 65535);
                    groundCubeBuf![dstBase] = u;
                    groundCubeBuf![dstBase + 1] = u;
                    groundCubeBuf![dstBase + 2] = u;
                  } else if (channels === 1 && frameCh === 3) {
                    const srcBase = p * 3;
                    const lum =
                      0.2126 * unalignedData[srcBase] +
                      0.7152 * unalignedData[srcBase + 1] +
                      0.0722 * unalignedData[srcBase + 2];
                    groundCubeBuf![dstBase] = lum <= 0 ? 0 : lum >= 1 ? 65535 : Math.round(lum * 65535);
                  }
                }
              } else {
                for (let p = 0; p < stripPixels; p++) {
                  groundCountBuf![p]++;
                  const dstBase = p * channels;
                  if (channels === frameCh) {
                    for (let c = 0; c < channels; c++) {
                      groundSumBuf![dstBase + c] += unalignedData[dstBase + c];
                    }
                  } else if (channels === 3 && frameCh === 1) {
                    const v = unalignedData[p];
                    groundSumBuf![dstBase] += v;
                    groundSumBuf![dstBase + 1] += v;
                    groundSumBuf![dstBase + 2] += v;
                  } else if (channels === 1 && frameCh === 3) {
                    const srcBase = p * 3;
                    groundSumBuf![p] +=
                      0.2126 * unalignedData[srcBase] +
                      0.7152 * unalignedData[srcBase + 1] +
                      0.0722 * unalignedData[srcBase + 2];
                  }
                }
              }
            }
          }

          const { srcStart, srcEnd } = computeSourceRowRange(
            frame.transform,
            width,
            dstStart,
            dstEnd,
            frame.metadata.height,
            settings.interpolation
          );

          if (srcEnd > srcStart) {
            const srcData = await readFrameRowRange(
              frame.file,
              frame.metadata,
              srcStart,
              srcEnd,
              tiffInfos.get(frame.id),
              frame.opfsKey
            );

            // Apply Bias/Dark/Flat calibration for non-RAW frames (RAW frames are calibrated before demosaicing)
            if (frame.metadata.format !== 'raw' && rgbCalibration) {
              await applyRgbCalibrationToStrip(
                srcData,
                width,
                frame.metadata.channels,
                srcStart,
                srcEnd,
                rgbCalibration
              );
            }

            warpStrip(
              srcData,
              width,
              frame.metadata.height,
              frame.metadata.channels,
              srcStart,
              srcEnd,
              dstStart,
              dstEnd,
              frame.transform,
              settings.interpolation,
              warpBuf,
              maskBuf,
              useFreezeGround ? freezeGroundData!.skyMask : undefined
            );

            const frameCh = frame.metadata.channels;
            if (useCube) {
              const cubeFrameOff = fi * stripFloats;
              const validFrameOff = fi * stripPixels;
              for (let p = 0; p < stripPixels; p++) {
                if (maskBuf[p]) {
                  if (useFreezeGround) skyCountPerPixel![p]++;
                  validCube![validFrameOff + p] = 1;
                  const dstBase = cubeFrameOff + p * channels;
                  if (channels === frameCh) {
                    const srcBase = p * channels;
                    for (let c = 0; c < channels; c++) {
                      const v = warpBuf[srcBase + c];
                      cubeBuf![dstBase + c] = v <= 0 ? 0 : v >= 1 ? 65535 : Math.round(v * 65535);
                    }
                  } else if (channels === 3 && frameCh === 1) {
                    const v = warpBuf[p];
                    const u = v <= 0 ? 0 : v >= 1 ? 65535 : Math.round(v * 65535);
                    cubeBuf![dstBase] = u;
                    cubeBuf![dstBase + 1] = u;
                    cubeBuf![dstBase + 2] = u;
                  } else if (channels === 1 && frameCh === 3) {
                    const srcBase = p * 3;
                    const lum =
                      0.2126 * warpBuf[srcBase] +
                      0.7152 * warpBuf[srcBase + 1] +
                      0.0722 * warpBuf[srcBase + 2];
                    cubeBuf![dstBase] = lum <= 0 ? 0 : lum >= 1 ? 65535 : Math.round(lum * 65535);
                  }
                }
              }
            } else {
              for (let p = 0; p < stripPixels; p++) {
                if (maskBuf[p]) {
                  if (useFreezeGround) skyCountPerPixel![p]++;
                  countBuf![p]++;
                  const dstBase = p * channels;
                  if (channels === frameCh) {
                    for (let c = 0; c < channels; c++) {
                      sumBuf[dstBase + c] += warpBuf[dstBase + c];
                    }
                  } else if (channels === 3 && frameCh === 1) {
                    const v = warpBuf[p];
                    sumBuf[dstBase] += v;
                    sumBuf[dstBase + 1] += v;
                    sumBuf[dstBase + 2] += v;
                  } else if (channels === 1 && frameCh === 3) {
                    const srcBase = p * 3;
                    sumBuf[p] +=
                      0.2126 * warpBuf[srcBase] +
                      0.7152 * warpBuf[srcBase + 1] +
                      0.0722 * warpBuf[srcBase + 2];
                  }
                }
              }
            }
          }

          completedUnits++;
          if (fi === frames.length - 1 || completedUnits % 5 === 0) {
            onProgress(
              completedUnits,
              totalUnits,
              `Stacking strip ${s + 1}/${stripCount} (frame ${fi + 1}/${frames.length})`
            );
          }
        }

        // Combine this strip
        const stripOut = sumBuf.subarray(0, stripFloats);
        if (settings.stackMethod === 'median') {
          combineMedianStrip(
            cubeBuf!,
            validCube!,
            frames.length,
            stripPixels,
            channels,
            stripOut
          );
        } else if (settings.stackMethod === 'kappa-sigma') {
          combineKappaSigmaStrip(
            cubeBuf!,
            validCube!,
            frames.length,
            stripPixels,
            channels,
            kappaLow,
            settings.kappaIterations,
            stripOut,
            kappaHigh,
            frameBgOffsets
          );
        } else {
          for (let p = 0; p < stripPixels; p++) {
            const cnt = countBuf![p];
            const base = p * channels;
            if (cnt > 0) {
              const inv = 1 / cnt;
              for (let c = 0; c < channels; c++) {
                stripOut[base + c] *= inv;
              }
            }
          }
        }

        // Stream 16-bit TIFF strip directly to OPFS (blending Sky + Ground if Freeze Ground is active)
        let finalStrip = stripOut;
        let groundStrip: Float32Array | null = null;

        if (useFreezeGround) {
          groundStrip = groundSumBuf!.subarray(0, stripFloats);
          if (settings.groundMode === 'reference-only') {
            groundStrip.set(refStripBuf!.subarray(0, stripFloats), 0);
          } else if (settings.stackMethod === 'median') {
            combineMedianStrip(
              groundCubeBuf!,
              groundValidCube!,
              frames.length,
              stripPixels,
              channels,
              groundStrip
            );
          } else if (settings.stackMethod === 'kappa-sigma') {
            combineKappaSigmaStrip(
              groundCubeBuf!,
              groundValidCube!,
              frames.length,
              stripPixels,
              channels,
              kappaLow,
              settings.kappaIterations,
              groundStrip,
              kappaHigh,
              frameBgOffsets
            );
          } else {
            for (let p = 0; p < stripPixels; p++) {
              const cnt = groundCountBuf![p];
              const base = p * channels;
              if (cnt > 0) {
                const inv = 1 / cnt;
                for (let c = 0; c < channels; c++) groundStrip[base + c] *= inv;
              }
            }
          }

          // Horizon gap-fill: where sky has too few valid samples, blend from reference frame
          const minSkySamples = Math.max(1, Math.floor(frames.length * 0.15));
          const skyAlpha = computeFeatheredMaskStrip(
            freezeGroundData!.skyMask,
            width,
            height,
            dstStart,
            dstEnd,
            settings.maskFeatherPx
          );

          finalStrip = warpBuf.subarray(0, stripFloats);
          for (let p = 0; p < stripPixels; p++) {
            const base = p * channels;
            const alpha = skyAlpha[p];
            const cnt = skyCountPerPixel![p];
            const skyWeight = cnt >= minSkySamples ? 1 : cnt / minSkySamples;

            for (let c = 0; c < channels; c++) {
              const skyVal =
                skyWeight * stripOut[base + c] + (1 - skyWeight) * refStripBuf![base + c];
              stripOut[base + c] = skyVal;
              finalStrip[base + c] = alpha * skyVal + (1 - alpha) * groundStrip[base + c];
            }
          }
        }

        const u16Bytes = float32ToUint16LEBytes(finalStrip);
        await writable.write(u16Bytes as BufferSource);

        // Populate downsampled preview rows that fall inside [dstStart, dstEnd)
        while (nextPreviewY < dstH) {
          const sy = Math.floor((nextPreviewY / dstH) * height);
          if (sy >= dstEnd) break;
          if (sy >= dstStart) {
            const localY = sy - dstStart;
            for (let dx = 0; dx < dstW; dx++) {
              const sx = Math.floor((dx / dstW) * width);
              const srcBase = (localY * width + sx) * channels;
              const dstBase = (nextPreviewY * dstW + dx) * 3;
              const writeSample = (buf: Float32Array, out: Float32Array) => {
                if (channels === 1) {
                  const v = buf[srcBase];
                  out[dstBase] = v;
                  out[dstBase + 1] = v;
                  out[dstBase + 2] = v;
                } else {
                  out[dstBase] = buf[srcBase];
                  out[dstBase + 1] = buf[srcBase + 1];
                  out[dstBase + 2] = buf[srcBase + 2];
                }
              };
              writeSample(finalStrip, previewRgb);
              if (useFreezeGround && skyPreviewRgb && groundPreviewRgb && groundStrip) {
                writeSample(stripOut, skyPreviewRgb);
                writeSample(groundStrip, groundPreviewRgb);
              }
            }
          }
          nextPreviewY++;
        }
      }
    } finally {
      await writable.close();
    }

    const transfers: Transferable[] = [previewRgb.buffer];
    if (skyPreviewRgb) transfers.push(skyPreviewRgb.buffer);
    if (groundPreviewRgb) transfers.push(groundPreviewRgb.buffer);

    return Comlink.transfer(
      {
        outputOpfsKey,
        width,
        height,
        channels,
        preview: {
          width: dstW,
          height: dstH,
          rgbFloat: previewRgb,
        },
        ...(skyPreviewRgb
          ? { skyPreview: { width: dstW, height: dstH, rgbFloat: skyPreviewRgb } }
          : {}),
        ...(groundPreviewRgb
          ? { groundPreview: { width: dstW, height: dstH, rgbFloat: groundPreviewRgb } }
          : {}),
      },
      transfers
    );
  },

  computeBackgroundPreview(
    boxes: SampleBox[],
    channels: number,
    config: Pick<BackgroundExtractionConfig, 'modelType' | 'polyDegree' | 'rbfSmoothing' | 'correctionMode'>,
    previewRgb: Float32Array,
    previewW: number,
    previewH: number,
    colorMeta?: FrameMetadata['color']
  ): {
    model: SirilBackgroundModel;
    correctedPreview: Float32Array;
    modelPreview: Float32Array;
  } {
    const working = new Float32Array(previewRgb);
    linearizeInPlace(working, colorMeta);

    // Re-linearize sample box values if input was gamma-encoded
    const model = fitSirilBackgroundModel(boxes, channels, config);
    const correctedPreview = new Float32Array(working.length);
    applySirilBackgroundStrip(
      working,
      correctedPreview,
      previewW,
      previewH,
      channels,
      0,
      previewH,
      model,
      config.correctionMode
    );
    delinearizeInPlace(correctedPreview, colorMeta);

    const modelPreview = renderSirilBackgroundModelBuffer(previewW, previewH, channels, model);
    delinearizeInPlace(modelPreview, colorMeta);

    return Comlink.transfer(
      { model, correctedPreview, modelPreview },
      [correctedPreview.buffer, modelPreview.buffer]
    );
  },

  async applyBackgroundExtractionFullRes(
    sourceOpfsKey: string,
    outOpfsKey: string,
    boxes: SampleBox[],
    config: Pick<BackgroundExtractionConfig, 'modelType' | 'polyDegree' | 'rbfSmoothing' | 'correctionMode'>,
    onProgress: (completedRows: number, totalRows: number, message: string) => void,
    skyMaskData?: { skyMask: Uint8Array; featherPx: number }
  ): Promise<StackResultPayload> {
    if (sourceOpfsKey === outOpfsKey) {
      throw new Error('Output OPFS key must differ from input OPFS key');
    }
    cancelRequested = false;

    const origFile = await getOpfsFile(sourceOpfsKey);
    const tiffInfo = await parseTiffHeader(origFile);
    const width = tiffInfo.width;
    const height = tiffInfo.height;
    const channels = tiffInfo.metadata.channels;
    const stripHeight = 256;

    const model = fitSirilBackgroundModel(boxes, channels, config);

    const { headerBytes, stripCount } = buildTiff16Header({
      width,
      height,
      channels,
      rowsPerStrip: stripHeight,
      color: tiffInfo.color,
    });

    const writable = await openOpfsWriter(outOpfsKey);
    await writable.write(headerBytes as BufferSource);

    const previewMaxDim = 1200;
    const pScale = Math.min(1, previewMaxDim / Math.max(width, height));
    const dstW = Math.max(1, Math.round(width * pScale));
    const dstH = Math.max(1, Math.round(height * pScale));
    const previewRgb = new Float32Array(dstW * dstH * 3);
    let nextPreviewY = 0;

    try {
      for (let s = 0; s < stripCount; s++) {
        if (cancelRequested) {
          throw new Error('Cancelled');
        }
        const y0 = s * stripHeight;
        const y1 = Math.min(height, y0 + stripHeight);
        const rows = y1 - y0;

        const strip = await readTiffRowRange(origFile, tiffInfo, y0, y1);
        const origStrip = skyMaskData ? new Float32Array(strip) : null;
        linearizeInPlace(strip, tiffInfo.color);
        applySirilBackgroundStrip(
          strip,
          strip,
          width,
          rows,
          channels,
          y0,
          height,
          model,
          config.correctionMode
        );
        delinearizeInPlace(strip, tiffInfo.color);

        if (skyMaskData && origStrip) {
          const alpha = computeFeatheredMaskStrip(
            skyMaskData.skyMask,
            width,
            height,
            y0,
            y1,
            skyMaskData.featherPx
          );
          for (let p = 0; p < width * rows; p++) {
            const a = alpha[p];
            if (a < 1) {
              const base = p * channels;
              for (let c = 0; c < channels; c++) {
                strip[base + c] = a * strip[base + c] + (1 - a) * origStrip[base + c];
              }
            }
          }
        }

        const u16Bytes = float32ToUint16LEBytes(strip);
        await writable.write(u16Bytes as BufferSource);

        while (nextPreviewY < dstH) {
          const sy = Math.floor((nextPreviewY / dstH) * height);
          if (sy >= y1) break;
          if (sy >= y0) {
            const localY = sy - y0;
            for (let dx = 0; dx < dstW; dx++) {
              const sx = Math.floor((dx / dstW) * width);
              const srcBase = (localY * width + sx) * channels;
              const dstBase = (nextPreviewY * dstW + dx) * 3;
              if (channels === 1) {
                const v = strip[srcBase];
                previewRgb[dstBase] = v;
                previewRgb[dstBase + 1] = v;
                previewRgb[dstBase + 2] = v;
              } else {
                previewRgb[dstBase] = strip[srcBase];
                previewRgb[dstBase + 1] = strip[srcBase + 1];
                previewRgb[dstBase + 2] = strip[srcBase + 2];
              }
            }
          }
          nextPreviewY++;
        }

        onProgress(y1, height, `Extracting background strip ${s + 1}/${stripCount}`);
      }
    } finally {
      await writable.close();
    }

    return Comlink.transfer(
      {
        outputOpfsKey: outOpfsKey,
        width,
        height,
        channels,
        preview: {
          width: dstW,
          height: dstH,
          rgbFloat: previewRgb,
        },
      },
      [previewRgb.buffer]
    );
  },

  async cropTiffFullRes(
    sourceOpfsKey: string,
    outOpfsKey: string,
    cropRect: { x: number; y: number; width: number; height: number },
    onProgress: (completedRows: number, totalRows: number, message: string) => void,
    rotationDeg = 0
  ): Promise<StackResultPayload> {
    if (sourceOpfsKey === outOpfsKey) {
      throw new Error('Output OPFS key must differ from input OPFS key');
    }
    cancelRequested = false;

    const srcFile = await getOpfsFile(sourceOpfsKey);
    const tiffInfo = await parseTiffHeader(srcFile);
    const channels = tiffInfo.metadata.channels;

    const cropX = Math.max(0, Math.min(tiffInfo.width - 1, Math.round(cropRect.x)));
    const cropY = Math.max(0, Math.min(tiffInfo.height - 1, Math.round(cropRect.y)));
    const cropW = Math.max(1, Math.min(tiffInfo.width - cropX, Math.round(cropRect.width)));
    const cropH = Math.max(1, Math.min(tiffInfo.height - cropY, Math.round(cropRect.height)));
    const stripHeight = 256;

    const { headerBytes, stripCount } = buildTiff16Header({
      width: cropW,
      height: cropH,
      channels,
      rowsPerStrip: stripHeight,
      color: tiffInfo.color,
    });

    const writable = await openOpfsWriter(outOpfsKey);
    await writable.write(headerBytes as BufferSource);

    const previewMaxDim = 1200;
    const pScale = Math.min(1, previewMaxDim / Math.max(cropW, cropH));
    const dstW = Math.max(1, Math.round(cropW * pScale));
    const dstH = Math.max(1, Math.round(cropH * pScale));
    const previewRgb = new Float32Array(dstW * dstH * 3);
    let nextPreviewY = 0;

    // Backward-mapping transform from cropped output (x, y) -> rotated source (sx, sy)
    // CSS rotate(+theta) rotates image clockwise; backward map rotates by -theta around source center
    const rad = (-rotationDeg * Math.PI) / 180;
    const cosA = Math.cos(rad);
    const sinA = Math.sin(rad);
    const srcCx = tiffInfo.width * 0.5;
    const srcCy = tiffInfo.height * 0.5;
    const cropTransform: Transform2D = {
      a: cosA,
      b: -sinA,
      tx: srcCx - cosA * (srcCx - cropX) + sinA * (srcCy - cropY),
      c: sinA,
      d: cosA,
      ty: srcCy - sinA * (srcCx - cropX) - cosA * (srcCy - cropY),
    };
    const isRotated = Math.abs(rotationDeg) > 1e-4;
    const warpBuf = isRotated ? new Float32Array(cropW * stripHeight * channels) : null;
    const maskBuf = isRotated ? new Uint8Array(cropW * stripHeight) : null;

    try {
      for (let s = 0; s < stripCount; s++) {
        if (cancelRequested) {
          throw new Error('Cancelled');
        }
        const localY0 = s * stripHeight;
        const localY1 = Math.min(cropH, localY0 + stripHeight);
        const rows = localY1 - localY0;

        let croppedStrip: Float32Array;
        if (!isRotated) {
          const srcStrip = await readTiffRowRange(
            srcFile,
            tiffInfo,
            cropY + localY0,
            cropY + localY1
          );
          croppedStrip = new Float32Array(cropW * rows * channels);
          for (let r = 0; r < rows; r++) {
            const srcOff = (r * tiffInfo.width + cropX) * channels;
            const dstOff = r * cropW * channels;
            croppedStrip.set(srcStrip.subarray(srcOff, srcOff + cropW * channels), dstOff);
          }
        } else {
          const { srcStart, srcEnd } = computeSourceRowRange(
            cropTransform,
            cropW,
            localY0,
            localY1,
            tiffInfo.height,
            'bilinear'
          );
          croppedStrip = warpBuf!.subarray(0, cropW * rows * channels);
          croppedStrip.fill(0);
          if (srcEnd > srcStart) {
            const srcData = await readTiffRowRange(srcFile, tiffInfo, srcStart, srcEnd);
            const srcRows = srcEnd - srcStart;
            const { a, b, tx, c, d, ty } = cropTransform;
            for (let dy = 0; dy < rows; dy++) {
              const outY = localY0 + dy;
              const baseSx = b * outY + tx;
              const baseSy = d * outY + ty;
              for (let x = 0; x < cropW; x++) {
                const sx = a * x + baseSx;
                const sy = c * x + baseSy;
                if (sx < 0 || sx >= tiffInfo.width - 1 || sy < 0 || sy >= tiffInfo.height - 1) {
                  continue;
                }
                const x0 = Math.floor(sx);
                const y0 = Math.floor(sy);
                const ly0 = y0 - srcStart;
                if (ly0 < 0 || ly0 + 1 >= srcRows) continue;
                const fx = sx - x0;
                const fy = sy - y0;
                const w00 = (1 - fx) * (1 - fy);
                const w10 = fx * (1 - fy);
                const w01 = (1 - fx) * fy;
                const w11 = fx * fy;
                const p00 = (ly0 * tiffInfo.width + x0) * channels;
                const p10 = p00 + channels;
                const p01 = p00 + tiffInfo.width * channels;
                const p11 = p01 + channels;
                const dstIdx = (dy * cropW + x) * channels;
                for (let ch = 0; ch < channels; ch++) {
                  croppedStrip[dstIdx + ch] =
                    srcData[p00 + ch] * w00 +
                    srcData[p10 + ch] * w10 +
                    srcData[p01 + ch] * w01 +
                    srcData[p11 + ch] * w11;
                }
              }
            }
          }
          void maskBuf;
        }

        const u16Bytes = float32ToUint16LEBytes(croppedStrip);
        await writable.write(u16Bytes as BufferSource);

        while (nextPreviewY < dstH) {
          const sy = Math.floor((nextPreviewY / dstH) * cropH);
          if (sy >= localY1) break;
          if (sy >= localY0) {
            const rowInStrip = sy - localY0;
            for (let dx = 0; dx < dstW; dx++) {
              const sx = Math.floor((dx / dstW) * cropW);
              const srcBase = (rowInStrip * cropW + sx) * channels;
              const dstBase = (nextPreviewY * dstW + dx) * 3;
              if (channels === 1) {
                const v = croppedStrip[srcBase];
                previewRgb[dstBase] = v;
                previewRgb[dstBase + 1] = v;
                previewRgb[dstBase + 2] = v;
              } else {
                previewRgb[dstBase] = croppedStrip[srcBase];
                previewRgb[dstBase + 1] = croppedStrip[srcBase + 1];
                previewRgb[dstBase + 2] = croppedStrip[srcBase + 2];
              }
            }
          }
          nextPreviewY++;
        }

        onProgress(localY1, cropH, `Cropping strip ${s + 1}/${stripCount}`);
      }
    } finally {
      await writable.close();
    }

    return Comlink.transfer(
      {
        outputOpfsKey: outOpfsKey,
        width: cropW,
        height: cropH,
        channels,
        preview: {
          width: dstW,
          height: dstH,
          rgbFloat: previewRgb,
        },
      },
      [previewRgb.buffer]
    );
  },

  async prepareSingleFrameTiff(
    file: File,
    metadata: FrameMetadata,
    opfsKey: string | undefined,
    outTiffKey: string
  ): Promise<string> {
    const tiffInfo = metadata.canStreamRowsDirectly ? await parseTiffHeader(file) : undefined;
    const stripHeight = 256;
    const { headerBytes } = buildTiff16Header({
      width: metadata.width,
      height: metadata.height,
      channels: metadata.channels,
      rowsPerStrip: stripHeight,
      color: metadata.color,
    });

    const writable = await openOpfsWriter(outTiffKey);
    await writable.write(headerBytes as BufferSource);
    try {
      for (let y0 = 0; y0 < metadata.height; y0 += stripHeight) {
        const y1 = Math.min(metadata.height, y0 + stripHeight);
        const strip = await readFrameRowRange(file, metadata, y0, y1, tiffInfo, opfsKey);
        const u16Bytes = float32ToUint16LEBytes(strip);
        await writable.write(u16Bytes as BufferSource);
      }
    } finally {
      await writable.close();
    }
    return outTiffKey;
  },
};

export type StackWorkerApi = typeof workerApi;

Comlink.expose(workerApi);
