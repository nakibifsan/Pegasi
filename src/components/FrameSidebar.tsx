import React, { useRef, useState } from 'react';
import { CheckSquare, Plus, Square, Star, Trash2, Upload, X } from 'lucide-react';
import type { CalibrationType, FrameItem } from '../types/stacking';

interface FrameSidebarProps {
  frames: FrameItem[];
  selectedFrameId: string | null;
  isBusy: boolean;
  biasFiles: File[];
  darkFiles: File[];
  flatFiles: File[];
  onAddFiles: (files: FileList | File[]) => void;
  onAddCalibrationFiles: (type: CalibrationType, files: FileList | File[]) => void;
  onClearCalibrationFiles: (type: CalibrationType) => void;
  onSelectFrame: (id: string) => void;
  onToggleInclude: (id: string) => void;
  onSetReference: (id: string) => void;
  onRemoveFrame: (id: string) => void;
  onClearAll: () => void;
  onClose?: () => void;
}

export const FrameSidebar: React.FC<FrameSidebarProps> = ({
  frames,
  selectedFrameId,
  isBusy,
  biasFiles,
  darkFiles,
  flatFiles,
  onAddFiles,
  onAddCalibrationFiles,
  onClearCalibrationFiles,
  onSelectFrame,
  onToggleInclude,
  onSetReference,
  onRemoveFrame,
  onClearAll,
  onClose,
}) => {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const biasInputRef = useRef<HTMLInputElement>(null);
  const darkInputRef = useRef<HTMLInputElement>(null);
  const flatInputRef = useRef<HTMLInputElement>(null);
  const [isDragging, setIsDragging] = useState(false);

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
    if (!isBusy && e.dataTransfer.files.length > 0) {
      onAddFiles(e.dataTransfer.files);
    }
  };

  const includedCount = frames.filter((f) => f.included).length;

  return (
    <aside className="panel" aria-label="Frames">
      <div className="panel-header">
        <span className="panel-title">
          Frames {frames.length > 0 ? `(${includedCount}/${frames.length})` : ''}
        </span>
        <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
          {frames.length > 0 && (
            <button
              className="btn btn-icon"
              title="Clear all frames"
              disabled={isBusy}
              onClick={onClearAll}
              style={{ width: 26, height: 26 }}
            >
              <Trash2 size={14} strokeWidth={1.5} />
            </button>
          )}
          {onClose && (
            <button
              type="button"
              className="btn btn-icon"
              title="Close panel ([)"
              onClick={onClose}
              style={{ width: 26, height: 26 }}
            >
              <X size={14} strokeWidth={1.6} />
            </button>
          )}
        </div>
      </div>

      <div className="panel-body">
        <input
          ref={fileInputRef}
          type="file"
          multiple
          accept=".tif,.tiff,.jpg,.jpeg,.png,.nef,.cr2,.cr3,.arw,.dng,.raf,.orf,.rw2,.pef,.srw,image/tiff,image/jpeg,image/png"
          style={{ display: 'none' }}
          onChange={(e) => {
            if (e.target.files && e.target.files.length > 0) {
              onAddFiles(e.target.files);
              e.target.value = '';
            }
          }}
        />

        <button
          type="button"
          className="btn mobile-only"
          disabled={isBusy}
          onClick={() => fileInputRef.current?.click()}
          style={{ width: '100%', marginBottom: frames.length > 0 ? 12 : 0 }}
        >
          <Upload size={16} strokeWidth={1.6} />
          Select Frames (TIFF, RAW, JPG, PNG)
        </button>

        <div
          className={`dropzone desktop-only ${isDragging ? 'dragging' : ''}`}
          onClick={() => !isBusy && fileInputRef.current?.click()}
          onDragOver={(e) => {
            e.preventDefault();
            if (!isBusy) setIsDragging(true);
          }}
          onDragLeave={() => setIsDragging(false)}
          onDrop={handleDrop}
          style={{ marginBottom: frames.length > 0 ? 12 : 0 }}
        >
          <Upload size={18} strokeWidth={1.5} style={{ marginBottom: 6, opacity: 0.75 }} />
          <div style={{ fontSize: 12, fontWeight: 500, color: 'var(--text-primary)' }}>
            Drop TIFF, RAW, JPG, or PNG frames
          </div>
          <div style={{ fontSize: 11, marginTop: 2 }}>or click to browse</div>
        </div>

        <div className="frame-list">
          {frames.map((frame) => {
            const isSelected = frame.id === selectedFrameId;
            return (
              <div
                key={frame.id}
                className={`frame-row ${isSelected ? 'selected' : ''} ${
                  !frame.included ? 'excluded' : ''
                }`}
                onClick={() => onSelectFrame(frame.id)}
              >
                <button
                  type="button"
                  title={frame.included ? 'Exclude frame' : 'Include frame'}
                  disabled={isBusy}
                  onClick={(e) => {
                    e.stopPropagation();
                    onToggleInclude(frame.id);
                  }}
                  style={{
                    background: 'none',
                    border: 'none',
                    padding: 0,
                    cursor: isBusy ? 'not-allowed' : 'pointer',
                    color: frame.included ? 'var(--accent)' : 'var(--text-tertiary)',
                    display: 'flex',
                  }}
                >
                  {frame.included ? (
                    <CheckSquare size={16} strokeWidth={1.5} />
                  ) : (
                    <Square size={16} strokeWidth={1.5} />
                  )}
                </button>

                <div className="frame-info">
                  <div className="frame-name" title={frame.name} style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                    <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {frame.name}
                    </span>
                    {frame.quality?.flag === 'bad' && (
                      <span
                        className="quality-badge quality-bad"
                        title={frame.quality.reasons.join(' · ') || 'Poor quality frame'}
                      >
                        Bad
                      </span>
                    )}
                    {frame.quality?.flag === 'check' && (
                      <span
                        className="quality-badge quality-check"
                        title={frame.quality.reasons.join(' · ') || 'Borderline quality frame'}
                      >
                        Check
                      </span>
                    )}
                  </div>
                  <div className="frame-meta">
                    {frame.status === 'analyzing' && <span>Analyzing…</span>}
                    {frame.status === 'error' && (
                      <span style={{ color: 'var(--danger)' }}>
                        {frame.error || 'Error'}
                      </span>
                    )}
                    {frame.status !== 'analyzing' && frame.status !== 'error' && (
                      <>
                        <span>
                          {frame.starCount !== null ? `${frame.starCount} stars` : 'Pending'}
                        </span>
                        {frame.fwhm !== null && (
                          <span>FWHM {frame.fwhm.toFixed(2)}px</span>
                        )}
                        {frame.qualityMetrics?.medianEccentricity != null &&
                          frame.qualityMetrics.medianEccentricity >= 0.45 && (
                            <span>ecc {frame.qualityMetrics.medianEccentricity.toFixed(2)}</span>
                          )}
                      </>
                    )}
                  </div>
                  {frame.quality && frame.quality.reasons.length > 0 && (
                    <div
                      className={`quality-reason ${
                        frame.quality.flag === 'bad' ? 'quality-reason-bad' : 'quality-reason-check'
                      }`}
                      title={frame.quality.reasons.join(' · ')}
                    >
                      {frame.quality.reasons[0]}
                    </div>
                  )}
                </div>

                <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>
                  {frame.isReference ? (
                    <span className="ref-badge" title="Reference frame">
                      <Star size={10} strokeWidth={2} fill="currentColor" />
                      REF
                    </span>
                  ) : (
                    <button
                      type="button"
                      title="Set as reference frame"
                      disabled={isBusy}
                      onClick={(e) => {
                        e.stopPropagation();
                        onSetReference(frame.id);
                      }}
                      style={{
                        background: 'none',
                        border: 'none',
                        minWidth: 30,
                        minHeight: 30,
                        padding: 4,
                        cursor: isBusy ? 'not-allowed' : 'pointer',
                        color: 'var(--text-tertiary)',
                        display: 'inline-flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        borderRadius: 999,
                      }}
                    >
                      <Star size={14} strokeWidth={1.5} />
                    </button>
                  )}

                  <button
                    type="button"
                    title="Remove frame"
                    disabled={isBusy}
                    onClick={(e) => {
                      e.stopPropagation();
                      onRemoveFrame(frame.id);
                    }}
                    style={{
                      background: 'none',
                      border: 'none',
                      minWidth: 30,
                      minHeight: 30,
                      padding: 4,
                      cursor: isBusy ? 'not-allowed' : 'pointer',
                      color: 'var(--text-tertiary)',
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      borderRadius: 999,
                    }}
                  >
                    <X size={14} strokeWidth={1.6} />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      <div className="panel-footer" style={{ paddingTop: 10, paddingBottom: 12 }}>
        <div
          className="panel-title"
          style={{ marginBottom: 8, fontSize: 11 }}
        >
          Calibration Frames
        </div>

        {(
          [
            { type: 'bias' as CalibrationType, label: 'Bias', files: biasFiles, ref: biasInputRef },
            { type: 'dark' as CalibrationType, label: 'Dark', files: darkFiles, ref: darkInputRef },
            { type: 'flat' as CalibrationType, label: 'Flat', files: flatFiles, ref: flatInputRef },
          ] as const
        ).map((cal) => (
          <div
            key={cal.type}
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              padding: '4px 0',
              fontSize: 12,
            }}
          >
            <input
              ref={cal.ref}
              type="file"
              multiple
              accept=".tif,.tiff,.jpg,.jpeg,.png,.nef,.cr2,.cr3,.arw,.dng,.raf,.orf,.rw2,.pef,.srw,image/tiff,image/jpeg,image/png"
              style={{ display: 'none' }}
              onChange={(e) => {
                if (e.target.files && e.target.files.length > 0) {
                  onAddCalibrationFiles(cal.type, e.target.files);
                  e.target.value = '';
                }
              }}
            />
            <span style={{ color: 'var(--text-secondary)' }}>
              {cal.label}{' '}
              <span style={{ color: cal.files.length > 0 ? 'var(--accent)' : 'var(--text-tertiary)' }}>
                ({cal.files.length})
              </span>
            </span>
            <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
              {cal.files.length > 0 && (
                <button
                  type="button"
                  className="btn btn-icon"
                  disabled={isBusy}
                  title={`Clear ${cal.label} frames`}
                  style={{ width: 22, height: 22 }}
                  onClick={() => onClearCalibrationFiles(cal.type)}
                >
                  <X size={12} strokeWidth={1.5} />
                </button>
              )}
              <button
                type="button"
                className="btn"
                disabled={isBusy}
                style={{ height: 24, padding: '0 8px', fontSize: 11 }}
                onClick={() => cal.ref.current?.click()}
              >
                <Plus size={12} strokeWidth={1.5} />
                Add
              </button>
            </div>
          </div>
        ))}
      </div>
    </aside>
  );
};
