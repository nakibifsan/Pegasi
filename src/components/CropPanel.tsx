import React from 'react';
import { Check, RotateCcw, X } from 'lucide-react';

export type CropAspectPreset = 'free' | '16:9' | '3:2' | '4:3' | '1:1';

export interface NormalizedCropRect {
  nx: number;
  ny: number;
  nw: number;
  nh: number;
}

interface CropPanelProps {
  imageWidth: number;
  imageHeight: number;
  cropRect: NormalizedCropRect;
  aspectPreset: CropAspectPreset;
  rotationDeg: number;
  isBusy: boolean;
  onChangeAspect: (preset: CropAspectPreset) => void;
  onChangeRotation: (deg: number) => void;
  onApply: () => void;
  onReset: () => void;
  onCancel: () => void;
}

export const CropPanel: React.FC<CropPanelProps> = ({
  imageWidth,
  imageHeight,
  cropRect,
  aspectPreset,
  rotationDeg,
  isBusy,
  onChangeAspect,
  onChangeRotation,
  onApply,
  onReset,
  onCancel,
}) => {
  const pxX = Math.round(cropRect.nx * imageWidth);
  const pxY = Math.round(cropRect.ny * imageHeight);
  const pxW = Math.max(1, Math.round(cropRect.nw * imageWidth));
  const pxH = Math.max(1, Math.round(cropRect.nh * imageHeight));

  return (
    <aside className="panel panel-animate" aria-label="Crop Image">
      <div className="panel-header">
        <span className="panel-title">Crop & Rotate</span>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <span style={{ fontSize: 11, color: 'var(--text-secondary)', fontVariantNumeric: 'tabular-nums' }}>
            {pxW} × {pxH}
          </span>
          <button
            type="button"
            className="btn btn-icon"
            title="Close Crop"
            onClick={onCancel}
            style={{ width: 26, height: 26 }}
          >
            <X size={14} strokeWidth={1.6} />
          </button>
        </div>
      </div>

      <div className="panel-body">
        <div className="setting-group">
          <span className="setting-label">Aspect Ratio</span>
          <div className="segmented">
            {(['free', '16:9', '3:2', '4:3', '1:1'] as CropAspectPreset[]).map((preset) => (
              <button
                key={preset}
                type="button"
                disabled={isBusy}
                className={`segmented-item ${aspectPreset === preset ? 'active' : ''}`}
                onClick={() => onChangeAspect(preset)}
              >
                {preset === 'free' ? 'Free' : preset}
              </button>
            ))}
          </div>
        </div>

        <div className="setting-group">
          <div className="number-row" style={{ padding: '2px 0' }}>
            <span className="setting-label" style={{ marginBottom: 0 }}>
              Rotate
            </span>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <span
                style={{
                  fontSize: 11,
                  color: 'var(--text-secondary)',
                  fontVariantNumeric: 'tabular-nums',
                }}
              >
                {rotationDeg > 0 ? `+${rotationDeg.toFixed(1)}°` : `${rotationDeg.toFixed(1)}°`}
              </span>
              {rotationDeg !== 0 && (
                <button
                  type="button"
                  className="btn"
                  style={{ height: 20, padding: '0 6px', fontSize: 10 }}
                  onClick={() => onChangeRotation(0)}
                >
                  0°
                </button>
              )}
            </div>
          </div>
          <input
            type="range"
            min={-45}
            max={45}
            step={0.5}
            disabled={isBusy}
            value={rotationDeg}
            onChange={(e) => onChangeRotation(Number(e.target.value))}
            style={{ width: '100%', accentColor: 'var(--accent)', marginTop: 6 }}
          />
        </div>

        <div
          className="setting-group"
          style={{
            borderTop: '1px solid var(--border-subtle)',
            paddingTop: 12,
            fontSize: 12,
            color: 'var(--text-secondary)',
            fontVariantNumeric: 'tabular-nums',
          }}
        >
          <div className="number-row">
            <span>Origin (X, Y)</span>
            <span style={{ color: 'var(--text-primary)' }}>
              {pxX}, {pxY} px
            </span>
          </div>
          <div className="number-row">
            <span>Size (W × H)</span>
            <span style={{ color: 'var(--text-primary)' }}>
              {pxW} × {pxH} px
            </span>
          </div>
          <div style={{ fontSize: 11, color: 'var(--text-tertiary)', marginTop: 8 }}>
            Drag inside the box to move, or drag any corner/edge handle to resize.
          </div>
        </div>
      </div>

      <div className="panel-footer" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        <button
          type="button"
          className="btn btn-primary"
          disabled={isBusy || pxW < 8 || pxH < 8}
          onClick={onApply}
        >
          <Check size={16} strokeWidth={1.75} />
          Apply Crop
        </button>
        <button
          type="button"
          className="btn"
          style={{ width: '100%' }}
          disabled={isBusy}
          onClick={onReset}
        >
          <RotateCcw size={13} strokeWidth={1.5} />
          Reset
        </button>
      </div>
    </aside>
  );
};
