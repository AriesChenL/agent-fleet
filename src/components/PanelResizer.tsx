import React, { useCallback, useEffect, useRef, useState } from 'react';

interface PanelResizerProps {
  /** Which side's panel expands when dragging right ('left' = Sidebar, 'right' = Browser) */
  side: 'left' | 'right';
  /** Current pixel width of the controlled panel */
  width: number;
  /** Minimum allowed width */
  minWidth: number;
  /** Maximum allowed width (computed dynamically against sibling panels) */
  maxWidth: number;
  /** Default width restored on double-click */
  defaultWidth: number;
  /** Accessible label for the separator */
  label: string;
  onWidthChange: (nextWidth: number) => void;
  onDraggingChange?: (dragging: boolean) => void;
}

/**
 * Best-practice IDE/workspace vertical split handle (VS Code / Cursor / Linear ergonomics):
 * - Generous 10px invisible hit target right inside the panel gap (zero wasted layout space)
 * - 80ms hover-intent delay to avoid accidental flashes while crossing panels
 * - Luminous vertical track + centered tactile grip pill on hover/drag
 * - Pointer capture + body cursor lock for 60fps jitter-free dragging over WebGL terminals/WebViews
 * - Live floating pixel-width pill near cursor while dragging
 * - Double-click to smoothly restore default width
 */
export const PanelResizer: React.FC<PanelResizerProps> = ({
  side,
  width,
  minWidth,
  maxWidth,
  defaultWidth,
  label,
  onWidthChange,
  onDraggingChange,
}) => {
  const [hovered, setHovered] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [badgeY, setBadgeY] = useState<number | null>(null);

  const hoverTimerRef = useRef<number | null>(null);
  const trackRef = useRef<HTMLDivElement | null>(null);
  const dragStateRef = useRef<{
    startX: number;
    startWidth: number;
    minW: number;
    maxW: number;
  } | null>(null);

  const widthRef = useRef(width);
  widthRef.current = width;
  const maxWidthRef = useRef(maxWidth);
  maxWidthRef.current = maxWidth;
  const onWidthChangeRef = useRef(onWidthChange);
  onWidthChangeRef.current = onWidthChange;
  const onDraggingChangeRef = useRef(onDraggingChange);
  onDraggingChangeRef.current = onDraggingChange;

  useEffect(() => {
    return () => {
      if (hoverTimerRef.current) window.clearTimeout(hoverTimerRef.current);
      if (dragStateRef.current) {
        document.body.style.cursor = '';
        document.body.style.userSelect = '';
        onDraggingChangeRef.current?.(false);
      }
    };
  }, []);

  const handleMouseEnter = () => {
    if (hoverTimerRef.current) window.clearTimeout(hoverTimerRef.current);
    hoverTimerRef.current = window.setTimeout(() => {
      setHovered(true);
    }, 80);
  };

  const handleMouseLeave = () => {
    if (hoverTimerRef.current) {
      window.clearTimeout(hoverTimerRef.current);
      hoverTimerRef.current = null;
    }
    setHovered(false);
  };

  const updateBadgePosition = useCallback((clientY: number) => {
    const el = trackRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const relY = Math.max(28, Math.min(rect.height - 28, clientY - rect.top));
    setBadgeY(Math.round(relY));
  }, []);

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();

    const target = e.currentTarget;
    try {
      target.setPointerCapture(e.pointerId);
    } catch {
      // ignore if capture is unsupported
    }

    const effectiveMax = Math.max(minWidth, maxWidthRef.current);
    dragStateRef.current = {
      startX: e.clientX,
      startWidth: widthRef.current,
      minW: minWidth,
      maxW: effectiveMax,
    };

    setDragging(true);
    updateBadgePosition(e.clientY);
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
    onDraggingChangeRef.current?.(true);

    const onMove = (ev: PointerEvent) => {
      const st = dragStateRef.current;
      if (!st) return;
      const dx = ev.clientX - st.startX;
      const raw = side === 'left' ? st.startWidth + dx : st.startWidth - dx;
      const clamped = Math.max(st.minW, Math.min(st.maxW, Math.round(raw)));
      onWidthChangeRef.current(clamped);
      updateBadgePosition(ev.clientY);
    };

    const onEnd = () => {
      dragStateRef.current = null;
      setDragging(false);
      setBadgeY(null);
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
      onDraggingChangeRef.current?.(false);
      window.removeEventListener('pointermove', onMove, true);
      window.removeEventListener('pointerup', onEnd, true);
      window.removeEventListener('pointercancel', onEnd, true);
    };

    window.addEventListener('pointermove', onMove, true);
    window.addEventListener('pointerup', onEnd, true);
    window.addEventListener('pointercancel', onEnd, true);
  };

  const handleDoubleClick = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const clamped = Math.max(minWidth, Math.min(Math.max(minWidth, maxWidth), defaultWidth));
    onWidthChange(clamped);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const step = e.shiftKey ? 40 : 16;
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      e.preventDefault();
      const dir = e.key === 'ArrowRight' ? 1 : -1;
      const delta = side === 'left' ? dir * step : -dir * step;
      const clamped = Math.max(
        minWidth,
        Math.min(Math.max(minWidth, maxWidth), width + delta)
      );
      onWidthChange(clamped);
    } else if (e.key === 'Home') {
      e.preventDefault();
      onWidthChange(Math.max(minWidth, Math.min(Math.max(minWidth, maxWidth), defaultWidth)));
    }
  };

  const active = dragging || hovered;

  return (
    <div
      ref={trackRef}
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuenow={width}
      aria-valuemin={minWidth}
      aria-valuemax={Math.max(minWidth, maxWidth)}
      tabIndex={0}
      title={`${label}（左右拖拽缩放 · 双击恢复默认 ${defaultWidth}px）`}
      data-active={active ? 'true' : 'false'}
      data-dragging={dragging ? 'true' : 'false'}
      onMouseEnter={handleMouseEnter}
      onMouseLeave={handleMouseLeave}
      onPointerDown={handlePointerDown}
      onDoubleClick={handleDoubleClick}
      onKeyDown={handleKeyDown}
      className="hig-resizer relative w-2.5 shrink-0 h-full flex items-center justify-center select-none touch-none outline-none z-20"
      style={{ cursor: 'col-resize' }}
    >
      {/* Centered tactile pill grip */}
      <div className="hig-resizer-pill" />

      {/* Live pixel-width readout pill while actively dragging */}
      {dragging && badgeY !== null && (
        <div
          className="hig-overlay-surface pointer-events-none absolute px-2 py-0.5 rounded-full text-[10.5px] sf-mono font-semibold tabular whitespace-nowrap z-50"
          style={{
            top: `${badgeY}px`,
            transform: 'translateY(-50%)',
            left: side === 'left' ? '14px' : undefined,
            right: side === 'right' ? '14px' : undefined,
            color: 'var(--hig-blue)',
            borderColor: 'var(--hig-blue-border)',
          }}
        >
          {width} px
        </div>
      )}
    </div>
  );
};
