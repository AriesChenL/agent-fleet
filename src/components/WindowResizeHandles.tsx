import React from 'react';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { isTauriRuntime } from '../api';

type ResizeDirection =
  | 'East'
  | 'North'
  | 'NorthEast'
  | 'NorthWest'
  | 'South'
  | 'SouthEast'
  | 'SouthWest'
  | 'West';

interface WindowResizeHandlesProps {
  isMac: boolean;
}

/**
 * 8-direction perimeter resize hit-zones for frameless / Overlay-titlebar windows.
 * Guarantees immediate directional resize cursors (`ew-resize`, `ns-resize`, `nwse-resize`,
 * `nesw-resize`) and smooth native OS resize-dragging on both macOS and Windows.
 */
export const WindowResizeHandles: React.FC<WindowResizeHandlesProps> = ({ isMac }) => {
  if (!isTauriRuntime()) return null;

  const beginResize = (dir: ResizeDirection) => (e: React.MouseEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    getCurrentWindow()
      .startResizeDragging(dir)
      .catch(() => {});
  };

  return (
    <>
      {/* Edges */}
      <div
        onMouseDown={beginResize('North')}
        className={`fixed top-0 right-[10px] h-[5px] z-[65] ${
          isMac ? 'left-[82px]' : 'left-[10px]'
        }`}
        style={{ cursor: 'ns-resize' }}
      />
      <div
        onMouseDown={beginResize('South')}
        className="fixed bottom-0 left-[10px] right-[10px] h-[5px] z-[65]"
        style={{ cursor: 'ns-resize' }}
      />
      <div
        onMouseDown={beginResize('West')}
        className="fixed left-0 top-[10px] bottom-[10px] w-[5px] z-[65]"
        style={{ cursor: 'ew-resize' }}
      />
      <div
        onMouseDown={beginResize('East')}
        className="fixed right-0 top-[10px] bottom-[10px] w-[5px] z-[65]"
        style={{ cursor: 'ew-resize' }}
      />

      {/* Corners (higher z-index so diagonal drag wins cleanly) */}
      <div
        onMouseDown={beginResize('NorthWest')}
        className={`fixed top-0 left-0 z-[70] ${isMac ? 'w-[7px] h-[7px]' : 'w-[10px] h-[10px]'}`}
        style={{ cursor: 'nwse-resize' }}
      />
      <div
        onMouseDown={beginResize('NorthEast')}
        className="fixed top-0 right-0 w-[10px] h-[10px] z-[70]"
        style={{ cursor: 'nesw-resize' }}
      />
      <div
        onMouseDown={beginResize('SouthWest')}
        className="fixed bottom-0 left-0 w-[10px] h-[10px] z-[70]"
        style={{ cursor: 'nesw-resize' }}
      />
      <div
        onMouseDown={beginResize('SouthEast')}
        className="fixed bottom-0 right-0 w-[10px] h-[10px] z-[70]"
        style={{ cursor: 'nwse-resize' }}
      />
    </>
  );
};
