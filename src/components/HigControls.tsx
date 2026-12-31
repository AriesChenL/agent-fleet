import React, { useLayoutEffect, useRef, useState } from 'react';

interface HigSwitchProps {
  checked: boolean;
  onChange: (next: boolean) => void;
  disabled?: boolean;
  ariaLabel?: string;
}

export const HigSwitch: React.FC<HigSwitchProps> = ({
  checked,
  onChange,
  disabled = false,
  ariaLabel,
}) => (
  <button
    type="button"
    role="switch"
    aria-checked={checked}
    aria-label={ariaLabel}
    disabled={disabled}
    data-checked={checked ? 'true' : 'false'}
    onClick={(e) => {
      e.stopPropagation();
      if (!disabled) onChange(!checked);
    }}
    className="hig-switch"
  >
    <span className="hig-switch-thumb" />
  </button>
);

export interface SegmentedOption<T extends string> {
  value: T;
  label?: React.ReactNode;
  icon?: React.ReactNode;
  title?: string;
  activeTint?: string;
  activeColor?: string;
}

interface HigSegmentedControlProps<T extends string> {
  value: T;
  options: Array<SegmentedOption<T>>;
  onChange: (value: T) => void;
  size?: 'sm' | 'md';
  className?: string;
}

export function HigSegmentedControl<T extends string>({
  value,
  options,
  onChange,
  size = 'md',
  className = '',
}: HigSegmentedControlProps<T>) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const btnRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const [indicator, setIndicator] = useState<{ left: number; width: number; ready: boolean }>({
    left: 0,
    width: 0,
    ready: false,
  });

  const activeOpt = options.find((o) => o.value === value);

  const measure = () => {
    const el = btnRefs.current[value];
    if (!el) return;
    setIndicator({
      left: el.offsetLeft,
      width: el.offsetWidth,
      ready: true,
    });
  };

  useLayoutEffect(() => {
    measure();
    const container = containerRef.current;
    if (!container) return;
    const obs = new ResizeObserver(() => measure());
    obs.observe(container);
    return () => obs.disconnect();
  }, [value, options.length]);

  return (
    <div
      ref={containerRef}
      className={`relative inline-flex items-center rounded-full p-0.5 select-none ${className}`}
      style={{
        background: 'var(--hig-glass-pill)',
        border: '1px solid var(--hig-hairline)',
      }}
    >
      {/* Gliding Specular Active Pill */}
      {indicator.ready && indicator.width > 0 && (
        <span
          aria-hidden="true"
          className="absolute top-0.5 bottom-0.5 rounded-full pointer-events-none"
          style={{
            left: 0,
            width: indicator.width,
            transform: `translateX(${indicator.left}px)`,
            background: activeOpt?.activeTint ?? 'var(--hig-surface-elevated)',
            boxShadow: 'var(--hig-shadow-segment)',
            transition:
              'transform 260ms var(--hig-spring-snappy), width 260ms var(--hig-spring-snappy), background-color 180ms ease',
          }}
        />
      )}

      {options.map((opt) => {
        const active = opt.value === value;
        const paddingClass =
          opt.label == null
            ? size === 'sm'
              ? 'w-6 h-6'
              : 'w-7 h-7'
            : size === 'sm'
            ? 'px-2.5 py-1 text-[11px]'
            : 'px-3.5 py-1.5 text-[12px]';
        return (
          <button
            key={opt.value}
            ref={(node) => {
              btnRefs.current[opt.value] = node;
            }}
            type="button"
            title={opt.title}
            onClick={() => onChange(opt.value)}
            className={`relative z-10 rounded-full font-medium inline-flex items-center justify-center gap-1.5 transition-colors duration-150 cursor-pointer ${paddingClass}`}
            style={{
              color: active
                ? opt.activeColor ?? 'var(--hig-label-primary)'
                : 'var(--hig-label-secondary)',
            }}
          >
            {opt.icon}
            {opt.label}
          </button>
        );
      })}
    </div>
  );
}
