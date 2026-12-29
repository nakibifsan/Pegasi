import React from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { ArrowUpRight, Sparkles, X } from 'lucide-react';
import type { ReleaseInfo } from '../core/updateChecker';
import { SPRING_SNAPPY } from './LiquidUI';

interface UpdateModalProps {
  release: ReleaseInfo | null;
  currentVersion: string;
  onUpdate: () => void;
  onLater: () => void;
}

export const UpdateModal: React.FC<UpdateModalProps> = ({
  release,
  currentVersion,
  onUpdate,
  onLater,
}) => {
  return (
    <AnimatePresence>
      {release && (
        <motion.div
          className="update-modal-backdrop"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          onClick={onLater}
          role="dialog"
          aria-modal="true"
          aria-labelledby="update-modal-title"
        >
          <motion.div
            className="update-modal-card"
            initial={{ opacity: 0, scale: 0.94, y: 12 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.96, y: 8 }}
            transition={SPRING_SNAPPY}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="update-modal-header">
              <div className="update-modal-title-wrap">
                <span className="update-modal-icon">
                  <Sparkles size={15} strokeWidth={1.8} />
                </span>
                <div>
                  <h2 id="update-modal-title" className="update-modal-title">
                    Update Available
                  </h2>
                  <p className="update-modal-version">
                    v{currentVersion.replace(/^[vV]/, '')} → <strong>{release.tagName}</strong>
                  </p>
                </div>
              </div>
              <button
                type="button"
                className="btn btn-icon"
                aria-label="Close update notification"
                onClick={onLater}
                style={{ width: 28, height: 28 }}
              >
                <X size={14} strokeWidth={1.7} />
              </button>
            </div>

            <div className="update-modal-notes">{release.releaseNotes}</div>

            <div className="update-modal-actions">
              <button type="button" className="btn" style={{ flex: 1, height: 36 }} onClick={onLater}>
                Later
              </button>
              <button
                type="button"
                className="btn btn-primary"
                style={{ flex: 1, height: 36, fontSize: 13 }}
                onClick={onUpdate}
              >
                <span>Update</span>
                <ArrowUpRight size={14} strokeWidth={2} />
              </button>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
};
