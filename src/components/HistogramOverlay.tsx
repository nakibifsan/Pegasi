import React, { useEffect, useMemo, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { BarChart3, ChevronUp } from 'lucide-react';
import { SPRING_GENTLE } from './LiquidUI';

interface HistogramOverlayProps {
  rgbaData: Uint8ClampedArray | null;
  width: number;
  height: number;
}

const BINS = 128;

export const HistogramOverlay: React.FC<HistogramOverlayProps> = ({
  rgbaData,
  width,
  height,
}) => {
  const [open, setOpen] = useState(true);
  const [canvasEl, setCanvasEl] = useState<HTMLCanvasElement | null>(null);

  const hist = useMemo(() => {
    const r = new Uint32Array(BINS);
    const g = new Uint32Array(BINS);
    const b = new Uint32Array(BINS);
    const l = new Uint32Array(BINS);

    if (!rgbaData || rgbaData.length === 0) {
      return { r, g, b, l, maxVal: 1 };
    }

    const pixelCount = width * height;
    const step = Math.max(1, Math.floor(pixelCount / 30000));
    const maxBin = BINS - 1;
    const scale = maxBin / 255;

    for (let p = 0; p < pixelCount; p += step) {
      const idx = p * 4;
      const rv = rgbaData[idx];
      const gv = rgbaData[idx + 1];
      const bv = rgbaData[idx + 2];
      const lv = 0.2126 * rv + 0.7152 * gv + 0.0722 * bv;

      const ri = Math.max(0, Math.min(maxBin, Math.floor(rv * scale)));
      const gi = Math.max(0, Math.min(maxBin, Math.floor(gv * scale)));
      const bi = Math.max(0, Math.min(maxBin, Math.floor(bv * scale)));
      const li = Math.max(0, Math.min(maxBin, Math.floor(lv * scale)));

      r[ri]++;
      g[gi]++;
      b[bi]++;
      l[li]++;
    }

    let maxVal = 1;
    for (let i = 1; i < BINS - 1; i++) {
      if (r[i] > maxVal) maxVal = r[i];
      if (g[i] > maxVal) maxVal = g[i];
      if (b[i] > maxVal) maxVal = b[i];
      if (l[i] > maxVal) maxVal = l[i];
    }
    if (maxVal <= 1) {
      maxVal = Math.max(1, r[0], g[0], b[0], l[0], r[maxBin], g[maxBin], b[maxBin], l[maxBin]);
    }

    return { r, g, b, l, maxVal };
  }, [rgbaData, width, height]);

  useEffect(() => {
    if (!open || !canvasEl) return;
    const ctx = canvasEl.getContext('2d');
    if (!ctx) return;

    const W = canvasEl.width;
    const H = canvasEl.height;
    ctx.clearRect(0, 0, W, H);

    // Subtle vertical grid lines
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.08)';
    ctx.lineWidth = 1;
    for (let q = 1; q < 4; q++) {
      const gx = (W * q) / 4;
      ctx.beginPath();
      ctx.moveTo(gx, 0);
      ctx.lineTo(gx, H);
      ctx.stroke();
    }

    const drawChannel = (bins: Uint32Array, stroke: string, fill: string) => {
      ctx.beginPath();
      ctx.moveTo(0, H);
      for (let i = 0; i < BINS; i++) {
        const x = (i / (BINS - 1)) * W;
        const norm = Math.min(1, bins[i] / hist.maxVal);
        // Gentle sqrt compression so faint astro tails remain visible
        const y = H - Math.sqrt(norm) * (H - 4);
        ctx.lineTo(x, y);
      }
      ctx.lineTo(W, H);
      ctx.closePath();
      ctx.fillStyle = fill;
      ctx.fill();
      ctx.strokeStyle = stroke;
      ctx.lineWidth = 1.15;
      ctx.stroke();
    };

    ctx.globalCompositeOperation = 'screen';
    drawChannel(hist.r, 'rgba(255, 69, 58, 0.85)', 'rgba(255, 69, 58, 0.22)');
    drawChannel(hist.g, 'rgba(48, 209, 88, 0.85)', 'rgba(48, 209, 88, 0.22)');
    drawChannel(hist.b, 'rgba(10, 132, 255, 0.85)', 'rgba(10, 132, 255, 0.22)');
    ctx.globalCompositeOperation = 'source-over';
    drawChannel(hist.l, 'rgba(255, 255, 255, 0.88)', 'rgba(255, 255, 255, 0.08)');
  }, [hist, open, canvasEl]);

  return (
    <div className="histogram-container">
      <AnimatePresence initial={false} mode="wait">
        {open ? (
          <motion.div
            key="hist-open"
            initial={{ opacity: 0, scale: 0.94, y: -4 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.94, y: -4 }}
            transition={SPRING_GENTLE}
            className="histogram-card"
          >
            <div className="histogram-header">
              <span>RGB + L Histogram</span>
              <button
                type="button"
                className="histogram-toggle-btn"
                title="Collapse histogram"
                onClick={() => setOpen(false)}
              >
                <ChevronUp size={13} strokeWidth={1.75} />
              </button>
            </div>
            <canvas ref={setCanvasEl} width={192} height={68} className="histogram-canvas" />
          </motion.div>
        ) : (
          <motion.button
            key="hist-closed"
            type="button"
            initial={{ opacity: 0, scale: 0.9 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0, scale: 0.9 }}
            transition={SPRING_GENTLE}
            className="histogram-pill-btn"
            title="Show histogram"
            onClick={() => setOpen(true)}
          >
            <BarChart3 size={13} strokeWidth={1.6} />
            <span>Hist</span>
          </motion.button>
        )}
      </AnimatePresence>
    </div>
  );
};
