import React, { useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { Maximize2, X, ZoomIn, ZoomOut } from 'lucide-react';
import type { SampleBox } from '../core/astro/background';
import { computeAutoStretchParams, renderPreviewRgba } from '../core/astro/stretch';
import type { ProgressState } from '../types/stacking';
import type { BgToolMode, BgViewMode } from './BackgroundExtractionPanel';
import type { CropAspectPreset, NormalizedCropRect } from './CropPanel';
import { HistogramOverlay } from './HistogramOverlay';
import { SegmentedControl, SPRING_GENTLE } from './LiquidUI';
import type { FreezeMaskTool } from './SettingsPanel';

export interface PreviewBuffer {
  label: string;
  width: number;
  height: number;
  rgbFloat: Float32Array;
}

export interface BgOverlayState {
  active: boolean;
  toolMode: BgToolMode;
  viewMode: BgViewMode;
  boxSizePx: number;
  brushRadius: number;
  boxes: SampleBox[];
  mask: Uint8Array | null;
  correctedRgb: Float32Array | null;
  modelRgb: Float32Array | null;
  onClickAddOrRemoveBox: (nx: number, ny: number) => void;
  onDragBox: (boxId: string, nx: number, ny: number) => void;
  onPaintMask: (nx: number, ny: number) => void;
}

export interface CropOverlayState {
  active: boolean;
  rect: NormalizedCropRect;
  aspectPreset: CropAspectPreset;
  rotationDeg: number;
  onChangeRect: (rect: NormalizedCropRect) => void;
}

export interface SkyMaskOverlayState {
  active: boolean;
  showMask: boolean;
  tool: FreezeMaskTool;
  mask: Uint8Array | null;
  maskWidth: number;
  maskHeight: number;
  maskVersion: number;
  onBeginStroke: () => void;
  onPaintMask: (nx: number, ny: number) => void;
  onApplyHorizonLine: (x1: number, y1: number, x2: number, y2: number) => void;
}

export type StackedLayerView = 'blended' | 'sky' | 'ground';

interface PreviewCanvasProps {
  framePreview: PreviewBuffer | null;
  stackedPreview: PreviewBuffer | null;
  skyLayerPreview?: PreviewBuffer | null;
  groundLayerPreview?: PreviewBuffer | null;
  stackedLayerView?: StackedLayerView;
  onChangeStackedLayerView?: (v: StackedLayerView) => void;
  viewMode: 'frame' | 'stacked';
  autoStretch: boolean;
  stretchIntensity: number;
  removeLightPollution: boolean;
  bgOverlay?: BgOverlayState;
  cropOverlay?: CropOverlayState;
  skyMaskOverlay?: SkyMaskOverlayState;
  progress: ProgressState;
  onChangeViewMode: (mode: 'frame' | 'stacked') => void;
  onCancel: () => void;
}

function formatEta(seconds: number | null): string {
  if (seconds === null || !Number.isFinite(seconds) || seconds < 0) return '';
  if (seconds < 60) return `~${Math.ceil(seconds)}s left`;
  const mins = Math.floor(seconds / 60);
  const secs = Math.ceil(seconds % 60);
  return `~${mins}m ${secs}s left`;
}

export const PreviewCanvas: React.FC<PreviewCanvasProps> = ({
  framePreview,
  stackedPreview,
  skyLayerPreview,
  groundLayerPreview,
  stackedLayerView = 'blended',
  onChangeStackedLayerView,
  viewMode,
  autoStretch,
  stretchIntensity,
  removeLightPollution,
  bgOverlay,
  cropOverlay,
  skyMaskOverlay,
  progress,
  onChangeViewMode,
  onCancel,
}) => {
  const [canvasEl, setCanvasEl] = useState<HTMLCanvasElement | null>(null);
  const [overlayEl, setOverlayEl] = useState<HTMLCanvasElement | null>(null);
  const [renderedRgba, setRenderedRgba] = useState<Uint8ClampedArray | null>(null);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [splitPos, setSplitPos] = useState(0.5);

  const activePointersRef = useRef<Map<number, { x: number; y: number }>>(new Map());
  const pinchStartRef = useRef<{
    dist: number;
    midX: number;
    midY: number;
    zoom: number;
    panX: number;
    panY: number;
  } | null>(null);
  const singlePanRef = useRef<{ x: number; y: number; panX: number; panY: number } | null>(null);
  const [horizonLineDraft, setHorizonLineDraft] = useState<{
    x1: number;
    y1: number;
    x2: number;
    y2: number;
  } | null>(null);

  const dragStateRef = useRef<{
    type: 'split' | 'box' | 'brush' | 'crop-move' | 'crop-handle' | 'sky-brush' | 'sky-horizon' | null;
    boxId?: string;
    moved?: boolean;
    handle?: string;
    startNx?: number;
    startNy?: number;
    startRect?: NormalizedCropRect;
  }>({ type: null });

  const resolvedStackedBuffer =
    viewMode === 'stacked'
      ? stackedLayerView === 'sky' && skyLayerPreview
        ? skyLayerPreview
        : stackedLayerView === 'ground' && groundLayerPreview
        ? groundLayerPreview
        : stackedPreview
      : null;

  const activeBuffer =
    viewMode === 'stacked' && resolvedStackedBuffer ? resolvedStackedBuffer : framePreview;

  // Keep the same auto-stretch values for Before and After in Background Extraction
  const sharedStretchParams = useMemo(() => {
    if (!activeBuffer || !autoStretch) return null;
    return computeAutoStretchParams(
      activeBuffer.rgbFloat,
      activeBuffer.width,
      activeBuffer.height,
      stretchIntensity
    );
  }, [activeBuffer, autoStretch, stretchIntensity]);

  // Render main image canvas
  useEffect(() => {
    const canvas = canvasEl;
    if (!canvas || !activeBuffer) return;

    const w = activeBuffer.width;
    const h = activeBuffer.height;
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    if (bgOverlay?.active && viewMode === 'stacked') {
      if (bgOverlay.viewMode === 'model' && bgOverlay.modelRgb) {
        const modelRgba = renderPreviewRgba(
          bgOverlay.modelRgb,
          w,
          h,
          autoStretch,
          false,
          null,
          stretchIntensity
        );
        ctx.putImageData(new ImageData(new Uint8ClampedArray(modelRgba), w, h), 0, 0);
        setRenderedRgba(modelRgba);
        return;
      }

      const beforeRgba = renderPreviewRgba(
        activeBuffer.rgbFloat,
        w,
        h,
        autoStretch,
        false,
        sharedStretchParams
      );

      if (bgOverlay.viewMode === 'before' || !bgOverlay.correctedRgb) {
        ctx.putImageData(new ImageData(new Uint8ClampedArray(beforeRgba), w, h), 0, 0);
        setRenderedRgba(beforeRgba);
        return;
      }

      const afterRgba = renderPreviewRgba(
        bgOverlay.correctedRgb,
        w,
        h,
        autoStretch,
        false,
        sharedStretchParams
      );

      if (bgOverlay.viewMode === 'after') {
        ctx.putImageData(new ImageData(new Uint8ClampedArray(afterRgba), w, h), 0, 0);
        setRenderedRgba(afterRgba);
        return;
      }

      // Split view: left = Before, right = After
      const splitX = Math.round(splitPos * w);
      const merged = new Uint8ClampedArray(beforeRgba.length);
      for (let y = 0; y < h; y++) {
        const rowOff = y * w * 4;
        const splitOff = rowOff + splitX * 4;
        const rowEnd = rowOff + w * 4;
        merged.set(beforeRgba.subarray(rowOff, splitOff), rowOff);
        merged.set(afterRgba.subarray(splitOff, rowEnd), splitOff);
      }
      ctx.putImageData(new ImageData(merged, w, h), 0, 0);
      setRenderedRgba(afterRgba);
      return;
    }

    const rgba = renderPreviewRgba(
      activeBuffer.rgbFloat,
      w,
      h,
      autoStretch,
      removeLightPollution,
      null,
      stretchIntensity
    );
    ctx.putImageData(new ImageData(new Uint8ClampedArray(rgba), w, h), 0, 0);
    setRenderedRgba(rgba);
  }, [
    canvasEl,
    activeBuffer,
    autoStretch,
    stretchIntensity,
    removeLightPollution,
    bgOverlay?.active,
    bgOverlay?.viewMode,
    bgOverlay?.correctedRgb,
    bgOverlay?.modelRgb,
    viewMode,
    splitPos,
    sharedStretchParams,
  ]);

  // Render interactive overlay (sample boxes, exclusion brush mask, split line, crop box, or sky mask)
  useEffect(() => {
    const ov = overlayEl;
    if (!ov || !activeBuffer) return;
    const isFrameSkyMask = viewMode === 'frame' && skyMaskOverlay?.active;
    const isStackedTool = viewMode === 'stacked' && (bgOverlay?.active || cropOverlay?.active);
    if (!isFrameSkyMask && !isStackedTool) return;

    const w = activeBuffer.width;
    const h = activeBuffer.height;
    ov.width = w;
    ov.height = h;
    const ctx = ov.getContext('2d');
    if (!ctx) return;

    ctx.clearRect(0, 0, w, h);

    if (isFrameSkyMask && skyMaskOverlay) {
      if (skyMaskOverlay.showMask && skyMaskOverlay.mask) {
        const maskImg = ctx.createImageData(w, h);
        const d = maskImg.data;
        const mw = skyMaskOverlay.maskWidth;
        const mh = skyMaskOverlay.maskHeight;
        for (let py = 0; py < h; py++) {
          const sy = Math.min(mh - 1, Math.floor((py / h) * mh));
          const srcRow = sy * mw;
          const dstRow = py * w;
          for (let px = 0; px < w; px++) {
            const sx = Math.min(mw - 1, Math.floor((px / w) * mw));
            if (skyMaskOverlay.mask[srcRow + sx] > 127) {
              const p = (dstRow + px) * 4;
              d[p] = 10;
              d[p + 1] = 132;
              d[p + 2] = 255;
              d[p + 3] = 85;
            }
          }
        }
        ctx.putImageData(maskImg, 0, 0);
      }

      if (horizonLineDraft) {
        ctx.strokeStyle = '#ffd60a';
        ctx.lineWidth = Math.max(2, w / 400);
        ctx.setLineDash([6, 4]);
        ctx.beginPath();
        ctx.moveTo(horizonLineDraft.x1 * w, horizonLineDraft.y1 * h);
        ctx.lineTo(horizonLineDraft.x2 * w, horizonLineDraft.y2 * h);
        ctx.stroke();
        ctx.setLineDash([]);
      }
      return;
    }

    if (cropOverlay?.active) {
      const { nx, ny, nw, nh } = cropOverlay.rect;
      const x = nx * w;
      const y = ny * h;
      const cw = nw * w;
      const ch = nh * h;

      // Dim outside crop
      ctx.fillStyle = 'rgba(0, 0, 0, 0.58)';
      ctx.fillRect(0, 0, w, y);
      ctx.fillRect(0, y + ch, w, h - (y + ch));
      ctx.fillRect(0, y, x, ch);
      ctx.fillRect(x + cw, y, w - (x + cw), ch);

      // Rule of thirds
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.28)';
      ctx.lineWidth = Math.max(1, w / 800);
      ctx.beginPath();
      ctx.moveTo(x + cw / 3, y);
      ctx.lineTo(x + cw / 3, y + ch);
      ctx.moveTo(x + (2 * cw) / 3, y);
      ctx.lineTo(x + (2 * cw) / 3, y + ch);
      ctx.moveTo(x, y + ch / 3);
      ctx.lineTo(x + cw, y + ch / 3);
      ctx.moveTo(x, y + (2 * ch) / 3);
      ctx.lineTo(x + cw, y + (2 * ch) / 3);
      ctx.stroke();

      // Crisp border
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = Math.max(2, w / 500);
      ctx.strokeRect(x, y, cw, ch);

      // Corner handles
      const hs = Math.max(6, Math.round(w / 110));
      ctx.fillStyle = '#0a84ff';
      const corners = [
        [x, y],
        [x + cw, y],
        [x, y + ch],
        [x + cw, y + ch],
      ];
      for (const [cx, cy] of corners) {
        ctx.fillRect(cx - hs / 2, cy - hs / 2, hs, hs);
        ctx.strokeRect(cx - hs / 2, cy - hs / 2, hs, hs);
      }
      return;
    }

    if (!bgOverlay?.active) return;

    // Draw exclusion mask
    if (bgOverlay.mask) {
      const maskImg = ctx.createImageData(w, h);
      const d = maskImg.data;
      for (let i = 0; i < w * h; i++) {
        if (bgOverlay.mask[i] > 0) {
          const p = i * 4;
          d[p] = 255;
          d[p + 1] = 69;
          d[p + 2] = 58;
          d[p + 3] = 75;
        }
      }
      ctx.putImageData(maskImg, 0, 0);
    }

    // Draw sample boxes
    const half = Math.max(4, bgOverlay.boxSizePx / 2);
    ctx.lineWidth = Math.max(1.5, w / 600);
    for (const box of bgOverlay.boxes) {
      const cx = box.nx * w;
      const cy = box.ny * h;
      ctx.strokeStyle = box.active ? '#30d158' : 'rgba(255, 69, 58, 0.7)';
      ctx.fillStyle = box.active ? 'rgba(48, 209, 88, 0.12)' : 'rgba(255, 69, 58, 0.1)';
      ctx.fillRect(cx - half, cy - half, half * 2, half * 2);
      ctx.strokeRect(cx - half, cy - half, half * 2, half * 2);
    }

    // Draw split divider
    if (bgOverlay.viewMode === 'split') {
      const sx = Math.round(splitPos * w);
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.9)';
      ctx.lineWidth = Math.max(2, w / 500);
      ctx.beginPath();
      ctx.moveTo(sx, 0);
      ctx.lineTo(sx, h);
      ctx.stroke();

      // Labels
      const fontSize = Math.max(12, Math.round(w / 60));
      ctx.font = `600 ${fontSize}px -apple-system, BlinkMacSystemFont, sans-serif`;
      ctx.fillStyle = 'rgba(0, 0, 0, 0.55)';
      ctx.fillRect(10, 10, fontSize * 4.5, fontSize * 1.6);
      ctx.fillRect(w - fontSize * 4.5 - 10, 10, fontSize * 4.5, fontSize * 1.6);
      ctx.fillStyle = '#ffffff';
      ctx.fillText('Before', 18, 10 + fontSize * 1.15);
      ctx.fillText('After', w - fontSize * 4.5, 10 + fontSize * 1.15);
    }
  }, [
    overlayEl,
    activeBuffer,
    bgOverlay?.active,
    bgOverlay?.boxes,
    bgOverlay?.mask,
    bgOverlay?.boxSizePx,
    bgOverlay?.viewMode,
    cropOverlay?.active,
    cropOverlay?.rect,
    skyMaskOverlay?.active,
    skyMaskOverlay?.showMask,
    skyMaskOverlay?.maskVersion,
    horizonLineDraft,
    viewMode,
    splitPos,
  ]);

  const getNormalizedCoords = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const ov = overlayEl;
    if (!ov) return { nx: 0, ny: 0 };
    const rect = ov.getBoundingClientRect();
    const nx = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const ny = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));
    return { nx, ny };
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    activePointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (activePointersRef.current.size >= 2) {
      // Cancel any single-finger brush/drag and start pinch-zoom + two-finger pan
      dragStateRef.current = { type: null };
      setHorizonLineDraft(null);
      return;
    }
    if (!activeBuffer) return;
    const { nx, ny } = getNormalizedCoords(e);

    if (viewMode === 'frame' && skyMaskOverlay?.active) {
      if (skyMaskOverlay.tool === 'horizon') {
        dragStateRef.current = { type: 'sky-horizon', startNx: nx, startNy: ny };
        setHorizonLineDraft({ x1: nx, y1: ny, x2: nx, y2: ny });
        e.currentTarget.setPointerCapture(e.pointerId);
      } else {
        skyMaskOverlay.onBeginStroke();
        dragStateRef.current = { type: 'sky-brush' };
        e.currentTarget.setPointerCapture(e.pointerId);
        skyMaskOverlay.onPaintMask(nx, ny);
      }
      return;
    }

    if (viewMode !== 'stacked') return;

    if (cropOverlay?.active) {
      const r = cropOverlay.rect;
      const tol = 0.025;
      const nearL = Math.abs(nx - r.nx) < tol;
      const nearR = Math.abs(nx - (r.nx + r.nw)) < tol;
      const nearT = Math.abs(ny - r.ny) < tol;
      const nearB = Math.abs(ny - (r.ny + r.nh)) < tol;

      let handle = '';
      if (nearT && nearL) handle = 'nw';
      else if (nearT && nearR) handle = 'ne';
      else if (nearB && nearL) handle = 'sw';
      else if (nearB && nearR) handle = 'se';
      else if (nearL && ny >= r.ny && ny <= r.ny + r.nh) handle = 'w';
      else if (nearR && ny >= r.ny && ny <= r.ny + r.nh) handle = 'e';
      else if (nearT && nx >= r.nx && nx <= r.nx + r.nw) handle = 'n';
      else if (nearB && nx >= r.nx && nx <= r.nx + r.nw) handle = 's';

      if (handle) {
        dragStateRef.current = {
          type: 'crop-handle',
          handle,
          startNx: nx,
          startNy: ny,
          startRect: { ...r },
        };
        e.currentTarget.setPointerCapture(e.pointerId);
        return;
      }

      if (nx >= r.nx && nx <= r.nx + r.nw && ny >= r.ny && ny <= r.ny + r.nh) {
        dragStateRef.current = {
          type: 'crop-move',
          startNx: nx,
          startNy: ny,
          startRect: { ...r },
        };
        e.currentTarget.setPointerCapture(e.pointerId);
        return;
      }
      return;
    }

    if (!bgOverlay?.active) return;

    // Check if near split divider
    if (bgOverlay.viewMode === 'split' && Math.abs(nx - splitPos) < 0.02) {
      dragStateRef.current = { type: 'split' };
      e.currentTarget.setPointerCapture(e.pointerId);
      return;
    }

    if (bgOverlay.toolMode === 'brush') {
      dragStateRef.current = { type: 'brush' };
      e.currentTarget.setPointerCapture(e.pointerId);
      bgOverlay.onPaintMask(nx, ny);
      return;
    }

    // Check if clicking an existing sample box
    const hitTolX = (bgOverlay.boxSizePx * 0.65) / activeBuffer.width;
    const hitTolY = (bgOverlay.boxSizePx * 0.65) / activeBuffer.height;
    const hit = bgOverlay.boxes.find(
      (b) => Math.abs(b.nx - nx) <= hitTolX && Math.abs(b.ny - ny) <= hitTolY
    );

    if (hit) {
      dragStateRef.current = { type: 'box', boxId: hit.id, moved: false };
      e.currentTarget.setPointerCapture(e.pointerId);
    } else {
      bgOverlay.onClickAddOrRemoveBox(nx, ny);
    }
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (activePointersRef.current.has(e.pointerId)) {
      activePointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    }
    if (activePointersRef.current.size >= 2 || !dragStateRef.current.type) return;
    const { nx, ny } = getNormalizedCoords(e);

    if (dragStateRef.current.type === 'sky-brush' && skyMaskOverlay?.active) {
      skyMaskOverlay.onPaintMask(nx, ny);
      return;
    }

    if (dragStateRef.current.type === 'sky-horizon' && skyMaskOverlay?.active) {
      setHorizonLineDraft({
        x1: dragStateRef.current.startNx ?? nx,
        y1: dragStateRef.current.startNy ?? ny,
        x2: nx,
        y2: ny,
      });
      return;
    }

    if (dragStateRef.current.type === 'crop-move' && cropOverlay?.active && dragStateRef.current.startRect) {
      const sr = dragStateRef.current.startRect;
      const dx = nx - (dragStateRef.current.startNx ?? nx);
      const dy = ny - (dragStateRef.current.startNy ?? ny);
      const nextNx = Math.max(0, Math.min(1 - sr.nw, sr.nx + dx));
      const nextNy = Math.max(0, Math.min(1 - sr.nh, sr.ny + dy));
      cropOverlay.onChangeRect({ ...sr, nx: nextNx, ny: nextNy });
      return;
    }

    if (dragStateRef.current.type === 'crop-handle' && cropOverlay?.active && dragStateRef.current.startRect) {
      const sr = dragStateRef.current.startRect;
      const h = dragStateRef.current.handle ?? '';
      let left = sr.nx;
      let top = sr.ny;
      let right = sr.nx + sr.nw;
      let bottom = sr.ny + sr.nh;
      const minSize = 0.03;

      if (h.includes('w')) left = Math.max(0, Math.min(right - minSize, nx));
      if (h.includes('e')) right = Math.min(1, Math.max(left + minSize, nx));
      if (h.includes('n')) top = Math.max(0, Math.min(bottom - minSize, ny));
      if (h.includes('s')) bottom = Math.min(1, Math.max(top + minSize, ny));

      let nw = right - left;
      let nh = bottom - top;

      if (cropOverlay.aspectPreset !== 'free' && activeBuffer) {
        const [aw, ah] = cropOverlay.aspectPreset.split(':').map(Number);
        const targetRatio = (aw / ah) * (activeBuffer.height / activeBuffer.width);
        if (h === 'n' || h === 's') {
          nw = Math.min(1 - left, nh * targetRatio);
        } else {
          nh = nw / targetRatio;
          if (top + nh > 1) {
            nh = 1 - top;
            nw = nh * targetRatio;
          }
        }
      }

      cropOverlay.onChangeRect({ nx: left, ny: top, nw, nh });
      return;
    }

    if (!bgOverlay?.active) return;

    if (dragStateRef.current.type === 'split') {
      setSplitPos(nx);
    } else if (dragStateRef.current.type === 'brush') {
      bgOverlay.onPaintMask(nx, ny);
    } else if (dragStateRef.current.type === 'box' && dragStateRef.current.boxId) {
      dragStateRef.current.moved = true;
      bgOverlay.onDragBox(dragStateRef.current.boxId, nx, ny);
    }
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    activePointersRef.current.delete(e.pointerId);
    if (dragStateRef.current.type === 'sky-horizon' && skyMaskOverlay?.active && horizonLineDraft) {
      skyMaskOverlay.onBeginStroke();
      skyMaskOverlay.onApplyHorizonLine(
        horizonLineDraft.x1,
        horizonLineDraft.y1,
        horizonLineDraft.x2,
        horizonLineDraft.y2
      );
      setHorizonLineDraft(null);
      dragStateRef.current = { type: null };
      return;
    }
    if (!bgOverlay?.active) {
      dragStateRef.current = { type: null };
      return;
    }
    if (dragStateRef.current.type === 'box' && !dragStateRef.current.moved) {
      const { nx, ny } = getNormalizedCoords(e);
      bgOverlay.onClickAddOrRemoveBox(nx, ny);
    }
    dragStateRef.current = { type: null };
  };

  const handleWrapPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    activePointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (activePointersRef.current.size === 2) {
      dragStateRef.current = { type: null };
      singlePanRef.current = null;
      const pts = Array.from(activePointersRef.current.values());
      const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y) || 1;
      pinchStartRef.current = {
        dist,
        midX: (pts[0].x + pts[1].x) * 0.5,
        midY: (pts[0].y + pts[1].y) * 0.5,
        zoom,
        panX: pan.x,
        panY: pan.y,
      };
    } else if (
      activePointersRef.current.size === 1 &&
      !bgOverlay?.active &&
      !cropOverlay?.active &&
      !(skyMaskOverlay?.active && viewMode === 'frame')
    ) {
      singlePanRef.current = { x: e.clientX, y: e.clientY, panX: pan.x, panY: pan.y };
    }
  };

  const handleWrapPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!activePointersRef.current.has(e.pointerId)) return;
    activePointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (activePointersRef.current.size === 2 && pinchStartRef.current) {
      const pts = Array.from(activePointersRef.current.values());
      const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y) || 1;
      const midX = (pts[0].x + pts[1].x) * 0.5;
      const midY = (pts[0].y + pts[1].y) * 0.5;
      const nextZoom = Math.max(0.25, Math.min(6, +(pinchStartRef.current.zoom * (dist / pinchStartRef.current.dist)).toFixed(3)));
      setZoom(nextZoom);
      setPan({
        x: pinchStartRef.current.panX + (midX - pinchStartRef.current.midX),
        y: pinchStartRef.current.panY + (midY - pinchStartRef.current.midY),
      });
    } else if (activePointersRef.current.size === 1 && singlePanRef.current) {
      setPan({
        x: singlePanRef.current.panX + (e.clientX - singlePanRef.current.x),
        y: singlePanRef.current.panY + (e.clientY - singlePanRef.current.y),
      });
    }
  };

  const handleWrapPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    activePointersRef.current.delete(e.pointerId);
    if (activePointersRef.current.size < 2) {
      pinchStartRef.current = null;
    }
    if (activePointersRef.current.size === 0) {
      singlePanRef.current = null;
    }
  };

  const handleWrapWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    if (!activeBuffer) return;
    e.preventDefault();
    const factor = e.deltaY < 0 ? 1.12 : 0.89;
    setZoom((z) => Math.max(0.25, Math.min(6, +(z * factor).toFixed(3))));
  };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLTextAreaElement
      ) {
        return;
      }
      if (e.key === '=' || e.key === '+') {
        setZoom((z) => Math.min(6, +(z + 0.25).toFixed(2)));
      } else if (e.key === '-') {
        setZoom((z) => Math.max(0.25, +(z - 0.25).toFixed(2)));
      } else if (e.key === '0') {
        setZoom(1);
        setPan({ x: 0, y: 0 });
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const isRunning =
    progress.phase === 'checking' ||
    progress.phase === 'analyzing' ||
    progress.phase === 'stacking' ||
    progress.phase === 'exporting';

  const pct =
    progress.total > 0 ? Math.min(100, Math.round((progress.current / progress.total) * 100)) : 0;

  return (
    <section className="preview-stage" aria-label="Image Preview">
      <div className="preview-header">
        <div className="preview-header-left">
          <SegmentedControl
            layoutId="preview-mode-seg"
            value={viewMode}
            onChange={onChangeViewMode}
            options={[
              { id: 'frame', label: 'Frame' },
              { id: 'stacked', label: 'Stacked', disabled: !stackedPreview },
            ]}
          />

          {viewMode === 'stacked' && skyLayerPreview && groundLayerPreview && onChangeStackedLayerView && (
            <SegmentedControl
              layoutId="stacked-layer-seg"
              style={{ width: 196 }}
              value={stackedLayerView}
              onChange={onChangeStackedLayerView}
              options={[
                { id: 'blended', label: 'Blended' },
                { id: 'sky', label: 'Sky' },
                { id: 'ground', label: 'Ground' },
              ]}
            />
          )}
        </div>

        <div className="preview-label desktop-only">
          {activeBuffer ? `${activeBuffer.label}` : 'No preview'}
        </div>

        <div className="zoom-pill">
          <button
            type="button"
            className="zoom-pill-btn"
            title="Zoom out (-)"
            onClick={() => setZoom((z) => Math.max(0.25, +(z - 0.25).toFixed(2)))}
          >
            <ZoomOut size={14} strokeWidth={1.6} />
          </button>
          <span className="zoom-pill-value">
            {Math.round(zoom * 100)}%
          </span>
          <button
            type="button"
            className="zoom-pill-btn"
            title="Zoom in (+)"
            onClick={() => setZoom((z) => Math.min(4, +(z + 0.25).toFixed(2)))}
          >
            <ZoomIn size={14} strokeWidth={1.6} />
          </button>
          <button
            type="button"
            className="zoom-pill-btn"
            title="Reset zoom (0)"
            onClick={() => {
              setZoom(1);
              setPan({ x: 0, y: 0 });
            }}
          >
            <Maximize2 size={13} strokeWidth={1.6} />
          </button>
        </div>
      </div>

      <div
        className="preview-canvas-wrap"
        style={{ touchAction: 'none', cursor: activeBuffer ? 'grab' : 'default' }}
        onWheel={handleWrapWheel}
        onPointerDown={handleWrapPointerDown}
        onPointerMove={handleWrapPointerMove}
        onPointerUp={handleWrapPointerUp}
        onPointerCancel={handleWrapPointerUp}
      >
        {activeBuffer && (
          <HistogramOverlay
            rgbaData={renderedRgba}
            width={activeBuffer.width}
            height={activeBuffer.height}
          />
        )}
        {activeBuffer && (
          <div className="mobile-preview-badge mobile-only">
            {activeBuffer.label}
          </div>
        )}
        <AnimatePresence mode="wait">
          {activeBuffer ? (
            <motion.div
              key={activeBuffer.label}
              initial={{ opacity: 0.35 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0.35 }}
              transition={{ duration: 0.18 }}
              style={{
                position: 'relative',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                width: '100%',
                height: '100%',
              }}
            >
              <div
                style={{
                  position: 'relative',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  width: '100%',
                  height: '100%',
                  transform: `translate3d(${pan.x}px, ${pan.y}px, 0) scale(${zoom})`,
                  transition: activePointersRef.current.size > 0 ? 'none' : 'transform 0.14s ease-out',
                }}
              >
                <canvas
                  ref={setCanvasEl}
                  className="preview-canvas"
                  style={{
                    transform:
                      cropOverlay?.active && viewMode === 'stacked' && cropOverlay.rotationDeg !== 0
                        ? `rotate(${cropOverlay.rotationDeg}deg)`
                        : 'none',
                    transition: 'transform 0.1s ease-out',
                  }}
                />
                {((bgOverlay?.active || cropOverlay?.active) && viewMode === 'stacked') ||
                (skyMaskOverlay?.active && viewMode === 'frame') ? (
                  <canvas
                    ref={setOverlayEl}
                    onPointerDown={handlePointerDown}
                    onPointerMove={handlePointerMove}
                    onPointerUp={handlePointerUp}
                    style={{
                      position: 'absolute',
                      inset: 0,
                      width: '100%',
                      height: '100%',
                      cursor:
                        skyMaskOverlay?.active && viewMode === 'frame'
                          ? 'crosshair'
                          : cropOverlay?.active
                          ? 'crosshair'
                          : bgOverlay?.toolMode === 'brush'
                          ? 'crosshair'
                          : 'pointer',
                      touchAction: 'none',
                    }}
                  />
                ) : null}
              </div>
            </motion.div>
          ) : (
            <motion.div
              key="empty"
              initial={{ opacity: 0, scale: 0.98 }}
              animate={{ opacity: 1, scale: 1 }}
              className="preview-empty"
            >
              <img
                src="/favicon.svg"
                alt=""
                style={{ width: 52, height: 52, borderRadius: 14, opacity: 0.92 }}
              />
              <div style={{ fontSize: 15, fontWeight: 600, color: '#e5e5ea' }}>
                Import astro frames to begin
              </div>
              <div style={{ fontSize: 'clamp(10px, 2.8vw, 12px)', whiteSpace: 'nowrap' }}>
                All processing runs locally in your browser. Nothing is uploaded.
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </div>

      <AnimatePresence>
        {(isRunning || progress.phase === 'done' || progress.phase === 'cancelled') && (
          <motion.div
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 8 }}
            transition={SPRING_GENTLE}
            className="progress-bar-container"
          >
            <div className="progress-meta">
              <span>{progress.message}</span>
              <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                {isRunning && progress.etaSeconds !== null && (
                  <span>{formatEta(progress.etaSeconds)}</span>
                )}
                <span style={{ fontVariantNumeric: 'tabular-nums' }}>{pct}%</span>
                {isRunning && (
                  <button
                    type="button"
                    className="btn btn-danger"
                    style={{ height: 26, padding: '0 10px', fontSize: 11 }}
                    onClick={onCancel}
                  >
                    <X size={12} strokeWidth={1.75} />
                    Cancel
                  </button>
                )}
              </div>
            </div>
            <div className="progress-track">
              <motion.div
                className="progress-fill"
                initial={{ width: 0 }}
                animate={{ width: `${pct}%` }}
                transition={{ duration: 0.2, ease: 'easeOut' }}
              />
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </section>
  );
};
