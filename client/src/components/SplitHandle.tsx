import React, { useRef, useState } from 'react';

interface SplitHandleProps {
  orientation?: 'vertical' | 'horizontal';
  onResize: (deltaPx: number) => void;
  onReset?: () => void;
  title?: string;
  className?: string;
}

/**
 * Reusable pointer-capture drag handle for resizable split panes.
 * Uses setPointerCapture so dragging stays silky smooth over PDF canvases and text layers.
 */
export const SplitHandle: React.FC<SplitHandleProps> = ({
  orientation = 'vertical',
  onResize,
  onReset,
  title = '拖动调整分栏尺寸（双击恢复默认）',
  className = '',
}) => {
  const lastPosRef = useRef<number | null>(null);
  const [dragging, setDragging] = useState(false);

  const isVertical = orientation === 'vertical';

  return (
    <div
      role="separator"
      aria-orientation={orientation}
      title={title}
      onDoubleClick={onReset}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        e.stopPropagation();
        lastPosRef.current = isVertical ? e.clientX : e.clientY;
        setDragging(true);
        e.currentTarget.setPointerCapture(e.pointerId);
      }}
      onPointerMove={(e) => {
        if (lastPosRef.current === null) return;
        const cur = isVertical ? e.clientX : e.clientY;
        const delta = cur - lastPosRef.current;
        if (delta !== 0) {
          lastPosRef.current = cur;
          onResize(delta);
        }
      }}
      onPointerUp={(e) => {
        if (lastPosRef.current === null) return;
        lastPosRef.current = null;
        setDragging(false);
        try {
          e.currentTarget.releasePointerCapture(e.pointerId);
        } catch {
          // ignore
        }
      }}
      onPointerCancel={() => {
        lastPosRef.current = null;
        setDragging(false);
      }}
      className={`group relative shrink-0 select-none touch-none ${
        isVertical
          ? 'w-1.5 cursor-col-resize bg-transparent'
          : 'h-1.5 cursor-row-resize bg-transparent'
      } ${className}`}
    >
      <div
        className={`absolute transition-colors ${
          isVertical
            ? 'inset-y-0 left-1/2 w-[2px] -translate-x-1/2'
            : 'inset-x-0 top-1/2 h-[2px] -translate-y-1/2'
        } ${
          dragging
            ? 'bg-teal-500'
            : 'bg-slate-200 group-hover:bg-teal-400'
        }`}
      />
    </div>
  );
};
