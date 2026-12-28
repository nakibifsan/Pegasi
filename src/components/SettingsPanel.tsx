import React from 'react';
import { motion } from 'framer-motion';
import { Crop, Download, Eraser, FlipHorizontal, Layers, Paintbrush, Slash, Sparkles, Undo2, X } from 'lucide-react';
import type { DistortionMode, GroundStackMode, InterpolationMethod, StackMethod, StackSettings } from '../types/stacking';
import { LiquidToggle, SegmentedControl, SPRING_SNAPPY } from './LiquidUI';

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
  onClose?: () => void;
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
  onClose,
}) => {
  return (
    <aside className="panel panel-animate" aria-label="Settings">
      <div className="panel-header">
        <span className="panel-title">Settings</span>
        {onClose && (
          <button
            type="button"
            className="btn btn-icon"
            title="Close panel (])"
            onClick={onClose}
            style={{ width: 26, height: 26 }}
          >
            <X size={14} strokeWidth={1.6} />
          </button>
        )}
      </div>

      <div className="panel-body">
        <div className="setting-group">
          <span className="setting-label">Stacking Method</span>
          <SegmentedControl
            layoutId="stack-method-seg"
            disabled={isBusy}
            value={settings.stackMethod}
            onChange={(m: StackMethod) => onUpdateSettings({ stackMethod: m })}
            options={[
              { id: 'average', label: 'Average' },
              { id: 'median', label: 'Median' },
              { id: 'kappa-sigma', label: 'Kappa-σ' },
            ]}
          />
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
          <SegmentedControl
            layoutId="resampling-seg"
            disabled={isBusy}
            value={settings.interpolation}
            onChange={(m: InterpolationMethod) => onUpdateSettings({ interpolation: m })}
            options={[
              { id: 'bilinear', label: 'Bilinear' },
              { id: 'lanczos', label: 'Lanczos-3' },
            ]}
          />
        </div>

        <div className="setting-group">
          <LiquidToggle
            label="Freeze Ground"
            checked={settings.freezeGround}
            disabled={isBusy}
            hint="Align stars while keeping tripod foreground sharp"
            onChange={(v) => onUpdateSettings({ freezeGround: v })}
          />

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

          <LiquidToggle
            label="Auto-Stretch Preview"
            checked={settings.autoStretch}
            hint="Non-destructive preview stretch"
            onChange={(v) => onUpdateSettings({ autoStretch: v })}
          />

          {settings.autoStretch && (
            <div style={{ margin: '4px 0 8px' }}>
              <div className="number-row" style={{ padding: '2px 0' }}>
                <span style={{ fontSize: 11, color: 'var(--text-secondary)' }}>
                  Stretch Intensity
                </span>
                <span
                  style={{
                    fontSize: 11,
                    color: 'var(--text-secondary)',
                    fontVariantNumeric: 'tabular-nums',
                  }}
                >
                  {Math.round(settings.stretchIntensity * 100)}%
                </span>
              </div>
              <input
                type="range"
                min={0.05}
                max={0.5}
                step={0.01}
                value={settings.stretchIntensity}
                onChange={(e) =>
                  onUpdateSettings({ stretchIntensity: Number(e.target.value) })
                }
                style={{ width: '100%', accentColor: 'var(--accent)' }}
              />
            </div>
          )}

          <LiquidToggle
            label="Extract Background (LP)"
            checked={settings.removeLightPollution}
            hint="Quick light pollution preview removal"
            onChange={(v) => onUpdateSettings({ removeLightPollution: v })}
          />

          <div style={{ marginTop: 10 }}>
            <span className="setting-label">Distortion Correction (Untracked)</span>
            <SegmentedControl
              layoutId="distortion-seg"
              disabled={isBusy}
              value={settings.distortionCorrection}
              onChange={(m: DistortionMode) => onUpdateSettings({ distortionCorrection: m })}
              options={[
                { id: 'none', label: 'Off (Affine)' },
                { id: 'complex', label: 'Complex' },
              ]}
            />
            {settings.distortionCorrection === 'none' && (
              <div
                role="alert"
                style={{
                  marginTop: 8,
                  padding: '7px 10px',
                  borderRadius: 'var(--radius-sm)',
                  background: 'rgba(255, 214, 10, 0.12)',
                  border: '1px solid rgba(255, 214, 10, 0.35)',
                  color: 'var(--warning)',
                  fontSize: 11,
                  lineHeight: 1.4,
                }}
              >
                Warning: Turning off distortion correction will give poor stacking results on untracked or wide-angle shots.
              </div>
            )}
          </div>

          <div className="desktop-only" style={{ marginTop: 12, flexDirection: 'column' }}>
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
      </div>

      <div className="panel-footer" style={{ display: 'flex', gap: 8 }}>
        <motion.button
          type="button"
          whileTap={{ scale: 0.97 }}
          transition={SPRING_SNAPPY}
          className="btn btn-primary"
          style={{ flex: 1 }}
          disabled={!canStack || isBusy}
          onClick={onStartStack}
        >
          <Layers size={16} strokeWidth={1.75} />
          Stack
        </motion.button>
        <motion.button
          type="button"
          whileTap={{ scale: 0.97 }}
          transition={SPRING_SNAPPY}
          className="btn desktop-only"
          style={{ height: 38, padding: '0 14px' }}
          disabled={!hasStackedResult || isBusy}
          title={hasStackedResult ? 'Export 16-bit TIFF (Ctrl/Cmd+E)' : 'Load or stack frames first'}
          onClick={onExport}
        >
          <Download size={15} strokeWidth={1.5} />
          Export
        </motion.button>
      </div>
    </aside>
  );
};
