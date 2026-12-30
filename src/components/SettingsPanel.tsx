import React from 'react';
import { motion } from 'framer-motion';
import { Crop, Download, Eraser, FlipHorizontal, Layers, Paintbrush, RefreshCw, Slash, Sparkles, Undo2, X } from 'lucide-react';
import type {
  DistortionMode,
  GroundStackMode,
  InterpolationMethod,
  QualitySensitivity,
  StackMethod,
  StackSettings,
} from '../types/stacking';
import { LiquidToggle, SegmentedControl, SPRING_SNAPPY } from './LiquidUI';

export type FreezeMaskTool = 'paint' | 'erase' | 'horizon';

interface SettingsPanelProps {
  settings: StackSettings;
  canStack: boolean;
  isBusy: boolean;
  hasStackedResult: boolean;
  readyFrameCount: number;
  includedFrameCount: number;
  badFrameCount: number;
  checkFrameCount: number;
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
  onAnalyzeQuality: () => void;
  onOpenBackgroundExtraction: () => void;
  onOpenCrop: () => void;
  onExport: () => void;
  onStartStack: () => void;
  onClose?: () => void;
  appVersion: string;
  showUpdateCheck: boolean;
  isCheckingUpdates: boolean;
  updateCheckMessage: string | null;
  onCheckForUpdates: () => void;
}

export const SettingsPanel: React.FC<SettingsPanelProps> = ({
  settings,
  canStack,
  isBusy,
  hasStackedResult,
  readyFrameCount,
  includedFrameCount,
  badFrameCount,
  checkFrameCount,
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
  onAnalyzeQuality,
  onOpenBackgroundExtraction,
  onOpenCrop,
  onExport,
  onStartStack,
  onClose,
  appVersion,
  showUpdateCheck,
  isCheckingUpdates,
  updateCheckMessage,
  onCheckForUpdates,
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
              { id: 'kappa-sigma', label: 'Sigma' },
            ]}
          />
        </div>

        {settings.stackMethod === 'kappa-sigma' && (
          <div className="setting-group">
            <div style={{ marginBottom: 8 }}>
              <div className="number-row" style={{ padding: '2px 0' }}>
                <span className="toggle-label">Low Sigma (σ)</span>
                <span style={{ fontSize: 11, color: 'var(--text-secondary)', fontVariantNumeric: 'tabular-nums' }}>
                  {settings.kappaLow.toFixed(1)}
                </span>
              </div>
              <input
                type="range"
                min={1.0}
                max={6.0}
                step={0.1}
                disabled={isBusy}
                value={settings.kappaLow}
                onChange={(e) => {
                  const v = Number(e.target.value);
                  onUpdateSettings({ kappaLow: v, kappa: v });
                }}
                style={{ width: '100%', accentColor: 'var(--accent)' }}
              />
            </div>
            <div style={{ marginBottom: 8 }}>
              <div className="number-row" style={{ padding: '2px 0' }}>
                <span className="toggle-label">High Sigma (σ)</span>
                <span style={{ fontSize: 11, color: 'var(--text-secondary)', fontVariantNumeric: 'tabular-nums' }}>
                  {settings.kappaHigh.toFixed(1)}
                </span>
              </div>
              <input
                type="range"
                min={1.0}
                max={6.0}
                step={0.1}
                disabled={isBusy}
                value={settings.kappaHigh}
                onChange={(e) => onUpdateSettings({ kappaHigh: Number(e.target.value) })}
                style={{ width: '100%', accentColor: 'var(--accent)' }}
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
            {includedFrameCount > 0 && includedFrameCount < 8 && (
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
                Fewer than 8 frames selected ({includedFrameCount}). Sigma clipping rejection may be unreliable.
              </div>
            )}
          </div>
        )}

        <div className="setting-group">
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 7 }}>
            <span className="setting-label" style={{ marginBottom: 0 }}>Frame Quality</span>
            {readyFrameCount > 0 && (
              <button
                type="button"
                className="btn"
                disabled={isBusy}
                style={{ height: 22, padding: '0 8px', fontSize: 10.5 }}
                onClick={onAnalyzeQuality}
              >
                Re-check
              </button>
            )}
          </div>
          <SegmentedControl
            layoutId="quality-sensitivity-seg"
            disabled={isBusy}
            value={settings.qualitySensitivity}
            onChange={(s: QualitySensitivity) => onUpdateSettings({ qualitySensitivity: s })}
            options={[
              { id: 'relaxed', label: 'Good' },
              { id: 'normal', label: 'Normal' },
              { id: 'strict', label: 'Best' },
            ]}
          />
          <div style={{ marginTop: 8 }}>
            <LiquidToggle
              label="Exclude bad frames"
              checked={settings.excludeRedFrames}
              disabled={isBusy}
              hint="Auto-exclude strongly flagged Bad frames (manual choices always win)"
              onChange={(v) => onUpdateSettings({ excludeRedFrames: v })}
            />
          </div>
          <div style={{ marginTop: 4 }}>
            <div className="number-row" style={{ padding: '2px 0' }}>
              <span style={{ fontSize: 11, color: 'var(--text-secondary)' }}>Stack best %</span>
              <span
                style={{
                  fontSize: 11,
                  color: 'var(--text-secondary)',
                  fontVariantNumeric: 'tabular-nums',
                }}
              >
                {settings.stackBestPercent}%
              </span>
            </div>
            <input
              type="range"
              min={10}
              max={100}
              step={5}
              disabled={isBusy}
              value={settings.stackBestPercent}
              onChange={(e) => onUpdateSettings({ stackBestPercent: Number(e.target.value) })}
              style={{ width: '100%', accentColor: 'var(--accent)' }}
            />
            {readyFrameCount > 0 && (
              <div
                style={{
                  marginTop: 4,
                  fontSize: 11,
                  color: 'var(--text-secondary)',
                  fontVariantNumeric: 'tabular-nums',
                  display: 'flex',
                  justifyContent: 'space-between',
                }}
              >
                <span>
                  Using {includedFrameCount} of {readyFrameCount} frames
                </span>
                {(badFrameCount > 0 || checkFrameCount > 0) && (
                  <span style={{ display: 'inline-flex', gap: 6 }}>
                    {badFrameCount > 0 && (
                      <span style={{ color: 'var(--danger)' }}>{badFrameCount} bad</span>
                    )}
                    {checkFrameCount > 0 && (
                      <span style={{ color: 'var(--warning)' }}>{checkFrameCount} check</span>
                    )}
                  </span>
                )}
              </div>
            )}
          </div>
        </div>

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

              <LiquidToggle
                label="Preview Mask"
                checked={showMaskOverlay}
                onChange={onToggleShowMaskOverlay}
              />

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

          <div
            className="desktop-only"
            style={{
              marginTop: 14,
              paddingTop: 12,
              borderTop: '1px solid var(--border-subtle)',
              flexDirection: 'column',
            }}
          >
            <span className="setting-label">Export Options (16-bit TIFF)</span>
            <LiquidToggle
              label="Remove Light Pollution"
              checked={settings.exportApplyBackgroundExtraction}
              disabled={isBusy}
              hint="Apply quick background extraction to the exported TIFF"
              onChange={(v) => onUpdateSettings({ exportApplyBackgroundExtraction: v })}
            />
            <LiquidToggle
              label="Apply Auto-Stretch"
              checked={settings.exportApplyStretch}
              disabled={isBusy}
              hint="Bake the preview stretch into the exported TIFF"
              onChange={(v) => onUpdateSettings({ exportApplyStretch: v })}
            />
          </div>

          {showUpdateCheck && (
            <div
              style={{
                marginTop: 14,
                paddingTop: 12,
                borderTop: '1px solid var(--border-subtle)',
                display: 'flex',
                flexDirection: 'column',
                gap: 6,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                <span style={{ fontSize: 11.5, color: 'var(--text-secondary)', fontVariantNumeric: 'tabular-nums' }}>
                  Version v{appVersion.replace(/^[vV]/, '')}
                </span>
                <button
                  type="button"
                  className="btn"
                  disabled={isCheckingUpdates}
                  style={{ height: 28, padding: '0 10px', fontSize: 11.5 }}
                  onClick={onCheckForUpdates}
                >
                  <RefreshCw size={12} strokeWidth={1.7} />
                  {isCheckingUpdates ? 'Checking…' : 'Check for updates'}
                </button>
              </div>
              {updateCheckMessage && (
                <div
                  role="status"
                  style={{
                    fontSize: 11,
                    color: updateCheckMessage.includes("Couldn't")
                      ? 'var(--danger)'
                      : 'var(--success)',
                  }}
                >
                  {updateCheckMessage}
                </div>
              )}
            </div>
          )}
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
