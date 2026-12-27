import React, { useRef, useState } from 'react';
import { Download, Images, Layers, Paintbrush, SlidersHorizontal } from 'lucide-react';

export type MobileTab = 'frames' | 'settings' | 'mask' | 'export';

interface MobileBottomNavProps {
  activeTab: MobileTab | null;
  canStack: boolean;
  isBusy: boolean;
  frameCount: number;
  onSelectTab: (tab: MobileTab) => void;
  onStartStack: () => void;
}

export const MobileBottomNav: React.FC<MobileBottomNavProps> = ({
  activeTab,
  canStack,
  isBusy,
  frameCount,
  onSelectTab,
  onStartStack,
}) => {
  const tabs: Array<{ id: MobileTab; label: string; icon: React.ReactNode }> = [
    {
      id: 'frames',
      label: frameCount > 0 ? `Frames (${frameCount})` : 'Frames',
      icon: <Images size={18} strokeWidth={1.6} />,
    },
    {
      id: 'settings',
      label: 'Settings',
      icon: <SlidersHorizontal size={18} strokeWidth={1.6} />,
    },
    {
      id: 'mask',
      label: 'Mask',
      icon: <Paintbrush size={18} strokeWidth={1.6} />,
    },
    {
      id: 'export',
      label: 'Export',
      icon: <Download size={18} strokeWidth={1.6} />,
    },
  ];

  return (
    <nav className="mobile-bottom-bar mobile-only" aria-label="Mobile Navigation">
      <div className="mobile-tabs">
        {tabs.map((t) => (
          <button
            key={t.id}
            type="button"
            className={`mobile-tab-btn ${activeTab === t.id ? 'active' : ''}`}
            onClick={() => onSelectTab(t.id)}
          >
            {t.icon}
            <span>{t.label}</span>
          </button>
        ))}
      </div>

      <button
        type="button"
        className="mobile-stack-btn"
        disabled={!canStack || isBusy}
        onClick={onStartStack}
      >
        <Layers size={16} strokeWidth={1.8} />
        Stack
      </button>
    </nav>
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
  const [heightVh, setHeightVh] = useState(56);
  const dragRef = useRef<{ startY: number; startH: number } | null>(null);

  if (!open) return null;

  const handleTouchStart = (e: React.PointerEvent<HTMLDivElement>) => {
    dragRef.current = { startY: e.clientY, startH: heightVh };
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const handleTouchMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragRef.current) return;
    const dy = dragRef.current.startY - e.clientY;
    const deltaVh = (dy / window.innerHeight) * 100;
    const next = Math.max(20, Math.min(88, dragRef.current.startH + deltaVh));
    setHeightVh(next);
  };

  const handleTouchEnd = () => {
    if (!dragRef.current) return;
    if (heightVh < 32) {
      setHeightVh(56);
      onClose();
    } else if (heightVh > 70) {
      setHeightVh(84);
    } else {
      setHeightVh(56);
    }
    dragRef.current = null;
  };

  return (
    <>
      <div className="sheet-backdrop mobile-only" onClick={onClose} />
      <div
        className="bottom-sheet mobile-only"
        style={{ height: `${heightVh}dvh` }}
        role="dialog"
        aria-modal="true"
      >
        <div
          className="sheet-handle-area"
          onPointerDown={handleTouchStart}
          onPointerMove={handleTouchMove}
          onPointerUp={handleTouchEnd}
        >
          <div className="sheet-handle-pill" />
        </div>
        {children}
      </div>
    </>
  );
};
