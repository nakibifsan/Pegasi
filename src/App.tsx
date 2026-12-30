import { useCallback, useEffect, useRef, useState, type PointerEvent } from 'react';
import * as Comlink from 'comlink';
import { AnimatePresence, motion } from 'framer-motion';
import {
  ArrowLeft,
  FolderOpen,
  Mail,
  Moon,
  PanelLeftOpen,
  PanelRightOpen,
  Redo2,
  RotateCcw,
  Sun,
  Undo2,
} from 'lucide-react';
import { APP_NAME, DEFAULT_STRIP_HEIGHT, MAX_ALIGNMENT_STARS } from './config/app';
import { IDENTITY_TRANSFORM } from './core/astro/alignment';
import {
  evaluateSessionQuality,
  resolveIncludedFrameIds,
} from './core/astro/frameQuality';
import {
  generateSampleGrid,
  measureSampleBox,
  type BackgroundExtractionConfig,
  type SampleBox,
} from './core/astro/background';
import {
  applyHorizonLineToMask,
  cropSkyMask,
  paintSkyMaskBrush,
} from './core/astro/freezeGround';
import { buildRawMasterFrame, buildRgbMasterToOpfs } from './core/astro/calibration';
import { exportStackedTiff } from './core/io/exportTiff';
import { decodeRawToOpfs, isRawFile, RAW_EXTENSIONS } from './core/raw/rawDecoder';
import {
  checkStorageAndLimits,
  clearOpfsCache,
  setCustomCacheDir,
} from './core/storage/opfsCache';
import {
  BackgroundExtractionPanel,
  type BgToolMode,
  type BgViewMode,
} from './components/BackgroundExtractionPanel';
import {
  CropPanel,
  type CropAspectPreset,
  type NormalizedCropRect,
} from './components/CropPanel';
import { MobileBottomNav, type MobileTab } from './components/MobileBottomSheet';
import { ContactPage } from './components/ContactPage';
import { FrameSidebar } from './components/FrameSidebar';
import { LiquidToggle, SPRING_GENTLE } from './components/LiquidUI';
import {
  PreviewCanvas,
  type PreviewBuffer,
  type StackedLayerView,
} from './components/PreviewCanvas';
import { SettingsPanel, type FreezeMaskTool } from './components/SettingsPanel';
import { UpdateModal } from './components/UpdateModal';
import {
  checkForAppUpdate,
  getInstalledVersion,
  isNativeApp,
  openExternalReleaseUrl,
  snoozeUpdateVersion,
  type ReleaseInfo,
} from './core/updateChecker';
import type {
  CalibrationType,
  DetectedStar,
  FrameItem,
  ProgressState,
  StackSettings,
  ThemeMode,
} from './types/stacking';
import type { StackWorkerApi } from './workers/stackWorker';

const INITIAL_PROGRESS: ProgressState = {
  phase: 'idle',
  current: 0,
  total: 0,
  message: '',
  etaSeconds: null,
  startedAt: null,
};

function isContactRoute(): boolean {
  return window.location.hash === '#/contact' || window.location.pathname === '/contact';
}

export function App() {
  const [theme, setTheme] = useState<ThemeMode>('dark');
  const [activePage, setActivePage] = useState<'studio' | 'contact'>(() =>
    isContactRoute() ? 'contact' : 'studio'
  );
  const [frames, setFrames] = useState<FrameItem[]>([]);
  const [biasFiles, setBiasFiles] = useState<File[]>([]);
  const [darkFiles, setDarkFiles] = useState<File[]>([]);
  const [flatFiles, setFlatFiles] = useState<File[]>([]);
  const [selectedFrameId, setSelectedFrameId] = useState<string | null>(null);
  const [originalStackedPreview, setOriginalStackedPreview] = useState<PreviewBuffer | null>(null);
  const [stackedPreview, setStackedPreview] = useState<PreviewBuffer | null>(null);
  const [skyLayerPreview, setSkyLayerPreview] = useState<PreviewBuffer | null>(null);
  const [groundLayerPreview, setGroundLayerPreview] = useState<PreviewBuffer | null>(null);
  const [stackedLayerView, setStackedLayerView] = useState<StackedLayerView>('blended');
  const [originalOutputOpfsKey, setOriginalOutputOpfsKey] = useState<string | null>(null);
  const [outputOpfsKey, setOutputOpfsKey] = useState<string | null>(null);
  const [stackedColorMeta, setStackedColorMeta] = useState<FrameItem['metadata']>();
  const [viewMode, setViewMode] = useState<'frame' | 'stacked'>('frame');

  // Background Extraction tool state
  const [bgOpen, setBgOpen] = useState(false);
  const [bgConfig, setBgConfig] = useState<BackgroundExtractionConfig>({
    modelType: 'polynomial',
    polyDegree: 4,
    rbfSmoothing: 0.4,
    correctionMode: 'subtract',
    samplesPerRow: 12,
    boxSizePx: 20,
  });
  const [bgToolMode, setBgToolMode] = useState<BgToolMode>('samples');
  const [bgViewMode, setBgViewMode] = useState<BgViewMode>('split');
  const [bgBrushRadius, setBgBrushRadius] = useState(36);
  const [bgBoxes, setBgBoxes] = useState<SampleBox[]>([]);
  const [bgMask, setBgMask] = useState<Uint8Array | null>(null);
  const [bgCorrectedPreview, setBgCorrectedPreview] = useState<Float32Array | null>(null);
  const [bgModelPreview, setBgModelPreview] = useState<Float32Array | null>(null);
  const [bgSourcePreview, setBgSourcePreview] = useState<PreviewBuffer | null>(null);

  // Crop tool state
  const [cropOpen, setCropOpen] = useState(false);
  const [cropRect, setCropRect] = useState<NormalizedCropRect>({
    nx: 0.05,
    ny: 0.05,
    nw: 0.9,
    nh: 0.9,
  });
  const [cropAspect, setCropAspect] = useState<CropAspectPreset>('free');
  const [cropRotationDeg, setCropRotationDeg] = useState(0);
  const [stackedFullDims, setStackedFullDims] = useState<{ width: number; height: number } | null>(null);
  const [originalFullDims, setOriginalFullDims] = useState<{ width: number; height: number } | null>(null);
  const [editHistory, setEditHistory] = useState<
    Array<{
      opfsKey: string;
      preview: PreviewBuffer;
      dims: { width: number; height: number };
      skyMask: Uint8Array | null;
      skyMaskDims: { width: number; height: number } | null;
    }>
  >([]);
  const [redoHistory, setRedoHistory] = useState<
    Array<{
      opfsKey: string;
      preview: PreviewBuffer;
      dims: { width: number; height: number };
      skyMask: Uint8Array | null;
      skyMaskDims: { width: number; height: number } | null;
    }>
  >([]);
  const originalSkyMaskRef = useRef<Uint8Array | null>(null);
  const originalSkyMaskDimsRef = useRef<{ width: number; height: number } | null>(null);
  const editSeqRef = useRef(0);
  const [mobileTab, setMobileTab] = useState<MobileTab>('settings');

  // Desktop collapsible & resizable side panels
  const [leftOpen, setLeftOpen] = useState(true);
  const [rightOpen, setRightOpen] = useState(true);
  const [leftWidth, setLeftWidth] = useState(288);
  const [rightWidth, setRightWidth] = useState(296);
  const resizeRef = useRef<{ side: 'left' | 'right'; startX: number; startW: number } | null>(null);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [cacheFolderName, setCacheFolderName] = useState<string | null>(null);
  const [progress, setProgress] = useState<ProgressState>(INITIAL_PROGRESS);

  // In-app GitHub Releases update notification state (native app only)
  const nativeApp = isNativeApp();
  const appVersion = getInstalledVersion();
  const [availableUpdate, setAvailableUpdate] = useState<ReleaseInfo | null>(null);
  const [isCheckingUpdates, setIsCheckingUpdates] = useState(false);
  const [updateCheckMessage, setUpdateCheckMessage] = useState<string | null>(null);

  const [settings, setSettings] = useState<StackSettings>({
    interpolation: 'bilinear',
    stackMethod: 'average',
    kappa: 2.5,
    kappaLow: 2.5,
    kappaHigh: 2.5,
    kappaIterations: 5,
    qualitySensitivity: 'normal',
    excludeRedFrames: true,
    stackBestPercent: 100,
    distortionCorrection: 'complex',
    freezeGround: false,
    groundMode: 'stack',
    maskFeatherPx: 12,
    autoStretch: true,
    stretchIntensity: 0.2,
    removeLightPollution: false,
    exportApplyBackgroundExtraction: false,
    exportApplyStretch: false,
    detectionThresholdSigma: 5.0,
    maxStars: MAX_ALIGNMENT_STARS,
    ransacTolerancePx: 2.5,
    stripHeight: DEFAULT_STRIP_HEIGHT,
  });

  // Freeze Ground mask state (full-resolution Uint8Array: 255 = sky, 0 = ground)
  const [maskTool, setMaskTool] = useState<FreezeMaskTool>('paint');
  const [maskBrushSize, setMaskBrushSize] = useState(100);
  const [showMaskOverlay, setShowMaskOverlay] = useState(true);
  const [skyMaskVersion, setSkyMaskVersion] = useState(0);
  const skyMaskRef = useRef<Uint8Array | null>(null);
  const skyMaskDimsRef = useRef<{ width: number; height: number } | null>(null);
  const skyMaskUndoRef = useRef<Uint8Array[]>([]);

  const workerRef = useRef<Comlink.Remote<StackWorkerApi> | null>(null);
  const rawWorkerRef = useRef<Worker | null>(null);
  const starsMapRef = useRef<Map<string, DetectedStar[]>>(new Map());
  const cancelRef = useRef(false);
  const analyzeQualityRef = useRef<(() => Promise<void>) | null>(null);

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
  }, [theme]);

  // Silent automatic update check on native app start (at most once every 6 hours, respects 3-day snooze)
  useEffect(() => {
    if (!nativeApp) return;
    let active = true;
    void checkForAppUpdate({ currentVersion: appVersion }).then((result) => {
      if (!active) return;
      if (result.status === 'update-available') {
        setAvailableUpdate(result.release);
      }
    });
    return () => {
      active = false;
    };
  }, [appVersion, nativeApp]);

  const handleCheckForUpdates = useCallback(async () => {
    setIsCheckingUpdates(true);
    setUpdateCheckMessage(null);
    const result = await checkForAppUpdate({ currentVersion: appVersion, force: true });
    setIsCheckingUpdates(false);
    if (result.status === 'update-available') {
      setAvailableUpdate(result.release);
    } else if (result.status === 'up-to-date') {
      setUpdateCheckMessage("You're up to date");
    } else {
      setUpdateCheckMessage("Couldn't check");
    }
  }, [appVersion]);

  const handleUpdateNow = useCallback(() => {
    if (!availableUpdate) return;
    openExternalReleaseUrl(availableUpdate.htmlUrl);
    setAvailableUpdate(null);
  }, [availableUpdate]);

  const handleUpdateLater = useCallback(() => {
    if (!availableUpdate) return;
    snoozeUpdateVersion(availableUpdate.tagName);
    setAvailableUpdate(null);
  }, [availableUpdate]);

  useEffect(() => {
    const syncRoute = () => {
      setActivePage(isContactRoute() ? 'contact' : 'studio');
    };
    window.addEventListener('hashchange', syncRoute);
    window.addEventListener('popstate', syncRoute);
    return () => {
      window.removeEventListener('hashchange', syncRoute);
      window.removeEventListener('popstate', syncRoute);
    };
  }, []);

  const navigateToPage = useCallback((page: 'studio' | 'contact') => {
    if (page === 'contact') {
      if (window.location.hash !== '#/contact') {
        window.history.pushState(null, '', '#/contact');
      }
      setActivePage('contact');
    } else {
      const targetPath = window.location.pathname === '/contact' ? '/' : window.location.pathname;
      window.history.pushState(null, '', targetPath);
      setActivePage('studio');
    }
  }, []);

  useEffect(() => {
    // Clean up any stale OPFS cache from previous sessions on startup
    clearOpfsCache();
    const w = new Worker(new URL('./workers/stackWorker.ts', import.meta.url), {
      type: 'module',
    });
    rawWorkerRef.current = w;
    workerRef.current = Comlink.wrap<StackWorkerApi>(w);
    return () => {
      w.terminate();
    };
  }, []);

  const isBusy =
    progress.phase === 'checking' ||
    progress.phase === 'analyzing' ||
    progress.phase === 'stacking' ||
    progress.phase === 'exporting';

  const handleAddFiles = useCallback(
    async (fileList: FileList | File[]) => {
      const worker = workerRef.current;
      if (!worker) return;

      const accepted = Array.from(fileList).filter(
        (f) => /\.(tif|tiff|jpe?g|png)$/i.test(f.name) || RAW_EXTENSIONS.test(f.name)
      );
      if (accepted.length === 0) return;

      setErrorBanner(null);
      cancelRef.current = false;
      await worker.resetCancel();

      const newItems: FrameItem[] = accepted.map((file, idx) => ({
        id: `${Date.now()}_${Math.random().toString(36).slice(2, 8)}_${idx}`,
        file,
        name: file.name,
        size: file.size,
        included: true,
        manualIncluded: null,
        isReference: false,
        status: 'pending',
        starCount: null,
        fwhm: null,
        transform: null,
        inliers: null,
        residualPx: null,
      }));

      setFrames((prev) => {
        const hasRef = prev.some((f) => f.isReference);
        if (!hasRef && newItems.length > 0) {
          newItems[0].isReference = true;
        }
        return [...prev, ...newItems];
      });

      setSelectedFrameId((prev) => prev ?? newItems[0].id);

      const startedAt = performance.now();
      setProgress({
        phase: 'analyzing',
        current: 0,
        total: newItems.length,
        message: `Analyzing ${newItems.length} frame(s)…`,
        etaSeconds: null,
        startedAt,
      });

      for (let i = 0; i < newItems.length; i++) {
        if (cancelRef.current) {
          setProgress({
            phase: 'cancelled',
            current: i,
            total: newItems.length,
            message: 'Analysis cancelled',
            etaSeconds: null,
            startedAt: null,
          });
          return;
        }

        const item = newItems[i];
        setFrames((prev) =>
          prev.map((f) => (f.id === item.id ? { ...f, status: 'analyzing' } : f))
        );

        try {
          let predecoded: { metadata: NonNullable<FrameItem['metadata']>; opfsKey: string } | undefined;
          if (isRawFile(item.file)) {
            predecoded = await decodeRawToOpfs(item.id, item.file);
          }

          const res = await worker.analyzeFrame(
            item.id,
            item.file,
            settings.detectionThresholdSigma,
            settings.maxStars,
            predecoded,
            settings.freezeGround && skyMaskRef.current ? skyMaskRef.current : undefined
          );

          starsMapRef.current.set(item.id, res.starResult.stars);

          setFrames((prev) =>
            prev.map((f) =>
              f.id === item.id
                ? {
                    ...f,
                    status: 'ready',
                    metadata: res.metadata,
                    opfsKey: res.opfsKey,
                    starCount: res.starResult.totalCount,
                    fwhm: res.starResult.medianFwhm,
                    qualityMetrics: {
                      starCount: res.starResult.totalCount,
                      medianFwhm: res.starResult.medianFwhm,
                      medianEccentricity: res.starResult.medianEccentricity,
                      medianAngleDeg: res.starResult.medianAngleDeg,
                      angleCoherence: res.starResult.angleCoherence,
                      bgLevel: res.bgLevel,
                      bgNoise: res.bgNoise,
                      bgPerChannel: res.bgPerChannel,
                      matchedStarRatio: null,
                      alignmentErrorPx: null,
                      alignmentFailed: false,
                    },
                    preview: res.preview,
                  }
                : f
            )
          );
        } catch (err) {
          const msg = err instanceof Error ? err.message : 'Failed to read frame';
          if (msg === 'Cancelled') {
            setProgress({
              phase: 'cancelled',
              current: i,
              total: newItems.length,
              message: 'Analysis cancelled',
              etaSeconds: null,
              startedAt: null,
            });
            return;
          }
          setFrames((prev) =>
            prev.map((f) =>
              f.id === item.id ? { ...f, status: 'error', error: msg, included: false } : f
            )
          );
        }

        const elapsedSec = (performance.now() - startedAt) / 1000;
        const done = i + 1;
        const eta = done < newItems.length ? (elapsedSec / done) * (newItems.length - done) : 0;

        setProgress({
          phase: 'analyzing',
          current: done,
          total: newItems.length,
          message: `Analyzed ${done}/${newItems.length}: ${item.name}`,
          etaSeconds: eta,
          startedAt,
        });
      }

      setProgress({
        phase: 'done',
        current: newItems.length,
        total: newItems.length,
        message: `Ready (${newItems.length} frame(s) analyzed)`,
        etaSeconds: null,
        startedAt: null,
      });
      // Automatically run session quality & alignment check right after loading frames
      setTimeout(() => {
        void analyzeQualityRef.current?.();
      }, 0);
    },
    [settings.detectionThresholdSigma, settings.maxStars, settings.freezeGround]
  );

  const handleCancel = useCallback(async () => {
    cancelRef.current = true;
    await workerRef.current?.requestCancel();
  }, []);

  // Ensure full-resolution sky mask exists when Freeze Ground is enabled and a reference frame is ready
  const refReadyFrame =
    frames.find((f) => f.isReference && f.metadata) ?? frames.find((f) => f.metadata);
  useEffect(() => {
    if (!settings.freezeGround || !refReadyFrame?.metadata) return;
    const { width, height } = refReadyFrame.metadata;
    if (
      !skyMaskRef.current ||
      skyMaskDimsRef.current?.width !== width ||
      skyMaskDimsRef.current?.height !== height
    ) {
      const m = new Uint8Array(width * height);
      // Default: top 60% sky (255), bottom 40% ground (0)
      const horizonRow = Math.floor(height * 0.6);
      m.fill(255, 0, horizonRow * width);
      skyMaskRef.current = m;
      skyMaskDimsRef.current = { width, height };
      skyMaskUndoRef.current = [];
      setSkyMaskVersion((v) => v + 1);
    }
  }, [settings.freezeGround, refReadyFrame?.metadata]);

  const handleBeginMaskStroke = useCallback(() => {
    if (!skyMaskRef.current) return;
    skyMaskUndoRef.current = [
      ...skyMaskUndoRef.current.slice(-9),
      new Uint8Array(skyMaskRef.current),
    ];
  }, []);

  const handlePaintSkyMask = useCallback(
    (nx: number, ny: number) => {
      if (!skyMaskRef.current || !skyMaskDimsRef.current) return;
      paintSkyMaskBrush(
        skyMaskRef.current,
        skyMaskDimsRef.current.width,
        skyMaskDimsRef.current.height,
        nx,
        ny,
        maskBrushSize,
        maskTool === 'erase' ? 0 : 255
      );
      setSkyMaskVersion((v) => v + 1);
    },
    [maskBrushSize, maskTool]
  );

  const handleApplyHorizonLine = useCallback((x1: number, y1: number, x2: number, y2: number) => {
    if (!skyMaskRef.current || !skyMaskDimsRef.current) return;
    applyHorizonLineToMask(
      skyMaskRef.current,
      skyMaskDimsRef.current.width,
      skyMaskDimsRef.current.height,
      x1,
      y1,
      x2,
      y2
    );
    setSkyMaskVersion((v) => v + 1);
  }, []);

  const handleInvertMask = useCallback(() => {
    if (!skyMaskRef.current) return;
    handleBeginMaskStroke();
    const m = skyMaskRef.current;
    for (let i = 0; i < m.length; i++) {
      m[i] = m[i] > 127 ? 0 : 255;
    }
    setSkyMaskVersion((v) => v + 1);
  }, [handleBeginMaskStroke]);

  const handleUndoMask = useCallback(() => {
    const prev = skyMaskUndoRef.current.pop();
    if (!prev) return;
    skyMaskRef.current = prev;
    setSkyMaskVersion((v) => v + 1);
  }, []);

  const handleClearAll = useCallback(async () => {
    setFrames([]);
    setSelectedFrameId(null);
    setOriginalStackedPreview(null);
    setStackedPreview(null);
    setSkyLayerPreview(null);
    setGroundLayerPreview(null);
    setStackedLayerView('blended');
    setOriginalOutputOpfsKey(null);
    setOutputOpfsKey(null);
    setOriginalFullDims(null);
    setStackedFullDims(null);
    setEditHistory([]);
    setRedoHistory([]);
    originalSkyMaskRef.current = null;
    originalSkyMaskDimsRef.current = null;
    skyMaskRef.current = null;
    skyMaskDimsRef.current = null;
    skyMaskUndoRef.current = [];
    setBgOpen(false);
    setBgSourcePreview(null);
    setBgBoxes([]);
    setBgMask(null);
    setBgCorrectedPreview(null);
    setBgModelPreview(null);
    setViewMode('frame');
    setErrorBanner(null);
    setProgress(INITIAL_PROGRESS);
    starsMapRef.current.clear();
    await workerRef.current?.clearCache();
  }, []);

  const handleAddCalibrationFiles = useCallback(
    (type: CalibrationType, fileList: FileList | File[]) => {
      const accepted = Array.from(fileList).filter(
        (f) => /\.(tif|tiff|jpe?g|png)$/i.test(f.name) || RAW_EXTENSIONS.test(f.name)
      );
      if (accepted.length === 0) return;
      if (type === 'bias') setBiasFiles((prev) => [...prev, ...accepted]);
      else if (type === 'dark') setDarkFiles((prev) => [...prev, ...accepted]);
      else setFlatFiles((prev) => [...prev, ...accepted]);
    },
    []
  );

  const handleClearCalibrationFiles = useCallback((type: CalibrationType) => {
    if (type === 'bias') setBiasFiles([]);
    else if (type === 'dark') setDarkFiles([]);
    else setFlatFiles([]);
  }, []);

  const handleToggleInclude = useCallback((id: string) => {
    setFrames((prev) =>
      prev.map((f) => {
        if (f.id !== id) return f;
        const nextIncluded = !f.included;
        return { ...f, included: nextIncluded, manualIncluded: nextIncluded };
      })
    );
  }, []);

  const handleSetReference = useCallback((id: string) => {
    setFrames((prev) =>
      prev.map((f) => ({
        ...f,
        isReference: f.id === id,
        included: f.id === id ? true : f.included,
        manualIncluded: f.id === id ? true : f.manualIncluded,
      }))
    );
  }, []);

  // Re-evaluate frame quality flags & included set whenever sensitivity/exclude/best% changes
  const framesRef = useRef<FrameItem[]>(frames);
  useEffect(() => {
    framesRef.current = frames;
  }, [frames]);

  const applyQualitySelection = useCallback(
    (
      list: FrameItem[],
      sensitivity = settings.qualitySensitivity,
      excludeRed = settings.excludeRedFrames,
      bestPct = settings.stackBestPercent
    ): FrameItem[] => {
      const ready = list.filter((f) => f.status === 'ready' && f.qualityMetrics);
      if (ready.length === 0) return list;

      const qualityMap = evaluateSessionQuality(
        ready.map((f, idx) => ({
          id: f.id,
          order: idx,
          isReference: f.isReference,
          metrics: f.qualityMetrics!,
        })),
        sensitivity
      );

      const withQuality = list.map((f) => {
        const q = qualityMap.get(f.id);
        return q ? { ...f, quality: q } : f;
      });

      const includedIds = resolveIncludedFrameIds(withQuality, excludeRed, bestPct);
      return withQuality.map((f) => {
        if (f.status !== 'ready') return f;
        return { ...f, included: includedIds.has(f.id) };
      });
    },
    [settings.qualitySensitivity, settings.excludeRedFrames, settings.stackBestPercent]
  );

  const handleAnalyzeQuality = useCallback(async () => {
    const worker = workerRef.current;
    if (!worker) return;
    const currentFrames = framesRef.current;
    const ready = currentFrames.filter((f) => f.status === 'ready' && f.metadata);
    if (ready.length === 0) return;

    const refFrame = ready.find((f) => f.isReference) ?? ready[0];
    const activeSkyMask =
      settings.freezeGround && skyMaskRef.current && refFrame.metadata ? skyMaskRef.current : null;
    const filterSkyStars = (stars: DetectedStar[]) => {
      if (!activeSkyMask || !refFrame.metadata) return stars;
      const w = refFrame.metadata.width;
      const h = refFrame.metadata.height;
      return stars.filter((s) => {
        const sx = Math.max(0, Math.min(w - 1, Math.round(s.x)));
        const sy = Math.max(0, Math.min(h - 1, Math.round(s.y)));
        return activeSkyMask[sy * w + sx] > 127;
      });
    };

    const refStars = filterSkyStars(starsMapRef.current.get(refFrame.id) ?? []);
    const startedAt = performance.now();
    setProgress({
      phase: 'analyzing',
      current: 0,
      total: ready.length,
      message: 'Analyzing frame quality & alignment…',
      etaSeconds: null,
      startedAt,
    });

    const alignUpdates = new Map<
      string,
      {
        matchedStarRatio: number;
        alignmentErrorPx: number | null;
        alignmentFailed: boolean;
        inliers: number | null;
        residualPx: number | null;
      }
    >();

    for (let i = 0; i < ready.length; i++) {
      const f = ready[i];
      if (f.id === refFrame.id) {
        alignUpdates.set(f.id, {
          matchedStarRatio: 1,
          alignmentErrorPx: 0,
          alignmentFailed: false,
          inliers: refStars.length,
          residualPx: 0,
        });
      } else {
        const srcStars = filterSkyStars(starsMapRef.current.get(f.id) ?? []);
        const alignRes = await worker.alignFrameStars(
          refStars,
          srcStars,
          settings.ransacTolerancePx,
          settings.distortionCorrection
        );
        const denom = Math.max(1, Math.min(refStars.length, srcStars.length));
        if (alignRes) {
          alignUpdates.set(f.id, {
            matchedStarRatio: Math.min(1, alignRes.inliers / denom),
            alignmentErrorPx: alignRes.residualPx,
            alignmentFailed: false,
            inliers: alignRes.inliers,
            residualPx: alignRes.residualPx,
          });
        } else {
          alignUpdates.set(f.id, {
            matchedStarRatio: 0,
            alignmentErrorPx: null,
            alignmentFailed: true,
            inliers: 0,
            residualPx: null,
          });
        }
      }

      setProgress({
        phase: 'analyzing',
        current: i + 1,
        total: ready.length,
        message: `Checking quality ${i + 1}/${ready.length}: ${f.name}`,
        etaSeconds: null,
        startedAt,
      });
    }

    setFrames((prev) => {
      const updated = prev.map((f) => {
        const u = alignUpdates.get(f.id);
        if (!u || !f.qualityMetrics) return f;
        return {
          ...f,
          inliers: u.inliers,
          residualPx: u.residualPx,
          qualityMetrics: {
            ...f.qualityMetrics,
            matchedStarRatio: u.matchedStarRatio,
            alignmentErrorPx: u.alignmentErrorPx,
            alignmentFailed: u.alignmentFailed,
          },
        };
      });
      return applyQualitySelection(updated);
    });

    setProgress({
      phase: 'done',
      current: ready.length,
      total: ready.length,
      message: `Quality check complete (${ready.length} frames)`,
      etaSeconds: null,
      startedAt: null,
    });
  }, [
    settings.freezeGround,
    settings.ransacTolerancePx,
    settings.distortionCorrection,
    applyQualitySelection,
  ]);

  useEffect(() => {
    analyzeQualityRef.current = handleAnalyzeQuality;
  }, [handleAnalyzeQuality]);

  useEffect(() => {
    setFrames((prev) => {
      const hasReady = prev.some((f) => f.status === 'ready' && f.qualityMetrics);
      if (!hasReady) return prev;
      return applyQualitySelection(prev);
    });
  }, [
    settings.qualitySensitivity,
    settings.excludeRedFrames,
    settings.stackBestPercent,
    applyQualitySelection,
  ]);

  const handleRemoveFrame = useCallback((id: string) => {
    starsMapRef.current.delete(id);
    setFrames((prev) => {
      const remaining = prev.filter((f) => f.id !== id);
      if (remaining.length > 0 && !remaining.some((f) => f.isReference)) {
        remaining[0] = { ...remaining[0], isReference: true };
      }
      return remaining;
    });
    setSelectedFrameId((prevSel) => (prevSel === id ? null : prevSel));
  }, []);

  const handleStartStack = useCallback(async () => {
    const worker = workerRef.current;
    if (!worker) return;

    setErrorBanner(null);
    cancelRef.current = false;
    await worker.resetCancel();

    const included = frames.filter((f) => f.included && f.status === 'ready' && f.metadata);
    if (included.length < 2) {
      setErrorBanner('Select at least 2 ready frames to stack.');
      return;
    }

    const refFrame = included.find((f) => f.isReference) ?? included[0];
    const activeSkyMask =
      settings.freezeGround && skyMaskRef.current && refFrame.metadata ? skyMaskRef.current : null;
    const filterSkyStars = (stars: DetectedStar[]) => {
      if (!activeSkyMask || !refFrame.metadata) return stars;
      const w = refFrame.metadata.width;
      const h = refFrame.metadata.height;
      return stars.filter((s) => {
        const sx = Math.max(0, Math.min(w - 1, Math.round(s.x)));
        const sy = Math.max(0, Math.min(h - 1, Math.round(s.y)));
        return activeSkyMask[sy * w + sx] > 127;
      });
    };

    const rawRefStars = starsMapRef.current.get(refFrame.id) ?? [];
    const refStars = filterSkyStars(rawRefStars);
    if (refStars.length < 4) {
      setErrorBanner(
        `Reference frame "${refFrame.name}" has too few detected stars${
          activeSkyMask ? ' inside the sky mask' : ''
        } (${refStars.length}).`
      );
      return;
    }

    setProgress({
      phase: 'checking',
      current: 0,
      total: 1,
      message: 'Checking storage & memory limits…',
      etaSeconds: null,
      startedAt: performance.now(),
    });

    const storageCheck = await checkStorageAndLimits(included);
    if (!storageCheck.ok) {
      setErrorBanner(storageCheck.message ?? 'Insufficient browser storage.');
      setProgress(INITIAL_PROGRESS);
      return;
    }

    // Build calibration masters (Phase 3 & Phase 4 pre-demosaic RAW calibration)
    const hasCalFiles = biasFiles.length > 0 || darkFiles.length > 0 || flatFiles.length > 0;
    let rgbCalibration: { biasKey?: string; darkKey?: string; flatKey?: string } | undefined;
    const rawFramesToCalibrate = included.filter((f) => f.metadata?.format === 'raw');

    if (hasCalFiles) {
      setProgress({
        phase: 'checking',
        current: 0,
        total: 1,
        message: 'Building Master Bias / Dark / Flat calibration frames…',
        etaSeconds: null,
        startedAt: performance.now(),
      });

      try {
        if (rawFramesToCalibrate.length > 0) {
          const rawBias = await buildRawMasterFrame(biasFiles, 'bias');
          const rawDark = await buildRawMasterFrame(darkFiles, 'dark', rawBias?.data);
          const rawFlat = await buildRawMasterFrame(flatFiles, 'flat', rawBias?.data);

          if (rawBias || rawDark || rawFlat) {
            for (let i = 0; i < rawFramesToCalibrate.length; i++) {
              const rf = rawFramesToCalibrate[i];
              setProgress({
                phase: 'checking',
                current: i + 1,
                total: rawFramesToCalibrate.length,
                message: `Calibrating RAW before demosaicing (${i + 1}/${rawFramesToCalibrate.length})…`,
                etaSeconds: null,
                startedAt: performance.now(),
              });
              await decodeRawToOpfs(rf.id, rf.file, {
                masterBias: rawBias?.data,
                masterDark: rawDark?.data,
                masterFlat: rawFlat?.data,
              });
            }
          }
        }

        const hasNonRaw = included.some((f) => f.metadata?.format !== 'raw');
        if (hasNonRaw) {
          const bRes = await buildRgbMasterToOpfs(biasFiles, 'bias', 'master_bias.u16');
          const dRes = await buildRgbMasterToOpfs(darkFiles, 'dark', 'master_dark.u16');
          const fRes = await buildRgbMasterToOpfs(flatFiles, 'flat', 'master_flat.u16');
          if (bRes || dRes || fRes) {
            rgbCalibration = {
              biasKey: bRes?.opfsKey,
              darkKey: dRes?.opfsKey,
              flatKey: fRes?.opfsKey,
            };
          }
        }
      } catch (err) {
        setErrorBanner(err instanceof Error ? err.message : 'Calibration failed');
        setProgress(INITIAL_PROGRESS);
        return;
      }
    }

    // Align all included frames against reference
    const alignedInputs: Array<{
      id: string;
      file: File;
      metadata: NonNullable<FrameItem['metadata']>;
      opfsKey?: string;
      transform: NonNullable<FrameItem['transform']>;
      bgPerChannel?: number[];
    }> = [];

    const failedNames: string[] = [];

    for (let i = 0; i < included.length; i++) {
      const f = included[i];
      if (f.id === refFrame.id) {
        alignedInputs.push({
          id: f.id,
          file: f.file,
          metadata: f.metadata!,
          opfsKey: f.opfsKey,
          transform: IDENTITY_TRANSFORM,
          bgPerChannel: f.qualityMetrics?.bgPerChannel,
        });
        continue;
      }

      const srcStars = filterSkyStars(starsMapRef.current.get(f.id) ?? []);
      const alignRes = await worker.alignFrameStars(
        refStars,
        srcStars,
        settings.ransacTolerancePx,
        settings.distortionCorrection
      );

      if (!alignRes) {
        failedNames.push(f.name);
        continue;
      }

      alignedInputs.push({
        id: f.id,
        file: f.file,
        metadata: f.metadata!,
        opfsKey: f.opfsKey,
        transform: alignRes.transform,
        bgPerChannel: f.qualityMetrics?.bgPerChannel,
      });
    }

    if (alignedInputs.length < 2) {
      setErrorBanner(
        `Alignment failed for too many frames (${failedNames.join(', ')}). Try adjusting RANSAC tolerance or star threshold.`
      );
      setProgress(INITIAL_PROGRESS);
      return;
    }

    if (failedNames.length > 0) {
      setErrorBanner(
        `Skipped ${failedNames.length} frame(s) that could not be aligned: ${failedNames.join(', ')}`
      );
    }

    const startedAt = performance.now();
    const outKey = `stacked_${Date.now()}.tiff`;

    // Reduce strip height on low-memory devices & acquire Screen Wake Lock
    const devMem = (navigator as unknown as { deviceMemory?: number }).deviceMemory;
    const isLowMem = typeof devMem === 'number' && devMem <= 4;
    const effectiveSettings: StackSettings = isLowMem
      ? { ...settings, stripHeight: Math.min(settings.stripHeight, 128) }
      : settings;

    let wakeLock: { release: () => Promise<void> } | null = null;
    try {
      const wlApi = (navigator as unknown as { wakeLock?: { request: (t: string) => Promise<{ release: () => Promise<void> }> } }).wakeLock;
      if (wlApi) {
        wakeLock = await wlApi.request('screen').catch(() => null);
      }
    } catch {
      // Wake Lock not supported or denied
    }

    if (alignedInputs.length >= 25 || isLowMem) {
      setProgress({
        phase: 'stacking',
        current: 0,
        total: 1,
        message: 'Keep screen on and do not switch apps while stacking…',
        etaSeconds: null,
        startedAt,
      });
    }

    try {
      const result = await worker.stackFrames(
        alignedInputs,
        refFrame.metadata!,
        effectiveSettings,
        outKey,
        Comlink.proxy((completed: number, total: number, message: string) => {
          const elapsed = (performance.now() - startedAt) / 1000;
          const eta = completed > 0 ? (elapsed / completed) * (total - completed) : null;
          setProgress({
            phase: 'stacking',
            current: completed,
            total,
            message: `${message} (don't switch apps)`,
            etaSeconds: eta,
            startedAt,
          });
        }),
        rgbCalibration,
        activeSkyMask ? { skyMask: activeSkyMask, refFrameId: refFrame.id } : undefined
      );

      const previewBuf: PreviewBuffer = {
        label: `Stacked (${alignedInputs.length} frames, ${result.width}×${result.height})`,
        width: result.preview.width,
        height: result.preview.height,
        rgbFloat: result.preview.rgbFloat,
      };
      setOriginalOutputOpfsKey(result.outputOpfsKey);
      setOutputOpfsKey(result.outputOpfsKey);
      setOriginalStackedPreview(previewBuf);
      setStackedPreview(previewBuf);
      setOriginalFullDims({ width: result.width, height: result.height });
      setEditHistory([]);
      setRedoHistory([]);
      originalSkyMaskRef.current = skyMaskRef.current ? new Uint8Array(skyMaskRef.current) : null;
      originalSkyMaskDimsRef.current = skyMaskDimsRef.current ? { ...skyMaskDimsRef.current } : null;
      setSkyLayerPreview(
        result.skyPreview
          ? {
              label: `Sky Layer (${result.width}×${result.height})`,
              width: result.skyPreview.width,
              height: result.skyPreview.height,
              rgbFloat: result.skyPreview.rgbFloat,
            }
          : null
      );
      setGroundLayerPreview(
        result.groundPreview
          ? {
              label: `Ground Layer (${result.width}×${result.height})`,
              width: result.groundPreview.width,
              height: result.groundPreview.height,
              rgbFloat: result.groundPreview.rgbFloat,
            }
          : null
      );
      setStackedLayerView('blended');
      setStackedFullDims({ width: result.width, height: result.height });
      setStackedColorMeta(refFrame.metadata);
      setBgOpen(false);
      setCropOpen(false);
      setViewMode('stacked');
      setProgress({
        phase: 'done',
        current: 1,
        total: 1,
        message: `Stacked ${alignedInputs.length} frames successfully`,
        etaSeconds: null,
        startedAt: null,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Stacking failed';
      if (msg === 'Cancelled') {
        setProgress({
          phase: 'cancelled',
          current: 0,
          total: 1,
          message: 'Stacking cancelled',
          etaSeconds: null,
          startedAt: null,
        });
      } else {
        setErrorBanner(msg);
        setProgress(INITIAL_PROGRESS);
      }
    } finally {
      if (wakeLock) {
        await wakeLock.release().catch(() => {});
      }
    }
  }, [frames, settings, biasFiles, darkFiles, flatFiles]);

  const handleGrantFolderAccess = useCallback(async () => {
    const picker = (
      window as unknown as {
        showDirectoryPicker?: (opts: { mode: 'readwrite' }) => Promise<FileSystemDirectoryHandle>;
      }
    ).showDirectoryPicker;

    if (typeof picker !== 'function') {
      setErrorBanner(
        'Your browser does not support folder access permissions (showDirectoryPicker). Please use Chrome or Edge on desktop.'
      );
      return;
    }

    try {
      const dirHandle = await picker({ mode: 'readwrite' });
      setCustomCacheDir(dirHandle);
      await workerRef.current?.setCacheDirHandle(dirHandle);
      setCacheFolderName(dirHandle.name);
      setErrorBanner(null);
    } catch (err) {
      if ((err as DOMException)?.name !== 'AbortError') {
        setErrorBanner(err instanceof Error ? err.message : 'Failed to grant folder permission');
      }
    }
  }, []);

  const selectedFrame = frames.find((f) => f.id === selectedFrameId) ?? null;
  const hasEditableImage =
    Boolean(outputOpfsKey) ||
    Boolean(selectedFrame?.status === 'ready' && selectedFrame.preview && selectedFrame.metadata);

  const ensureActiveTiffForTools = useCallback(async (): Promise<{
    opfsKey: string;
    preview: PreviewBuffer;
    dims: { width: number; height: number };
  } | null> => {
    if (outputOpfsKey && stackedPreview && stackedFullDims) {
      return { opfsKey: outputOpfsKey, preview: stackedPreview, dims: stackedFullDims };
    }
    if (!selectedFrame || selectedFrame.status !== 'ready' || !selectedFrame.metadata || !selectedFrame.preview || !workerRef.current) {
      return null;
    }

    const meta = selectedFrame.metadata;
    const outKey = `single_${selectedFrame.id}_${Date.now()}.tiff`;
    await workerRef.current.prepareSingleFrameTiff(
      selectedFrame.file,
      meta,
      selectedFrame.opfsKey,
      outKey
    );

    const previewBuf: PreviewBuffer = {
      label: `${selectedFrame.name} (${meta.width}×${meta.height})`,
      width: selectedFrame.preview.width,
      height: selectedFrame.preview.height,
      rgbFloat: selectedFrame.preview.rgbFloat,
    };
    const dims = { width: meta.width, height: meta.height };

    setOriginalOutputOpfsKey(outKey);
    setOutputOpfsKey(outKey);
    setOriginalStackedPreview(previewBuf);
    setStackedPreview(previewBuf);
    setOriginalFullDims(dims);
    setStackedFullDims(dims);
    setEditHistory([]);
    setRedoHistory([]);
    originalSkyMaskRef.current = skyMaskRef.current ? new Uint8Array(skyMaskRef.current) : null;
    originalSkyMaskDimsRef.current = skyMaskDimsRef.current ? { ...skyMaskDimsRef.current } : null;
    setStackedColorMeta(meta);

    return { opfsKey: outKey, preview: previewBuf, dims };
  }, [outputOpfsKey, stackedPreview, stackedFullDims, selectedFrame]);

  const handleExport = useCallback(async () => {
    try {
      const target = await ensureActiveTiffForTools();
      if (!target) return;
      const suffix = [
        settings.exportApplyBackgroundExtraction ? 'lp_removed' : '',
        settings.exportApplyStretch ? 'stretched' : '',
      ]
        .filter(Boolean)
        .join('_');
      const filename = suffix ? `stacked_${suffix}.tiff` : 'stacked_output.tiff';

      await exportStackedTiff(target.opfsKey, {
        suggestedName: filename,
        applyBackgroundExtraction: settings.exportApplyBackgroundExtraction,
        applyStretch: settings.exportApplyStretch,
        preview: target.preview,
      });
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Export failed');
    }
  }, [
    ensureActiveTiffForTools,
    settings.exportApplyBackgroundExtraction,
    settings.exportApplyStretch,
  ]);

  // Recompute Background Extraction preview in Web Worker whenever boxes or config change
  useEffect(() => {
    const srcPreview = bgSourcePreview ?? stackedPreview;
    if (!bgOpen || !srcPreview || !workerRef.current || bgBoxes.length === 0) return;
    let cancelled = false;

    const runPreview = async () => {
      try {
        const copy = new Float32Array(srcPreview.rgbFloat);
        const res = await workerRef.current!.computeBackgroundPreview(
          bgBoxes,
          3,
          {
            modelType: bgConfig.modelType,
            polyDegree: bgConfig.polyDegree,
            rbfSmoothing: bgConfig.rbfSmoothing,
            correctionMode: bgConfig.correctionMode,
          },
          Comlink.transfer(copy, [copy.buffer]),
          srcPreview.width,
          srcPreview.height,
          stackedColorMeta?.color
        );
        if (!cancelled) {
          setBgCorrectedPreview(res.correctedPreview);
          setBgModelPreview(res.modelPreview);
        }
      } catch {
        // Ignore transient preview errors
      }
    };
    runPreview();
    return () => {
      cancelled = true;
    };
  }, [
    bgOpen,
    bgSourcePreview,
    stackedPreview,
    bgBoxes,
    bgConfig.modelType,
    bgConfig.polyDegree,
    bgConfig.rbfSmoothing,
    bgConfig.correctionMode,
    stackedColorMeta,
  ]);

  const buildPreviewGroundExclusionMask = useCallback(
    (pw: number, ph: number) => {
      const mask = new Uint8Array(pw * ph);
      if (settings.freezeGround && skyMaskRef.current && skyMaskDimsRef.current) {
        const mw = skyMaskDimsRef.current.width;
        const mh = skyMaskDimsRef.current.height;
        const sm = skyMaskRef.current;
        for (let py = 0; py < ph; py++) {
          const sy = Math.min(mh - 1, Math.floor((py / ph) * mh));
          for (let px = 0; px < pw; px++) {
            const sx = Math.min(mw - 1, Math.floor((px / pw) * mw));
            if (sm[sy * mw + sx] <= 127) {
              mask[py * pw + px] = 1;
            }
          }
        }
      }
      return mask;
    },
    [settings.freezeGround]
  );

  const handleOpenBackgroundExtraction = useCallback(async () => {
    const target = await ensureActiveTiffForTools();
    if (!target) return;
    const mask = buildPreviewGroundExclusionMask(
      target.preview.width,
      target.preview.height
    );
    const grid = generateSampleGrid(
      target.preview.rgbFloat,
      target.preview.width,
      target.preview.height,
      3,
      bgConfig.samplesPerRow,
      bgConfig.boxSizePx,
      mask
    );
    setBgSourcePreview(target.preview);
    setBgMask(mask);
    setBgBoxes(grid);
    setBgOpen(true);
    setCropOpen(false);
    setViewMode('stacked');
  }, [
    ensureActiveTiffForTools,
    bgConfig.samplesPerRow,
    bgConfig.boxSizePx,
    buildPreviewGroundExclusionMask,
  ]);

  const handleRegenerateBgGrid = useCallback(() => {
    const srcPreview = bgSourcePreview ?? stackedPreview;
    if (!srcPreview) return;
    const grid = generateSampleGrid(
      srcPreview.rgbFloat,
      srcPreview.width,
      srcPreview.height,
      3,
      bgConfig.samplesPerRow,
      bgConfig.boxSizePx,
      bgMask ?? undefined
    );
    setBgBoxes(grid);
  }, [bgSourcePreview, stackedPreview, bgConfig.samplesPerRow, bgConfig.boxSizePx, bgMask]);

  const handleClickAddOrRemoveBgBox = useCallback(
    (nx: number, ny: number) => {
      const srcPreview = bgSourcePreview ?? stackedPreview;
      if (!srcPreview) return;
      const hitTolX = (bgConfig.boxSizePx * 0.65) / srcPreview.width;
      const hitTolY = (bgConfig.boxSizePx * 0.65) / srcPreview.height;

      setBgBoxes((prev) => {
        const hitIdx = prev.findIndex(
          (b) => Math.abs(b.nx - nx) <= hitTolX && Math.abs(b.ny - ny) <= hitTolY
        );
        if (hitIdx !== -1) {
          return prev.filter((_, idx) => idx !== hitIdx);
        }
        const m = measureSampleBox(
          srcPreview.rgbFloat,
          srcPreview.width,
          srcPreview.height,
          3,
          nx,
          ny,
          bgConfig.boxSizePx,
          bgMask ?? undefined
        );
        return [
          ...prev,
          {
            id: `user_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
            nx,
            ny,
            active: !m.isMasked && !m.isBorder,
            values: m.values,
            localMad: m.localMad,
          },
        ];
      });
    },
    [bgSourcePreview, stackedPreview, bgConfig.boxSizePx, bgMask]
  );

  const handleDragBgBox = useCallback(
    (boxId: string, nx: number, ny: number) => {
      const srcPreview = bgSourcePreview ?? stackedPreview;
      if (!srcPreview) return;
      const m = measureSampleBox(
        srcPreview.rgbFloat,
        srcPreview.width,
        srcPreview.height,
        3,
        nx,
        ny,
        bgConfig.boxSizePx,
        bgMask ?? undefined
      );
      setBgBoxes((prev) =>
        prev.map((b) =>
          b.id === boxId
            ? {
                ...b,
                nx,
                ny,
                active: !m.isMasked && !m.isBorder,
                rejectedReason: m.isMasked ? 'masked' : m.isBorder ? 'border' : undefined,
                values: m.values,
                localMad: m.localMad,
              }
            : b
        )
      );
    },
    [bgSourcePreview, stackedPreview, bgConfig.boxSizePx, bgMask]
  );

  const handlePaintBgMask = useCallback(
    (nx: number, ny: number) => {
      const srcPreview = bgSourcePreview ?? stackedPreview;
      if (!srcPreview || !bgMask) return;
      const w = srcPreview.width;
      const h = srcPreview.height;
      const cx = Math.round(nx * w);
      const cy = Math.round(ny * h);
      const r = bgBrushRadius;
      const r2 = r * r;

      const x0 = Math.max(0, cx - r);
      const x1 = Math.min(w - 1, cx + r);
      const y0 = Math.max(0, cy - r);
      const y1 = Math.min(h - 1, cy + r);

      const nextMask = new Uint8Array(bgMask);
      for (let y = y0; y <= y1; y++) {
        const dy = y - cy;
        for (let x = x0; x <= x1; x++) {
          const dx = x - cx;
          if (dx * dx + dy * dy <= r2) {
            nextMask[y * w + x] = 1;
          }
        }
      }
      setBgMask(nextMask);

      setBgBoxes((prev) =>
        prev.map((b) => {
          const bx = Math.round(b.nx * w);
          const by = Math.round(b.ny * h);
          if (nextMask[by * w + bx] > 0) {
            return { ...b, active: false, rejectedReason: 'masked' };
          }
          return b;
        })
      );
    },
    [bgSourcePreview, stackedPreview, bgMask, bgBrushRadius]
  );

  const handleApplyBackgroundExtraction = useCallback(async () => {
    if (!outputOpfsKey || !stackedPreview || !stackedFullDims || !workerRef.current) return;
    cancelRef.current = false;
    await workerRef.current.resetCancel();
    editSeqRef.current += 1;
    const outKey = `bg_extracted_${Date.now()}_${editSeqRef.current}.tiff`;
    const startedAt = performance.now();

    const maskMatchesDims =
      settings.freezeGround &&
      skyMaskRef.current &&
      skyMaskDimsRef.current &&
      skyMaskDimsRef.current.width === stackedFullDims.width &&
      skyMaskDimsRef.current.height === stackedFullDims.height;

    try {
      const res = await workerRef.current.applyBackgroundExtractionFullRes(
        outputOpfsKey,
        outKey,
        bgBoxes,
        {
          modelType: bgConfig.modelType,
          polyDegree: bgConfig.polyDegree,
          rbfSmoothing: bgConfig.rbfSmoothing,
          correctionMode: bgConfig.correctionMode,
        },
        Comlink.proxy((completedRows: number, totalRows: number, message: string) => {
          const elapsed = (performance.now() - startedAt) / 1000;
          const eta = completedRows > 0 ? (elapsed / completedRows) * (totalRows - completedRows) : null;
          setProgress({
            phase: 'stacking',
            current: completedRows,
            total: totalRows,
            message,
            etaSeconds: eta,
            startedAt,
          });
        }),
        maskMatchesDims
          ? { skyMask: skyMaskRef.current!, featherPx: settings.maskFeatherPx }
          : undefined
      );

      setEditHistory((prev) => [
        ...prev.slice(-19),
        {
          opfsKey: outputOpfsKey,
          preview: stackedPreview,
          dims: stackedFullDims,
          skyMask: skyMaskRef.current ? new Uint8Array(skyMaskRef.current) : null,
          skyMaskDims: skyMaskDimsRef.current ? { ...skyMaskDimsRef.current } : null,
        },
      ]);
      setRedoHistory([]);

      setOutputOpfsKey(res.outputOpfsKey);
      setStackedFullDims({ width: res.width, height: res.height });
      setStackedPreview({
        label: `Background Extracted (${res.width}×${res.height})`,
        width: res.preview.width,
        height: res.preview.height,
        rgbFloat: res.preview.rgbFloat,
      });
      setBgOpen(false);
      setBgSourcePreview(null);
      setProgress({
        phase: 'done',
        current: 1,
        total: 1,
        message: 'Background extraction applied',
        etaSeconds: null,
        startedAt: null,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Background extraction failed';
      if (msg === 'Cancelled') {
        setProgress({
          phase: 'cancelled',
          current: 0,
          total: 1,
          message: 'Background extraction cancelled',
          etaSeconds: null,
          startedAt: null,
        });
      } else {
        setErrorBanner(msg);
      }
    }
  }, [
    outputOpfsKey,
    stackedPreview,
    stackedFullDims,
    bgBoxes,
    bgConfig,
    settings.freezeGround,
    settings.maskFeatherPx,
  ]);

  const handleResetBackgroundExtraction = useCallback(() => {
    const srcPreview = bgSourcePreview ?? stackedPreview;
    if (!srcPreview) return;
    const mask = buildPreviewGroundExclusionMask(srcPreview.width, srcPreview.height);
    setBgMask(mask);
    setBgBoxes(
      generateSampleGrid(
        srcPreview.rgbFloat,
        srcPreview.width,
        srcPreview.height,
        3,
        bgConfig.samplesPerRow,
        bgConfig.boxSizePx,
        mask
      )
    );
  }, [
    bgSourcePreview,
    stackedPreview,
    buildPreviewGroundExclusionMask,
    bgConfig.samplesPerRow,
    bgConfig.boxSizePx,
  ]);

  const handleOpenCrop = useCallback(async () => {
    const target = await ensureActiveTiffForTools();
    if (!target) return;
    setBgOpen(false);
    setCropAspect('free');
    setCropRotationDeg(0);
    setCropRect({ nx: 0.05, ny: 0.05, nw: 0.9, nh: 0.9 });
    setCropOpen(true);
    setViewMode('stacked');
  }, [ensureActiveTiffForTools]);

  const handleChangeCropAspect = useCallback(
    (preset: CropAspectPreset) => {
      setCropAspect(preset);
      if (preset === 'free' || !stackedFullDims) return;
      const [aw, ah] = preset.split(':').map(Number);
      const targetRatio = (aw / ah) * (stackedFullDims.height / stackedFullDims.width);
      setCropRect((prev) => {
        let nw = prev.nw;
        let nh = nw / targetRatio;
        if (prev.ny + nh > 1) {
          nh = 1 - prev.ny;
          nw = nh * targetRatio;
        }
        return { ...prev, nw, nh };
      });
    },
    [stackedFullDims]
  );

  const handleApplyCrop = useCallback(async () => {
    if (!outputOpfsKey || !stackedPreview || !stackedFullDims || !workerRef.current) return;
    cancelRef.current = false;
    await workerRef.current.resetCancel();
    editSeqRef.current += 1;
    const outKey = `cropped_${Date.now()}_${editSeqRef.current}.tiff`;
    const startedAt = performance.now();

    const rectPx = {
      x: Math.round(cropRect.nx * stackedFullDims.width),
      y: Math.round(cropRect.ny * stackedFullDims.height),
      width: Math.max(1, Math.round(cropRect.nw * stackedFullDims.width)),
      height: Math.max(1, Math.round(cropRect.nh * stackedFullDims.height)),
    };

    try {
      const res = await workerRef.current.cropTiffFullRes(
        outputOpfsKey,
        outKey,
        rectPx,
        Comlink.proxy((completedRows: number, totalRows: number, message: string) => {
          const elapsed = (performance.now() - startedAt) / 1000;
          const eta = completedRows > 0 ? (elapsed / completedRows) * (totalRows - completedRows) : null;
          setProgress({
            phase: 'stacking',
            current: completedRows,
            total: totalRows,
            message,
            etaSeconds: eta,
            startedAt,
          });
        }),
        cropRotationDeg
      );

      setEditHistory((prev) => [
        ...prev.slice(-19),
        {
          opfsKey: outputOpfsKey,
          preview: stackedPreview,
          dims: stackedFullDims,
          skyMask: skyMaskRef.current ? new Uint8Array(skyMaskRef.current) : null,
          skyMaskDims: skyMaskDimsRef.current ? { ...skyMaskDimsRef.current } : null,
        },
      ]);
      setRedoHistory([]);

      // Apply the exact same crop/rotation to the sky mask, once
      if (
        skyMaskRef.current &&
        skyMaskDimsRef.current &&
        skyMaskDimsRef.current.width === stackedFullDims.width &&
        skyMaskDimsRef.current.height === stackedFullDims.height
      ) {
        const croppedMask = cropSkyMask(
          skyMaskRef.current,
          skyMaskDimsRef.current.width,
          skyMaskDimsRef.current.height,
          rectPx,
          cropRotationDeg
        );
        skyMaskRef.current = croppedMask.mask;
        skyMaskDimsRef.current = { width: croppedMask.width, height: croppedMask.height };
        setSkyMaskVersion((v) => v + 1);
      }

      setOutputOpfsKey(res.outputOpfsKey);
      setStackedFullDims({ width: res.width, height: res.height });
      setStackedPreview({
        label: `Cropped (${res.width}×${res.height})`,
        width: res.preview.width,
        height: res.preview.height,
        rgbFloat: res.preview.rgbFloat,
      });
      setCropOpen(false);
      setProgress({
        phase: 'done',
        current: 1,
        total: 1,
        message: `Cropped to ${res.width}×${res.height}`,
        etaSeconds: null,
        startedAt: null,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Crop failed';
      if (msg === 'Cancelled') {
        setProgress({
          phase: 'cancelled',
          current: 0,
          total: 1,
          message: 'Crop cancelled',
          etaSeconds: null,
          startedAt: null,
        });
      } else {
        setErrorBanner(msg);
      }
    }
  }, [outputOpfsKey, stackedPreview, stackedFullDims, cropRect, cropRotationDeg]);

  const handleResetCrop = useCallback(() => {
    setCropAspect('free');
    setCropRotationDeg(0);
    setCropRect({ nx: 0.05, ny: 0.05, nw: 0.9, nh: 0.9 });
  }, []);

  const framePreview: PreviewBuffer | null =
    selectedFrame?.preview && selectedFrame.metadata
      ? {
          label: `${selectedFrame.name} (${selectedFrame.metadata.width}×${selectedFrame.metadata.height})`,
          width: selectedFrame.preview.width,
          height: selectedFrame.preview.height,
          rgbFloat: selectedFrame.preview.rgbFloat,
        }
      : null;

  const canStack = frames.filter((f) => f.included && f.status === 'ready').length >= 2;

  const handleUndoEdit = useCallback(() => {
    if (editHistory.length === 0 || !outputOpfsKey || !stackedPreview || !stackedFullDims) return;
    const last = editHistory[editHistory.length - 1];
    const currentSnapshot = {
      opfsKey: outputOpfsKey,
      preview: stackedPreview,
      dims: stackedFullDims,
      skyMask: skyMaskRef.current ? new Uint8Array(skyMaskRef.current) : null,
      skyMaskDims: skyMaskDimsRef.current ? { ...skyMaskDimsRef.current } : null,
    };
    setRedoHistory((prev) => [...prev.slice(-19), currentSnapshot]);
    setEditHistory((prev) => prev.slice(0, -1));
    setOutputOpfsKey(last.opfsKey);
    setStackedPreview(last.preview);
    setStackedFullDims(last.dims);
    skyMaskRef.current = last.skyMask ? new Uint8Array(last.skyMask) : null;
    skyMaskDimsRef.current = last.skyMaskDims ? { ...last.skyMaskDims } : null;
    setSkyMaskVersion((v) => v + 1);
    setBgOpen(false);
    setBgSourcePreview(null);
    setCropOpen(false);
    setViewMode('stacked');
  }, [editHistory, outputOpfsKey, stackedPreview, stackedFullDims]);

  const handleRedoEdit = useCallback(() => {
    if (redoHistory.length === 0 || !outputOpfsKey || !stackedPreview || !stackedFullDims) return;
    const next = redoHistory[redoHistory.length - 1];
    const currentSnapshot = {
      opfsKey: outputOpfsKey,
      preview: stackedPreview,
      dims: stackedFullDims,
      skyMask: skyMaskRef.current ? new Uint8Array(skyMaskRef.current) : null,
      skyMaskDims: skyMaskDimsRef.current ? { ...skyMaskDimsRef.current } : null,
    };
    setEditHistory((prev) => [...prev.slice(-19), currentSnapshot]);
    setRedoHistory((prev) => prev.slice(0, -1));
    setOutputOpfsKey(next.opfsKey);
    setStackedPreview(next.preview);
    setStackedFullDims(next.dims);
    skyMaskRef.current = next.skyMask ? new Uint8Array(next.skyMask) : null;
    skyMaskDimsRef.current = next.skyMaskDims ? { ...next.skyMaskDims } : null;
    setSkyMaskVersion((v) => v + 1);
    setBgOpen(false);
    setBgSourcePreview(null);
    setCropOpen(false);
    setViewMode('stacked');
  }, [redoHistory, outputOpfsKey, stackedPreview, stackedFullDims]);

  const handleResetToOriginal = useCallback(() => {
    if (!originalOutputOpfsKey || !originalStackedPreview || !originalFullDims) return;
    if (outputOpfsKey && stackedPreview && stackedFullDims && outputOpfsKey !== originalOutputOpfsKey) {
      setEditHistory((prev) => [
        ...prev.slice(-19),
        {
          opfsKey: outputOpfsKey,
          preview: stackedPreview,
          dims: stackedFullDims,
          skyMask: skyMaskRef.current ? new Uint8Array(skyMaskRef.current) : null,
          skyMaskDims: skyMaskDimsRef.current ? { ...skyMaskDimsRef.current } : null,
        },
      ]);
      setRedoHistory([]);
    }
    setOutputOpfsKey(originalOutputOpfsKey);
    setStackedPreview(originalStackedPreview);
    setStackedFullDims(originalFullDims);
    skyMaskRef.current = originalSkyMaskRef.current ? new Uint8Array(originalSkyMaskRef.current) : null;
    skyMaskDimsRef.current = originalSkyMaskDimsRef.current ? { ...originalSkyMaskDimsRef.current } : null;
    setSkyMaskVersion((v) => v + 1);
    setBgOpen(false);
    setBgSourcePreview(null);
    setCropOpen(false);
    setViewMode('stacked');
  }, [
    originalOutputOpfsKey,
    originalStackedPreview,
    originalFullDims,
    outputOpfsKey,
    stackedPreview,
    stackedFullDims,
  ]);

  // Global keyboard shortcuts ([ left panel, ] right panel, Ctrl/Cmd+E export, Ctrl/Cmd+Z undo, Ctrl/Cmd+Shift+Z / Y redo)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLTextAreaElement
      ) {
        return;
      }
      if (e.key === '[') {
        setLeftOpen((v) => !v);
      } else if (e.key === ']') {
        setRightOpen((v) => !v);
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'e') {
        e.preventDefault();
        if (hasEditableImage && !isBusy) handleExport();
      } else if (
        (e.metaKey || e.ctrlKey) &&
        ((e.key.toLowerCase() === 'z' && e.shiftKey) || e.key.toLowerCase() === 'y')
      ) {
        if (redoHistory.length > 0 && !isBusy) {
          e.preventDefault();
          handleRedoEdit();
        }
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z' && !e.shiftKey) {
        if (editHistory.length > 0 && !isBusy) {
          e.preventDefault();
          handleUndoEdit();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    hasEditableImage,
    isBusy,
    handleExport,
    editHistory.length,
    redoHistory.length,
    handleUndoEdit,
    handleRedoEdit,
  ]);

  const startResize = (side: 'left' | 'right') => (e: PointerEvent<HTMLDivElement>) => {
    resizeRef.current = {
      side,
      startX: e.clientX,
      startW: side === 'left' ? leftWidth : rightWidth,
    };
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const onResizeMove = (e: PointerEvent<HTMLDivElement>) => {
    if (!resizeRef.current) return;
    const dx = e.clientX - resizeRef.current.startX;
    if (resizeRef.current.side === 'left') {
      setLeftWidth(Math.max(220, Math.min(420, resizeRef.current.startW + dx)));
    } else {
      setRightWidth(Math.max(240, Math.min(420, resizeRef.current.startW - dx)));
    }
  };

  const endResize = () => {
    resizeRef.current = null;
  };

  return (
    <div className="app-shell">
      <div className="toolbar-wrap">
        <header className="toolbar">
          <div className="toolbar-left">
            {activePage === 'studio' && !leftOpen && (
              <button
                type="button"
                className="btn btn-icon desktop-only"
                title="Expand Frames panel ([)"
                onClick={() => setLeftOpen(true)}
              >
                <PanelLeftOpen size={15} strokeWidth={1.6} />
              </button>
            )}
            <button
              type="button"
              className="toolbar-brand-btn"
              title={activePage === 'contact' ? `Back to ${APP_NAME}` : APP_NAME}
              onClick={() => {
                if (activePage === 'contact') navigateToPage('studio');
              }}
            >
              <img
                src="/favicon.svg"
                alt={APP_NAME}
                style={{ width: 24, height: 24, borderRadius: 7, display: 'block' }}
              />
              <span className="app-title">{APP_NAME}</span>
            </button>
          </div>

          {activePage === 'contact' && (
            <div className="flow-stepper" aria-label="Contact section">
              <span className="flow-step active">Contact &amp; Support</span>
            </div>
          )}

          <div className="toolbar-actions">
            {activePage === 'studio' ? (
              <>
                <button
                  type="button"
                  className="btn btn-icon"
                  disabled={editHistory.length === 0 || isBusy}
                  title="Undo last edit (Ctrl/Cmd+Z)"
                  onClick={handleUndoEdit}
                >
                  <Undo2 size={15} strokeWidth={1.6} />
                </button>

                <button
                  type="button"
                  className="btn btn-icon"
                  disabled={redoHistory.length === 0 || isBusy}
                  title="Redo edit (Ctrl/Cmd+Shift+Z)"
                  onClick={handleRedoEdit}
                >
                  <Redo2 size={15} strokeWidth={1.6} />
                </button>

                <button
                  type="button"
                  className="btn btn-icon"
                  disabled={
                    !originalOutputOpfsKey ||
                    outputOpfsKey === originalOutputOpfsKey ||
                    isBusy
                  }
                  title="Reset to original stack"
                  onClick={handleResetToOriginal}
                >
                  <RotateCcw size={14} strokeWidth={1.6} />
                </button>

                <button
                  type="button"
                  className="btn desktop-only"
                  disabled={isBusy}
                  title="Grant read/write permission to a folder on any drive for cache & output"
                  onClick={handleGrantFolderAccess}
                >
                  <FolderOpen size={14} strokeWidth={1.5} />
                  <span>
                    {cacheFolderName ? `Cache: ${cacheFolderName}` : 'Cache Folder'}
                  </span>
                </button>

                <button
                  type="button"
                  className="btn btn-contact-nav"
                  title="Contact, Report a Bug, Share an Idea, or Donate"
                  onClick={() => navigateToPage('contact')}
                >
                  <Mail size={14} strokeWidth={1.6} />
                  <span>Contact</span>
                </button>
              </>
            ) : (
              <button
                type="button"
                className="btn btn-contact-nav active"
                title={`Return to ${APP_NAME} workspace`}
                onClick={() => navigateToPage('studio')}
              >
                <ArrowLeft size={14} strokeWidth={1.7} />
                <span>Back to App</span>
              </button>
            )}

            <button
              type="button"
              className="btn btn-icon"
              title={theme === 'dark' ? 'Switch to Light Mode' : 'Switch to Dark Mode'}
              onClick={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
            >
              {theme === 'dark' ? (
                <Sun size={15} strokeWidth={1.5} />
              ) : (
                <Moon size={15} strokeWidth={1.5} />
              )}
            </button>

            {activePage === 'studio' && !rightOpen && (
              <button
                type="button"
                className="btn btn-icon desktop-only"
                title="Expand Settings panel (])"
                onClick={() => setRightOpen(true)}
              >
                <PanelRightOpen size={15} strokeWidth={1.6} />
              </button>
            )}
          </div>
        </header>
      </div>

      {activePage === 'contact' ? (
        <ContactPage />
      ) : (
        <>
          {errorBanner && (
        <div className="banner-error" role="alert">
          <span>{errorBanner}</span>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
            {errorBanner.includes('Grant Folder Access') && (
              <button
                type="button"
                className="btn"
                style={{ height: 24, padding: '0 10px', fontSize: 11 }}
                onClick={handleGrantFolderAccess}
              >
                Grant Folder Access
              </button>
            )}
            <button
              type="button"
              className="btn"
              style={{ height: 24, padding: '0 8px', fontSize: 11 }}
              onClick={() => setErrorBanner(null)}
            >
              Dismiss
            </button>
          </div>
        </div>
      )}

      <main className="workspace">
        <AnimatePresence initial={false}>
          {leftOpen && (
            <motion.div
              key="left-panel"
              className="side-column desktop-only"
              initial={{ opacity: 0, x: -16 }}
              animate={{ opacity: 1, x: 0 }}
              exit={{ opacity: 0, x: -16 }}
              transition={SPRING_GENTLE}
              style={{ width: leftWidth }}
            >
              <FrameSidebar
                frames={frames}
                selectedFrameId={selectedFrameId}
                isBusy={isBusy}
                biasFiles={biasFiles}
                darkFiles={darkFiles}
                flatFiles={flatFiles}
                onAddFiles={handleAddFiles}
                onAddCalibrationFiles={handleAddCalibrationFiles}
                onClearCalibrationFiles={handleClearCalibrationFiles}
                onSelectFrame={(id) => {
                  setSelectedFrameId(id);
                  setViewMode('frame');
                }}
                onToggleInclude={handleToggleInclude}
                onSetReference={handleSetReference}
                onRemoveFrame={handleRemoveFrame}
                onClearAll={handleClearAll}
                onClose={() => setLeftOpen(false)}
              />
            </motion.div>
          )}
        </AnimatePresence>

        {leftOpen && (
          <div
            className="resize-handle desktop-only"
            title="Drag to resize Frames panel"
            onPointerDown={startResize('left')}
            onPointerMove={onResizeMove}
            onPointerUp={endResize}
          />
        )}

        <PreviewCanvas
          framePreview={framePreview}
          stackedPreview={bgOpen && bgSourcePreview ? bgSourcePreview : stackedPreview}
          skyLayerPreview={skyLayerPreview}
          groundLayerPreview={groundLayerPreview}
          stackedLayerView={stackedLayerView}
          onChangeStackedLayerView={setStackedLayerView}
          viewMode={viewMode}
          autoStretch={settings.autoStretch}
          stretchIntensity={settings.stretchIntensity}
          removeLightPollution={settings.removeLightPollution}
          skyMaskOverlay={
            settings.freezeGround && skyMaskRef.current && skyMaskDimsRef.current
              ? {
                  active: true,
                  showMask: showMaskOverlay,
                  tool: maskTool,
                  mask: skyMaskRef.current,
                  maskWidth: skyMaskDimsRef.current.width,
                  maskHeight: skyMaskDimsRef.current.height,
                  maskVersion: skyMaskVersion,
                  onBeginStroke: handleBeginMaskStroke,
                  onPaintMask: handlePaintSkyMask,
                  onApplyHorizonLine: handleApplyHorizonLine,
                }
              : undefined
          }
          bgOverlay={
            bgOpen
              ? {
                  active: true,
                  toolMode: bgToolMode,
                  viewMode: bgViewMode,
                  boxSizePx: bgConfig.boxSizePx,
                  brushRadius: bgBrushRadius,
                  boxes: bgBoxes,
                  mask: bgMask,
                  correctedRgb: bgCorrectedPreview,
                  modelRgb: bgModelPreview,
                  onClickAddOrRemoveBox: handleClickAddOrRemoveBgBox,
                  onDragBox: handleDragBgBox,
                  onPaintMask: handlePaintBgMask,
                }
              : undefined
          }
          cropOverlay={
            cropOpen
              ? {
                  active: true,
                  rect: cropRect,
                  aspectPreset: cropAspect,
                  rotationDeg: cropRotationDeg,
                  onChangeRect: setCropRect,
                }
              : undefined
          }
          progress={progress}
          onChangeViewMode={setViewMode}
          onCancel={handleCancel}
        />

        {rightOpen && (
          <div
            className="resize-handle desktop-only"
            title="Drag to resize Settings panel"
            onPointerDown={startResize('right')}
            onPointerMove={onResizeMove}
            onPointerUp={endResize}
          />
        )}

        <AnimatePresence initial={false}>
          {rightOpen && (
            <motion.div
              key="right-panel"
              className="side-column desktop-only"
              initial={{ opacity: 0, x: 16 }}
              animate={{ opacity: 1, x: 0 }}
              exit={{ opacity: 0, x: 16 }}
              transition={SPRING_GENTLE}
              style={{ width: rightWidth }}
            >
              {bgOpen ? (
            <BackgroundExtractionPanel
              config={bgConfig}
              toolMode={bgToolMode}
              viewMode={bgViewMode}
              brushRadius={bgBrushRadius}
              activeSampleCount={bgBoxes.filter((b) => b.active).length}
              totalSampleCount={bgBoxes.length}
              isBusy={isBusy}
              onChangeConfig={(patch) => setBgConfig((prev) => ({ ...prev, ...patch }))}
              onChangeToolMode={setBgToolMode}
              onChangeViewMode={setBgViewMode}
              onChangeBrushRadius={setBgBrushRadius}
              onRegenerateGrid={handleRegenerateBgGrid}
              onClearMask={() => {
                const src = bgSourcePreview ?? stackedPreview;
                if (!src) return;
                const cleared = new Uint8Array(src.width * src.height);
                setBgMask(cleared);
                setBgBoxes((prev) =>
                  prev.map((b) => (b.rejectedReason === 'masked' ? { ...b, active: true, rejectedReason: undefined } : b))
                );
              }}
              onApply={handleApplyBackgroundExtraction}
              onReset={handleResetBackgroundExtraction}
              onCancel={() => {
                if (isBusy) handleCancel();
                else {
                  setBgOpen(false);
                  setBgSourcePreview(null);
                }
              }}
            />
          ) : cropOpen && stackedFullDims ? (
            <CropPanel
              imageWidth={stackedFullDims.width}
              imageHeight={stackedFullDims.height}
              cropRect={cropRect}
              aspectPreset={cropAspect}
              rotationDeg={cropRotationDeg}
              isBusy={isBusy}
              onChangeAspect={handleChangeCropAspect}
              onChangeRotation={setCropRotationDeg}
              onApply={handleApplyCrop}
              onReset={handleResetCrop}
              onCancel={() => {
                if (isBusy) handleCancel();
                else setCropOpen(false);
              }}
            />
          ) : (
            <SettingsPanel
              settings={settings}
              canStack={canStack}
              isBusy={isBusy}
              hasStackedResult={hasEditableImage}
              readyFrameCount={frames.filter((f) => f.status === 'ready').length}
              includedFrameCount={frames.filter((f) => f.status === 'ready' && f.included).length}
              badFrameCount={frames.filter((f) => f.quality?.flag === 'bad').length}
              checkFrameCount={frames.filter((f) => f.quality?.flag === 'check').length}
              maskTool={maskTool}
              maskBrushSize={maskBrushSize}
              showMaskOverlay={showMaskOverlay}
              canUndoMask={skyMaskUndoRef.current.length > 0}
              onChangeMaskTool={setMaskTool}
              onChangeMaskBrushSize={setMaskBrushSize}
              onToggleShowMaskOverlay={() => setShowMaskOverlay((v) => !v)}
              onInvertMask={handleInvertMask}
              onUndoMask={handleUndoMask}
              onUpdateSettings={(patch) => setSettings((prev) => ({ ...prev, ...patch }))}
              onAnalyzeQuality={handleAnalyzeQuality}
              onOpenBackgroundExtraction={handleOpenBackgroundExtraction}
              onOpenCrop={handleOpenCrop}
              onExport={handleExport}
              onStartStack={handleStartStack}
              onClose={() => setRightOpen(false)}
              appVersion={appVersion}
              showUpdateCheck={nativeApp}
              isCheckingUpdates={isCheckingUpdates}
              updateCheckMessage={updateCheckMessage}
              onCheckForUpdates={handleCheckForUpdates}
            />
          )}
            </motion.div>
          )}
        </AnimatePresence>

        <div className="mobile-docked-panel mobile-only">
          {mobileTab === 'frames' && (
            <FrameSidebar
              frames={frames}
              selectedFrameId={selectedFrameId}
              isBusy={isBusy}
              biasFiles={biasFiles}
              darkFiles={darkFiles}
              flatFiles={flatFiles}
              onAddFiles={handleAddFiles}
              onAddCalibrationFiles={handleAddCalibrationFiles}
              onClearCalibrationFiles={handleClearCalibrationFiles}
              onSelectFrame={(id) => {
                setSelectedFrameId(id);
                setViewMode('frame');
              }}
              onToggleInclude={handleToggleInclude}
              onSetReference={handleSetReference}
              onRemoveFrame={handleRemoveFrame}
              onClearAll={handleClearAll}
            />
          )}

          {mobileTab === 'settings' && (
            <SettingsPanel
              settings={settings}
              canStack={canStack}
              isBusy={isBusy}
              hasStackedResult={hasEditableImage}
              readyFrameCount={frames.filter((f) => f.status === 'ready').length}
              includedFrameCount={frames.filter((f) => f.status === 'ready' && f.included).length}
              badFrameCount={frames.filter((f) => f.quality?.flag === 'bad').length}
              checkFrameCount={frames.filter((f) => f.quality?.flag === 'check').length}
              maskTool={maskTool}
              maskBrushSize={maskBrushSize}
              showMaskOverlay={showMaskOverlay}
              canUndoMask={skyMaskUndoRef.current.length > 0}
              onChangeMaskTool={setMaskTool}
              onChangeMaskBrushSize={setMaskBrushSize}
              onToggleShowMaskOverlay={() => setShowMaskOverlay((v) => !v)}
              onInvertMask={handleInvertMask}
              onUndoMask={handleUndoMask}
              onUpdateSettings={(patch) => setSettings((prev) => ({ ...prev, ...patch }))}
              onAnalyzeQuality={handleAnalyzeQuality}
              onOpenBackgroundExtraction={() => {
                handleOpenBackgroundExtraction();
                setMobileTab('bg');
              }}
              onOpenCrop={() => {
                handleOpenCrop();
                setMobileTab('crop');
              }}
              onExport={handleExport}
              onStartStack={handleStartStack}
              appVersion={appVersion}
              showUpdateCheck={nativeApp}
              isCheckingUpdates={isCheckingUpdates}
              updateCheckMessage={updateCheckMessage}
              onCheckForUpdates={handleCheckForUpdates}
            />
          )}

          {mobileTab === 'bg' && bgOpen && (
            <BackgroundExtractionPanel
              config={bgConfig}
              toolMode={bgToolMode}
              viewMode={bgViewMode}
              brushRadius={bgBrushRadius}
              activeSampleCount={bgBoxes.filter((b) => b.active).length}
              totalSampleCount={bgBoxes.length}
              isBusy={isBusy}
              onChangeConfig={(patch) => setBgConfig((prev) => ({ ...prev, ...patch }))}
              onChangeToolMode={setBgToolMode}
              onChangeViewMode={setBgViewMode}
              onChangeBrushRadius={setBgBrushRadius}
              onRegenerateGrid={handleRegenerateBgGrid}
              onClearMask={() => {
                const src = bgSourcePreview ?? stackedPreview;
                if (!src) return;
                const cleared = new Uint8Array(src.width * src.height);
                setBgMask(cleared);
                setBgBoxes((prev) =>
                  prev.map((b) =>
                    b.rejectedReason === 'masked'
                      ? { ...b, active: true, rejectedReason: undefined }
                      : b
                  )
                );
              }}
              onApply={() => {
                handleApplyBackgroundExtraction();
                setMobileTab('settings');
              }}
              onReset={handleResetBackgroundExtraction}
              onCancel={() => {
                if (isBusy) handleCancel();
                else {
                  setBgOpen(false);
                  setBgSourcePreview(null);
                }
                setMobileTab('settings');
              }}
            />
          )}

          {mobileTab === 'crop' && cropOpen && stackedFullDims && (
            <CropPanel
              imageWidth={stackedFullDims.width}
              imageHeight={stackedFullDims.height}
              cropRect={cropRect}
              aspectPreset={cropAspect}
              rotationDeg={cropRotationDeg}
              isBusy={isBusy}
              onChangeAspect={handleChangeCropAspect}
              onChangeRotation={setCropRotationDeg}
              onApply={() => {
                handleApplyCrop();
                setMobileTab('settings');
              }}
              onReset={handleResetCrop}
              onCancel={() => {
                if (isBusy) handleCancel();
                else setCropOpen(false);
                setMobileTab('settings');
              }}
            />
          )}

          {mobileTab === 'export' && (
            <aside className="panel panel-animate" aria-label="Export">
              <div className="panel-header">
                <span className="panel-title">Export 16-bit TIFF</span>
              </div>
              <div className="panel-body">
                <LiquidToggle
                  label="Remove Light Pollution"
                  checked={settings.exportApplyBackgroundExtraction}
                  disabled={isBusy}
                  onChange={(v) =>
                    setSettings((p) => ({
                      ...p,
                      exportApplyBackgroundExtraction: v,
                    }))
                  }
                />
                <LiquidToggle
                  label="Apply Auto-Stretch"
                  checked={settings.exportApplyStretch}
                  disabled={isBusy}
                  onChange={(v) =>
                    setSettings((p) => ({ ...p, exportApplyStretch: v }))
                  }
                />
                <button
                  type="button"
                  className="btn btn-primary"
                  style={{ marginTop: 16 }}
                  disabled={!hasEditableImage || isBusy}
                  onClick={handleExport}
                >
                  Export 16-bit TIFF
                </button>
              </div>
            </aside>
          )}
        </div>
      </main>

      <MobileBottomNav
        activeTab={mobileTab}
        hasEditableImage={hasEditableImage}
        isBusy={isBusy}
        frameCount={frames.length}
        onSelectTab={async (tab) => {
          if (tab === 'bg') {
            await handleOpenBackgroundExtraction();
            setMobileTab('bg');
            return;
          }
          if (tab === 'crop') {
            await handleOpenCrop();
            setMobileTab('crop');
            return;
          }
          if (bgOpen) setBgOpen(false);
          if (cropOpen) setCropOpen(false);
          setMobileTab(tab);
        }}
      />
        </>
      )}

      {nativeApp && (
        <UpdateModal
          release={availableUpdate}
          currentVersion={appVersion}
          onUpdate={handleUpdateNow}
          onLater={handleUpdateLater}
        />
      )}
    </div>
  );
}

export default App;
