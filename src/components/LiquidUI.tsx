import React, { useId } from 'react';
import { motion } from 'framer-motion';

export const SPRING_SNAPPY = {
  type: 'spring' as const,
  stiffness: 480,
  damping: 36,
  mass: 0.8,
};

export const SPRING_GENTLE = {
  type: 'spring' as const,
  stiffness: 340,
  damping: 32,
};

export interface SegmentedOption<T extends string> {
  id: T;
  label: React.ReactNode;
  disabled?: boolean;
  title?: string;
  className?: string;
}

interface SegmentedControlProps<T extends string> {
  layoutId: string;
  options: Array<SegmentedOption<T>>;
  value: T;
  disabled?: boolean;
  onChange: (value: T) => void;
  style?: React.CSSProperties;
}

export function SegmentedControl<T extends string>({
  layoutId,
  options,
  value,
  disabled,
  onChange,
  style,
}: SegmentedControlProps<T>) {
  const instanceId = useId();
  const effectiveLayoutId = `${layoutId}-${instanceId}`;
  return (
    <div className="segmented" style={style}>
      {options.map((opt) => {
        const active = opt.id === value;
        const isDisabled = disabled || opt.disabled;
        return (
          <button
            key={opt.id}
            type="button"
            title={opt.title}
            disabled={isDisabled}
            className={`segmented-item ${active ? 'active' : ''}${opt.className ? ` ${opt.className}` : ''}`}
            onClick={() => !isDisabled && onChange(opt.id)}
          >
            {active && (
              <motion.span
                layoutId={effectiveLayoutId}
                className="segmented-indicator"
                transition={SPRING_SNAPPY}
              />
            )}
            <span className="segmented-label">{opt.label}</span>
          </button>
        );
      })}
    </div>
  );
}

interface LiquidToggleProps {
  label: string;
  checked: boolean;
  disabled?: boolean;
  hint?: string;
  onChange: (next: boolean) => void;
}

export const LiquidToggle: React.FC<LiquidToggleProps> = ({
  label,
  checked,
  disabled,
  hint,
  onChange,
}) => {
  return (
    <div className="toggle-row" title={hint}>
      <span className="toggle-label">{label}</span>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        disabled={disabled}
        className={`toggle-switch ${checked ? 'on' : ''}`}
        onClick={() => !disabled && onChange(!checked)}
      >
        <motion.span
          className="toggle-thumb"
          animate={{ x: checked ? 16 : 0 }}
          transition={SPRING_SNAPPY}
        />
      </button>
    </div>
  );
};
