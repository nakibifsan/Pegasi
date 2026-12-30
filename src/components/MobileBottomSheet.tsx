import React, { useState } from 'react';
import { AnimatePresence, motion, type PanInfo } from 'framer-motion';
import { Crop, Download, Images, Layers, Sparkles } from 'lucide-react';
import { SPRING_GENTLE } from './LiquidUI';

export type MobileTab = 'frames' | 'settings' | 'bg' | 'crop' | 'export';

interface MobileBottomNavProps {
  activeTab: MobileTab | null;
  hasEditableImage: boolean;
  isBusy: boolean;
  frameCount: number;
  onSelectTab: (tab: MobileTab) => void;
}

export const MobileBottomNav: React.FC<MobileBottomNavProps> = ({
  activeTab,
  hasEditableImage,
  isBusy,
  frameCount,
  onSelectTab,
}) => {
  const tabs: Array<{
    id: MobileTab;
    label: string;
    icon: React.ReactNode;
    disabled?: boolean;
  }> = [
    {
      id: 'frames',
      label: frameCount > 0 ? `Frames (${frameCount})` : 'Frames',
      icon: <Images size={17} strokeWidth={1.6} />,
    },
    {
      id: 'settings',
      label: 'Stack',
      icon: <Layers size={17} strokeWidth={1.6} />,
    },
    {
      id: 'bg',
      label: 'BG',
      icon: <Sparkles size={17} strokeWidth={1.6} />,
      disabled: isBusy || !hasEditableImage,
    },
    {
      id: 'crop',
      label: 'Crop',
      icon: <Crop size={17} strokeWidth={1.6} />,
      disabled: isBusy || !hasEditableImage,
    },
    {
      id: 'export',
      label: 'Export',
      icon: <Download size={17} strokeWidth={1.6} />,
    },
  ];

  return (
    <div className="mobile-bottom-wrap mobile-only">
      <nav className="mobile-bottom-bar" aria-label="Mobile Navigation">
        <div className="mobile-tabs">
          {tabs.map((t) => (
            <button
              key={t.id}
              type="button"
              disabled={t.disabled}
              className={`mobile-tab-btn ${activeTab === t.id ? 'active' : ''}`}
              style={t.disabled ? { opacity: 0.38 } : undefined}
              onClick={() => onSelectTab(t.id)}
            >
              {t.icon}
              <span>{t.label}</span>
            </button>
          ))}
        </div>
      </nav>
    </div>
  );
};

interface DraggableBottomSheetProps {
  open: boolean;
  onClose: () => void;
  children: React.ReactNode;
}

export const DraggableBottomSheet: React.FC<DraggableBottomSheetProps> = ({
  open,
  onClose,
  children,
}) => {
  const [expanded, setExpanded] = useState(false);

  const handleDragEnd = (_: MouseEvent | TouchEvent | PointerEvent, info: PanInfo) => {
    if (info.offset.y > 90 || info.velocity.y > 450) {
      setExpanded(false);
      onClose();
    } else if (info.offset.y < -70 || info.velocity.y < -400) {
      setExpanded(true);
    }
  };

  return (
    <AnimatePresence>
      {open && (
        <>
          <motion.div
            key="sheet-backdrop"
            className="sheet-backdrop mobile-only"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.18 }}
            onClick={() => {
              setExpanded(false);
              onClose();
            }}
          />
          <motion.div
            key="sheet-panel"
            className="bottom-sheet mobile-only"
            style={{
              height: expanded ? '84dvh' : '58dvh',
              maxHeight: 'calc(100dvh - 16px - env(safe-area-inset-top, 0px))',
            }}
            initial={{ y: '100%' }}
            animate={{ y: 0 }}
            exit={{ y: '100%' }}
            transition={SPRING_GENTLE}
            drag="y"
            dragConstraints={{ top: 0, bottom: 320 }}
            dragElastic={0.18}
            onDragEnd={handleDragEnd}
            role="dialog"
            aria-modal="true"
          >
            <div className="sheet-handle-area">
              <div className="sheet-handle-pill" />
            </div>
            <div className="bottom-sheet-scroll">{children}</div>
          </motion.div>
        </>
      )}
    </AnimatePresence>
  );
};
