import React, { useState } from 'react';
import { ChevronDown, ChevronRight, Crop, Download, Eraser, FlipHorizontal, Layers, Paintbrush, Slash, Sparkles, Undo2 } from 'lucide-react';
import type { DistortionMode, GroundStackMode, InterpolationMethod, StackSettings } from '../types/stacking';

export type FreezeMaskTool = 'paint' | 'erase' | 'horizon';

interface SettingsPanelProps {
  settings: StackSettings;
  canStack: boolean;
  isBusy: boolean;
  hasStackedResult: boolean;
  maskTool: FreezeMaskTool;
  maskBrushSize: number;
  showMaskOverlay: boolean;
  canUndoMask: boolean;
  onChangeMaskTool: (tool: FreezeMaskTool) => void;
  onChangeMaskBrushSize: (size: number) => void;
  onToggleShowMaskOverlay: () => void;
  onInvertMask: () => void;
  onUndoMask: () => void;
  onUpdateSettings: (patch: Partial<StackSettings>) => void;
  onOpenBackgroundExtraction: () => void;
  onOpenCrop: () => void;
  onExport: () => void;
  onStartStack: () => void;
}

export const SettingsPanel: React.FC<SettingsPanelProps> = ({
  settings,
  canStack,
  isBusy,
  hasStackedResult,
  maskTool,
  maskBrushSize,
  showMaskOverlay,
  canUndoMask,
  onChangeMaskTool,
  onChangeMaskBrushSize,
  onToggleShowMaskOverlay,
  onInvertMask,
  onUndoMask,
  onUpdateSettings,
  onOpenBackgroundExtraction,
  onOpenCrop,
  onExport,
  onStartStack,
}) => {
  const [showExportOptions, setShowExportOptions] = useState(false);

  return (
    <aside className="panel panel-animate" aria-label="Settings">
      <div className="panel-header">
        <span className="panel-title">Settings</span>
      </div>

      <div className="panel-body">
        <div className="setting-group">
          <span className="setting-label">Stacking Method</span>
          <div className="segmented">
            <button
              type="button"
              disabled={isBusy}
              className={`segmented-item ${settings.stackMethod === 'average' ? 'active' : ''}`}
              onClick={() => onUpdateSettings({ stackMethod: 'average' })}
            >
              Average
            </button>
            <button
              type="button"
              disabled={isBusy}
              className={`segmented-item ${settings.stackMethod === 'median' ? 'active' : ''}`}
              onClick={() => onUpdateSettings({ stackMethod: 'median' })}
            >
              Median
            </button>
            <button
              type="button"
              disabled={isBusy}
              className={`segmented-item ${settings.stackMethod === 'kappa-sigma' ? 'active' : ''}`}
              onClick={() => onUpdateSettings({ stackMethod: 'kappa-sigma' })}
            >
              Kappa-σ
            </button>
          </div>
        </div>

        {settings.stackMethod === 'kappa-sigma' && (
          <div className="setting-group">
            <div className="number-row">
              <span className="toggle-label">Kappa (σ)</span>
              <input
                type="number"
                className="number-input"
                min={1.0}
                max={6.0}
                step={0.1}
                disabled={isBusy}
                value={settings.kappa}
                onChange={(e) =>
                  onUpdateSettings({
                    kappa: Math.max(1.0, Math.min(6.0, Number(e.target.value) || 2.5)),
                  })
                }
              />
            </div>
            <div className="number-row">
              <span className="toggle-label">Iterations</span>
              <input
                type="number"
                className="number-input"
                min={1}
                max={10}
                step={1}
                disabled={isBusy}
                value={settings.kappaIterations}
                onChange={(e) =>
                  onUpdateSettings({
                    kappaIterations: Math.max(1, Math.min(10, Math.round(Number(e.target.value) || 5))),
                  })
                }
              />
            </div>
          </div>
        )}

        <div className="setting-group">
          <span className="setting-label">Resampling</span>
          <div className="segmented">
            {(['bilinear', 'lanczos'] as InterpolationMethod[]).map((method) => (
              <button
                key={method}
                type="button"
                disabled={isBusy}
                className={`segmented-item ${settings.interpolation === method ? 'active' : ''}`}
                onClick={() => onUpdateSettings({ interpolation: method })}
              >
                {method === 'bilinear' ? 'Bilinear' : 'Lanczos-3'}
              </button>
            ))}
          </div>
        </div>

        <div className="setting-group">
          <div className="toggle-row">
            <span className="toggle-label">Freeze Ground</span>
            <button
              type="button"
              role="switch"
              aria-checked={settings.freezeGround}
              disabled={isBusy}
              className={`toggle-switch ${settings.freezeGround ? 'on' : ''}`}
              onClick={() => onUpdateSettings({ freezeGround: !settings.freezeGround })}
            >
              <span className="toggle-thumb" />
            </button>
          </div>

          {settings.freezeGround && (
            <div
              style={{
                marginTop: 8,
                padding: 10,
                borderRadius: 'var(--radius-sm)',
                background: 'var(--bg-elevated)',
                border: '1px solid var(--border-subtle)',
              }}
            >
              <div className="segmented" style={{ marginBottom: 10 }}>
                <button
                  type="button"
                  disabled={isBusy}
                  className={`segmented-item ${maskTool === 'paint' ? 'active' : ''}`}
                  onClick={() => onChangeMaskTool('paint')}
                >
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}>
                    <Paintbrush size={11} strokeWidth={1.75} />
                    Sky
                  </span>
                </button>
                <button
                  type="button"
                  disabled={isBusy}
                  className={`segmented-item ${maskTool === 'erase' ? 'active' : ''}`}
                  onClick={() => onChangeMaskTool('erase')}
                >
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}>
                    <Eraser size={11} strokeWidth={1.75} />
                    Erase
                  </span>
                </button>
                <button
                  type="button"
                  disabled={isBusy}
                  className={`segmented-item ${maskTool === 'horizon' ? 'active' : ''}`}
                  onClick={() => onChangeMaskTool('horizon')}
                >
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}>
                    <Slash size={11} strokeWidth={1.75} />
                    Horizon
                  </span>
                </button>
              </div>

              {maskTool !== 'horizon' && (
                <div style={{ marginBottom: 8 }}>
                  <div className="number-row" style={{ padding: '2px 0' }}>
                    <span style={{ fontSize: 11, color: 'var(--text-secondary)' }}>Brush Size</span>
                    <span style={{ fontSize: 11, color: 'var(--text-secondary)' }}>
                      {maskBrushSize} px
                    </span>
                  </div>
                  <input
                    type="range"
                    min={10}
                    max={300}
                    step={5}
                    value={maskBrushSize}
                    onChange={(e) => onChangeMaskBrushSize(Number(e.target.value))}
                    style={{ width: '100%', accentColor: 'var(--accent)' }}
                  />
                </div>
              )}

              <div style={{ marginBottom: 8 }}>
                <div className="number-row" style={{ padding: '2px 0' }}>
                  <span style={{ fontSize: 11, color: 'var(--text-secondary)' }}>Mask Feather</span>
                  <span style={{ fontSize: 11, color: 'var(--text-secondary)' }}>
                    {settings.maskFeatherPx} px
                  </span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={40}
                  step={2}
                  disabled={isBusy}
                  value={settings.maskFeatherPx}
                  onChange={(e) => onUpdateSettings({ maskFeatherPx: Number(e.target.value) })}
                  style={{ width: '100%', accentColor: 'var(--accent)' }}
                />
              </div>

              <div style={{ display: 'flex', gap: 6, marginBottom: 10 }}>
                <button
                  type="button"
                  className="btn"
                  disabled={isBusy}
                  style={{ flex: 1, height: 26, fontSize: 11 }}
                  onClick={onInvertMask}
                >
                  <FlipHorizontal size={11} strokeWidth={1.5} />
                  Invert
                </button>
                <button
                  type="button"
                  className="btn"
                  disabled={isBusy || !canUndoMask}
                  style={{ flex: 1, height: 26, fontSize: 11 }}
                  onClick={onUndoMask}
                >
                  <Undo2 size={11} strokeWidth={1.5} />
                  Undo
                </button>
              </div>

              <div className="toggle-row" style={{ padding: '2px 0 8px' }}>
                <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>Preview Mask</span>
                <button
                  type="button"
                  role="switch"
                  aria-checked={showMaskOverlay}
                  className={`toggle-switch ${showMaskOverlay ? 'on' : ''}`}
                  onClick={onToggleShowMaskOverlay}
                >
                  <span className="toggle-thumb" />
                </button>
              </div>

              <span className="setting-label" style={{ fontSize: 11, marginBottom: 5 }}>
                Ground Layer
              </span>
              <div className="segmented">
                {(['stack', 'reference-only'] as GroundStackMode[]).map((gm) => (
                  <button
                    key={gm}
                    type="button"
                    disabled={isBusy}
                    className={`segmented-item ${settings.groundMode === gm ? 'active' : ''}`}
                    onClick={() => onUpdateSettings({ groundMode: gm })}
                  >
                    {gm === 'stack' ? 'Stack' : 'Ref Only'}
                  </button>
                ))}
              </div>
            </div>
          )}

          <div className="toggle-row">
            <span className="toggle-label">Auto-Stretch Preview</span>
            <button
              type="button"
              role="switch"
              aria-checked={settings.autoStretch}
              className={`toggle-switch ${settings.autoStretch ? 'on' : ''}`}
              onClick={() => onUpdateSettings({ autoStretch: !settings.autoStretch })}
            >
              <span className="toggle-thumb" />
            </button>
          </div>

          <div className="toggle-row">
            <span className="toggle-label">Extract Background (LP)</span>
            <button
              type="button"
              role="switch"
              aria-checked={settings.removeLightPollution}
              className={`toggle-switch ${settings.removeLightPollution ? 'on' : ''}`}
              onClick={() =>
                onUpdateSettings({ removeLightPollution: !settings.removeLightPollution })
              }
            >
              <span className="toggle-thumb" />
            </button>
          </div>

          <div style={{ marginTop: 10 }}>
            <span className="setting-label">Distortion Correction (Untracked)</span>
            <div className="segmented">
              {(['none', 'complex'] as DistortionMode[]).map((mode) => (
                <button
                  key={mode}
                  type="button"
                  disabled={isBusy}
                  className={`segmented-item ${
                    settings.distortionCorrection === mode ? 'active' : ''
                  }`}
                  onClick={() => onUpdateSettings({ distortionCorrection: mode })}
                >
                  {mode === 'none' ? 'Off (Affine)' : 'Complex'}
                </button>
              ))}
            </div>
          </div>

          <div style={{ marginTop: 12 }}>
            <span className="setting-label">Post-Stack Tools</span>
            <div style={{ display: 'flex', gap: 8 }}>
              <button
                type="button"
                className="btn"
                disabled={isBusy || !hasStackedResult}
                title={hasStackedResult ? 'Open Background Extraction' : 'Load or stack frames first'}
                style={{ flex: 1, height: 30, fontSize: 12 }}
                onClick={onOpenBackgroundExtraction}
              >
                <Sparkles size={13} strokeWidth={1.5} />
                Background…
              </button>
              <button
                type="button"
                className="btn"
                disabled={isBusy || !hasStackedResult}
                title={hasStackedResult ? 'Crop stacked image' : 'Stack frames first'}
                style={{ flex: 1, height: 30, fontSize: 12 }}
                onClick={onOpenCrop}
              >
                <Crop size={13} strokeWidth={1.5} />
                Crop…
              </button>
            </div>
          </div>
        </div>

        <div
          style={{
            borderTop: '1px solid var(--border-subtle)',
            paddingTop: 10,
            marginTop: 6,
          }}
        >
          <button
            type="button"
            className="advanced-toggle"
            onClick={() => setShowExportOptions((v) => !v)}
          >
            <span>Export Options</span>
            {showExportOptions ? (
              <ChevronDown size={14} strokeWidth={1.5} />
            ) : (
              <ChevronRight size={14} strokeWidth={1.5} />
            )}
          </button>

          {showExportOptions && (
            <div style={{ marginTop: 8 }}>
              <div className="toggle-row">
                <span className="toggle-label">Remove Light Pollution</span>
                <button
                  type="button"
                  role="switch"
                  aria-checked={settings.exportApplyBackgroundExtraction}
                  className={`toggle-switch ${
                    settings.exportApplyBackgroundExtraction ? 'on' : ''
                  }`}
                  onClick={() =>
                    onUpdateSettings({
                      exportApplyBackgroundExtraction: !settings.exportApplyBackgroundExtraction,
                    })
                  }
                >
                  <span className="toggle-thumb" />
                </button>
              </div>
              <div className="toggle-row">
                <span className="toggle-label">Apply Auto-Stretch</span>
                <button
                  type="button"
                  role="switch"
                  aria-checked={settings.exportApplyStretch}
                  className={`toggle-switch ${settings.exportApplyStretch ? 'on' : ''}`}
                  onClick={() =>
                    onUpdateSettings({ exportApplyStretch: !settings.exportApplyStretch })
                  }
                >
                  <span className="toggle-thumb" />
                </button>
              </div>
              <div
                style={{
                  fontSize: 11,
                  color: 'var(--text-tertiary)',
                  marginTop: 6,
                }}
              >
                Applied when clicking Export 16-bit TIFF in the toolbar.
              </div>
            </div>
          )}
        </div>
      </div>

      <div className="panel-footer" style={{ display: 'flex', gap: 8 }}>
        <button
          type="button"
          className="btn btn-primary"
          style={{ flex: 1 }}
          disabled={!canStack || isBusy}
          onClick={onStartStack}
        >
          <Layers size={16} strokeWidth={1.75} />
          Stack
        </button>
        <button
          type="button"
          className="btn"
          style={{ height: 38, padding: '0 12px', borderRadius: 'var(--radius-md)' }}
          disabled={!hasStackedResult || isBusy}
          title={hasStackedResult ? 'Export 16-bit TIFF' : 'Stack frames first'}
          onClick={onExport}
        >
          <Download size={15} strokeWidth={1.5} />
          Export
        </button>
      </div>
    </aside>
  );
};
