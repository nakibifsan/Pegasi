import React from 'react';
import { Check, Eraser, Grid, Paintbrush, RotateCcw, X } from 'lucide-react';
import type {
  BackgroundCorrectionMode,
  BackgroundExtractionConfig,
  BackgroundModelType,
} from '../core/astro/background';

export type BgToolMode = 'samples' | 'brush';
export type BgViewMode = 'split' | 'after' | 'before' | 'model';

interface BackgroundExtractionPanelProps {
  config: BackgroundExtractionConfig;
  toolMode: BgToolMode;
  viewMode: BgViewMode;
  brushRadius: number;
  activeSampleCount: number;
  totalSampleCount: number;
  isBusy: boolean;
  onChangeConfig: (patch: Partial<BackgroundExtractionConfig>) => void;
  onChangeToolMode: (mode: BgToolMode) => void;
  onChangeViewMode: (mode: BgViewMode) => void;
  onChangeBrushRadius: (r: number) => void;
  onRegenerateGrid: () => void;
  onClearMask: () => void;
  onApply: () => void;
  onReset: () => void;
  onCancel: () => void;
}

export const BackgroundExtractionPanel: React.FC<BackgroundExtractionPanelProps> = ({
  config,
  toolMode,
  viewMode,
  brushRadius,
  activeSampleCount,
  totalSampleCount,
  isBusy,
  onChangeConfig,
  onChangeToolMode,
  onChangeViewMode,
  onChangeBrushRadius,
  onRegenerateGrid,
  onClearMask,
  onApply,
  onReset,
  onCancel,
}) => {
  return (
    <aside className="panel panel-animate" aria-label="Background Extraction">
      <div className="panel-header">
        <span className="panel-title">Background Extraction</span>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <span style={{ fontSize: 11, color: 'var(--text-secondary)' }}>
            {activeSampleCount}/{totalSampleCount} pts
          </span>
          <button
            type="button"
            className="btn btn-icon"
            title="Close Background Extraction"
            onClick={onCancel}
            style={{ width: 26, height: 26 }}
          >
            <X size={14} strokeWidth={1.6} />
          </button>
        </div>
      </div>

      <div className="panel-body">
        <div className="setting-group">
          <span className="setting-label">Model</span>
          <div className="segmented">
            {(['polynomial', 'rbf'] as BackgroundModelType[]).map((m) => (
              <button
                key={m}
                type="button"
                disabled={isBusy}
                className={`segmented-item ${config.modelType === m ? 'active' : ''}`}
                onClick={() => onChangeConfig({ modelType: m })}
              >
                {m === 'polynomial' ? 'Polynomial' : 'RBF / TPS'}
              </button>
            ))}
          </div>
        </div>

        {config.modelType === 'polynomial' ? (
          <div className="setting-group">
            <span className="setting-label">Polynomial Degree</span>
            <div className="segmented">
              {([1, 2, 3, 4] as const).map((deg) => (
                <button
                  key={deg}
                  type="button"
                  disabled={isBusy}
                  className={`segmented-item ${config.polyDegree === deg ? 'active' : ''}`}
                  onClick={() => onChangeConfig({ polyDegree: deg })}
                >
                  {deg}
                </button>
              ))}
            </div>
          </div>
        ) : (
          <div className="setting-group">
            <div className="number-row">
              <span className="setting-label" style={{ marginBottom: 0 }}>
                Smoothing
              </span>
              <span style={{ fontSize: 11, color: 'var(--text-secondary)', fontVariantNumeric: 'tabular-nums' }}>
                {config.rbfSmoothing.toFixed(2)}
              </span>
            </div>
            <input
              type="range"
              min={0}
              max={1}
              step={0.02}
              disabled={isBusy}
              value={config.rbfSmoothing}
              onChange={(e) => onChangeConfig({ rbfSmoothing: Number(e.target.value) })}
              style={{ width: '100%', accentColor: 'var(--accent)' }}
            />
          </div>
        )}

        <div className="setting-group">
          <span className="setting-label">Correction Mode</span>
          <div className="segmented">
            {(['subtract', 'divide'] as BackgroundCorrectionMode[]).map((mode) => (
              <button
                key={mode}
                type="button"
                disabled={isBusy}
                className={`segmented-item ${config.correctionMode === mode ? 'active' : ''}`}
                onClick={() => onChangeConfig({ correctionMode: mode })}
              >
                {mode === 'subtract' ? 'Subtract (LP)' : 'Divide (Vig)'}
              </button>
            ))}
          </div>
        </div>

        <div className="setting-group">
          <span className="setting-label">Preview View</span>
          <div className="segmented">
            {(
              [
                { id: 'split', label: 'Split' },
                { id: 'after', label: 'After' },
                { id: 'before', label: 'Before' },
                { id: 'model', label: 'Model' },
              ] as const
            ).map((v) => (
              <button
                key={v.id}
                type="button"
                className={`segmented-item ${viewMode === v.id ? 'active' : ''}`}
                onClick={() => onChangeViewMode(v.id)}
              >
                {v.label}
              </button>
            ))}
          </div>
        </div>

        <div
          className="setting-group"
          style={{ borderTop: '1px solid var(--border-subtle)', paddingTop: 12 }}
        >
          <span className="setting-label">Interactive Tool</span>
          <div className="segmented" style={{ marginBottom: 10 }}>
            <button
              type="button"
              disabled={isBusy}
              className={`segmented-item ${toolMode === 'samples' ? 'active' : ''}`}
              onClick={() => onChangeToolMode('samples')}
            >
              Samples
            </button>
            <button
              type="button"
              disabled={isBusy}
              className={`segmented-item ${toolMode === 'brush' ? 'active' : ''}`}
              onClick={() => onChangeToolMode('brush')}
            >
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                <Paintbrush size={11} strokeWidth={1.75} />
                Exclude Brush
              </span>
            </button>
          </div>

          {toolMode === 'samples' ? (
            <div style={{ fontSize: 11, color: 'var(--text-tertiary)', marginBottom: 8 }}>
              Click empty sky to add, drag to move, or click a box to remove.
            </div>
          ) : (
            <div style={{ marginBottom: 8 }}>
              <div className="number-row">
                <span className="toggle-label" style={{ fontSize: 12 }}>
                  Brush Size
                </span>
                <span style={{ fontSize: 11, color: 'var(--text-secondary)' }}>
                  {brushRadius} px
                </span>
              </div>
              <input
                type="range"
                min={10}
                max={120}
                step={2}
                value={brushRadius}
                onChange={(e) => onChangeBrushRadius(Number(e.target.value))}
                style={{ width: '100%', accentColor: 'var(--accent)' }}
              />
              <button
                type="button"
                className="btn"
                style={{ width: '100%', marginTop: 6, height: 28, fontSize: 12 }}
                onClick={onClearMask}
              >
                <Eraser size={13} strokeWidth={1.5} />
                Clear Brush Mask
              </button>
            </div>
          )}

          <div className="number-row">
            <span className="toggle-label" style={{ fontSize: 12 }}>
              Samples / Row
            </span>
            <input
              type="number"
              className="number-input"
              min={4}
              max={24}
              step={1}
              disabled={isBusy}
              value={config.samplesPerRow}
              onChange={(e) =>
                onChangeConfig({
                  samplesPerRow: Math.max(4, Math.min(24, Math.round(Number(e.target.value) || 12))),
                })
              }
            />
          </div>

          <div className="number-row">
            <span className="toggle-label" style={{ fontSize: 12 }}>
              Box Size (px)
            </span>
            <input
              type="number"
              className="number-input"
              min={8}
              max={64}
              step={2}
              disabled={isBusy}
              value={config.boxSizePx}
              onChange={(e) =>
                onChangeConfig({
                  boxSizePx: Math.max(8, Math.min(64, Math.round(Number(e.target.value) || 20))),
                })
              }
            />
          </div>

          <button
            type="button"
            className="btn"
            disabled={isBusy}
            style={{ width: '100%', marginTop: 8, height: 30, fontSize: 12 }}
            onClick={onRegenerateGrid}
          >
            <Grid size={13} strokeWidth={1.5} />
            Generate Grid
          </button>
        </div>
      </div>

      <div className="panel-footer" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        <button
          type="button"
          className="btn btn-primary"
          disabled={isBusy || activeSampleCount < 3}
          onClick={onApply}
        >
          <Check size={16} strokeWidth={1.75} />
          Apply Background Extraction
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
