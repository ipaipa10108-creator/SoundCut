import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { drawMinimapWaveform, formatRulerTime } from '../utils/waveformDraw';

export interface WaveformMinimapProps {
  buffer: AudioBuffer;
  viewStartTime: number;
  viewEndTime: number;
  selectionStart: number;
  selectionEnd: number;
  onUpdateView: (start: number, end: number) => void;
}

type MinimapDragMode = 'none' | 'pan' | 'resize-left' | 'resize-right';

const MIN_VIEW_DURATION = 0.01;

function clamp(value: number, min: number, max: number): number {
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

function safeSetPointerCapture(el: HTMLElement | null, pointerId: number): void {
  if (!el || typeof el.setPointerCapture !== 'function') return;
  try {
    el.setPointerCapture(pointerId);
  } catch {
    // Ignore errors from synthetic events or unmounted elements.
  }
}

function safeReleasePointerCapture(el: HTMLElement | null, pointerId: number): void {
  if (!el || typeof el.releasePointerCapture !== 'function') return;
  try {
    if (typeof el.hasPointerCapture === 'function' && !el.hasPointerCapture(pointerId)) {
      return;
    }
    el.releasePointerCapture(pointerId);
  } catch {
    // Ignore errors if capture was already lost.
  }
}

export default function WaveformMinimap({
  buffer,
  viewStartTime,
  viewEndTime,
  selectionStart,
  selectionEnd,
  onUpdateView,
}: WaveformMinimapProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [isDragging, setIsDragging] = useState(false);

  const bufferRef = useRef(buffer);
  const viewRef = useRef({ start: viewStartTime, end: viewEndTime });
  const onUpdateViewRef = useRef(onUpdateView);

  useLayoutEffect(() => {
    bufferRef.current = buffer;
    viewRef.current = { start: viewStartTime, end: viewEndTime };
    onUpdateViewRef.current = onUpdateView;
  }, [buffer, viewStartTime, viewEndTime, onUpdateView]);

  const dragModeRef = useRef<MinimapDragMode>('none');
  const activePointerIdRef = useRef<number | null>(null);
  const panOffsetRatioRef = useRef<number>(0);

  // Draw full-track minimap waveform with HiDPI + ResizeObserver
  useEffect(() => {
    const container = containerRef.current;
    const canvas = canvasRef.current;
    if (!container || !canvas) return;

    const render = () => {
      drawMinimapWaveform(canvas, buffer, '#1a73e8');
    };

    render();

    const observer = new ResizeObserver((entries) => {
      for (const entry of entries) {
        if (entry.contentRect.width > 0 && entry.contentRect.height > 0) {
          render();
        }
      }
    });
    observer.observe(container);

    return () => observer.disconnect();
  }, [buffer]);

  const totalDuration = Math.max(0, buffer.duration);
  const safeViewStart = totalDuration > 0 ? clamp(viewStartTime, 0, totalDuration) : 0;
  const safeViewEnd = totalDuration > 0 ? clamp(viewEndTime, safeViewStart, totalDuration) : 0;
  const viewDuration = safeViewEnd - safeViewStart;
  const isZoomed = totalDuration > 0 && viewDuration < totalDuration - 0.005;

  const viewLeftPct = totalDuration > 0 ? (safeViewStart / totalDuration) * 100 : 0;
  const viewRightPct = totalDuration > 0 ? (safeViewEnd / totalDuration) * 100 : 100;
  const viewWidthPct = Math.max(0, viewRightPct - viewLeftPct);

  const hasSelection = selectionEnd - selectionStart > 0.001 && totalDuration > 0;
  const selLeftPct = hasSelection ? clamp((selectionStart / totalDuration) * 100, 0, 100) : 0;
  const selRightPct = hasSelection ? clamp((selectionEnd / totalDuration) * 100, selLeftPct, 100) : 0;
  const selWidthPct = Math.max(0, selRightPct - selLeftPct);

  const getTimeFromClientX = useCallback((clientX: number): number | null => {
    const container = containerRef.current;
    if (!container) return null;
    const rect = container.getBoundingClientRect();
    if (rect.width <= 0) return null;
    const ratio = clamp((clientX - rect.left) / rect.width, 0, 1);
    return ratio * bufferRef.current.duration;
  }, []);

  const commitView = useCallback((start: number, end: number) => {
    viewRef.current = { start, end };
    onUpdateViewRef.current(start, end);
  }, []);

  const applyDrag = useCallback(
    (clientX: number) => {
      const container = containerRef.current;
      if (!container) return;
      const rect = container.getBoundingClientRect();
      if (rect.width <= 0) return;

      const dur = bufferRef.current.duration;
      if (dur <= 0) return;

      const minDur = Math.min(MIN_VIEW_DURATION, dur);
      const mode = dragModeRef.current;
      const ratio = clamp((clientX - rect.left) / rect.width, 0, 1);
      const currentTime = ratio * dur;
      const { start, end } = viewRef.current;
      const currentViewDur = clamp(end - start, minDur, dur);

      if (mode === 'pan') {
        const desiredStart = currentTime - panOffsetRatioRef.current * currentViewDur;
        const clampedStart = clamp(desiredStart, 0, Math.max(0, dur - currentViewDur));
        commitView(clampedStart, clampedStart + currentViewDur);
      } else if (mode === 'resize-left') {
        const maxStart = Math.max(0, end - minDur);
        const nextStart = clamp(currentTime, 0, maxStart);
        commitView(nextStart, end);
      } else if (mode === 'resize-right') {
        const minEnd = Math.min(dur, start + minDur);
        const nextEnd = clamp(currentTime, minEnd, dur);
        commitView(start, nextEnd);
      }
    },
    [commitView]
  );

  const beginDrag = useCallback(
    (mode: MinimapDragMode, e: React.PointerEvent<HTMLElement>) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      e.stopPropagation();

      const container = containerRef.current;
      if (!container || bufferRef.current.duration <= 0) return;

      safeSetPointerCapture(container, e.pointerId);
      activePointerIdRef.current = e.pointerId;
      dragModeRef.current = mode;

      if (mode === 'pan') {
        const clickedTime = getTimeFromClientX(e.clientX);
        const { start, end } = viewRef.current;
        const span = Math.max(0.001, end - start);
        if (clickedTime !== null) {
          panOffsetRatioRef.current = clamp((clickedTime - start) / span, 0, 1);
        } else {
          panOffsetRatioRef.current = 0.5;
        }
      }

      setIsDragging(true);
    },
    [getTimeFromClientX]
  );

  const handleContainerPointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      const dur = bufferRef.current.duration;
      if (dur <= 0) return;

      const clickedTime = getTimeFromClientX(e.clientX);
      if (clickedTime === null) return;

      const container = containerRef.current;
      safeSetPointerCapture(container, e.pointerId);
      activePointerIdRef.current = e.pointerId;
      dragModeRef.current = 'pan';
      panOffsetRatioRef.current = 0.5;
      setIsDragging(true);

      const { start, end } = viewRef.current;
      const minDur = Math.min(MIN_VIEW_DURATION, dur);
      const currentViewDur = clamp(end - start, minDur, dur);

      // Click outside current viewport jumps center to clicked position immediately
      if (clickedTime < start || clickedTime > end) {
        const desiredStart = clickedTime - currentViewDur / 2;
        const clampedStart = clamp(desiredStart, 0, Math.max(0, dur - currentViewDur));
        commitView(clampedStart, clampedStart + currentViewDur);
      } else {
        panOffsetRatioRef.current = clamp((clickedTime - start) / currentViewDur, 0, 1);
      }
    },
    [commitView, getTimeFromClientX]
  );

  const handleContainerPointerMove = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (dragModeRef.current === 'none' || e.pointerId !== activePointerIdRef.current) return;
      applyDrag(e.clientX);
    },
    [applyDrag]
  );

  const finishPointer = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    if (e.pointerId !== activePointerIdRef.current) return;
    safeReleasePointerCapture(containerRef.current, e.pointerId);
    dragModeRef.current = 'none';
    activePointerIdRef.current = null;
    setIsDragging(false);
  }, []);

  const handleDoubleClick = useCallback(() => {
    if (bufferRef.current.duration > 0) {
      commitView(0, bufferRef.current.duration);
    }
  }, [commitView]);

  return (
    <div className="bg-slate-50 border-b border-gray-200 px-3 py-1.5 select-none">
      <div className="flex items-center justify-between text-[11px] text-gray-500 mb-1 px-0.5">
        <span className="font-medium text-gray-600">整軌總覽縮圖</span>
        <span className="font-mono text-[10px]">
          {isZoomed
            ? `顯示 ${formatRulerTime(safeViewStart)}–${formatRulerTime(safeViewEnd)}（雙擊重設）`
            : '全軌檢視（拖曳左右邊緣可縮放，雙擊重設）'}
        </span>
      </div>
      <div
        ref={containerRef}
        className={`relative w-full h-11 sm:h-12 bg-white rounded-md border border-gray-200 overflow-hidden shadow-inner ${
          isDragging ? 'cursor-grabbing' : 'cursor-pointer'
        }`}
        style={{
          touchAction: 'none',
          WebkitUserSelect: 'none',
          userSelect: 'none',
          WebkitTouchCallout: 'none',
        }}
        onPointerDown={handleContainerPointerDown}
        onPointerMove={handleContainerPointerMove}
        onPointerUp={finishPointer}
        onPointerCancel={finishPointer}
        onLostPointerCapture={finishPointer}
        onDoubleClick={handleDoubleClick}
        role="region"
        aria-label="音軌縮圖導覽"
      >
        <canvas ref={canvasRef} className="block w-full h-full pointer-events-none" />

        {/* Selection Range Overlay */}
        {hasSelection && (
          <div
            className="absolute top-0 bottom-0 bg-yellow-300/40 border-x border-yellow-500/80 pointer-events-none z-10"
            style={{
              left: `${selLeftPct}%`,
              width: `${Math.max(0.4, selWidthPct)}%`,
            }}
          />
        )}

        {/* Dimmed masks outside active viewport */}
        {viewLeftPct > 0 && (
          <div
            className="absolute top-0 bottom-0 left-0 bg-gray-900/25 pointer-events-none z-20"
            style={{ width: `${viewLeftPct}%` }}
          />
        )}
        {viewRightPct < 100 && (
          <div
            className="absolute top-0 bottom-0 right-0 bg-gray-900/25 pointer-events-none z-20"
            style={{ width: `${100 - viewRightPct}%` }}
          />
        )}

        {/* Active Viewport Frame */}
        <div
          className={`absolute top-0 bottom-0 z-30 border-2 rounded-[3px] box-border transition-colors ${
            isZoomed
              ? 'border-primary bg-primary/5 shadow-[0_0_0_1px_rgba(255,255,255,0.6)_inset]'
              : 'border-primary/60 bg-transparent'
          } ${isDragging ? 'cursor-grabbing' : isZoomed ? 'cursor-grab' : 'cursor-default'}`}
          style={{
            left: `${viewLeftPct}%`,
            width: `${Math.max(1.2, viewWidthPct)}%`,
          }}
          onPointerDown={(e) => beginDrag('pan', e)}
        >
          {/* Left Edge Resize Handle */}
          <div
            className="absolute -left-2.5 top-0 bottom-0 w-5 flex items-center justify-center cursor-ew-resize z-40 group"
            style={{ touchAction: 'none' }}
            onPointerDown={(e) => beginDrag('resize-left', e)}
            aria-label="調整縮圖視窗起點"
          >
            <div className="w-1.5 h-6 rounded-full bg-primary/80 group-hover:bg-primary group-active:scale-110 shadow-sm border border-white/80 transition-transform" />
          </div>

          {/* Right Edge Resize Handle */}
          <div
            className="absolute -right-2.5 top-0 bottom-0 w-5 flex items-center justify-center cursor-ew-resize z-40 group"
            style={{ touchAction: 'none' }}
            onPointerDown={(e) => beginDrag('resize-right', e)}
            aria-label="調整縮圖視窗終點"
          >
            <div className="w-1.5 h-6 rounded-full bg-primary/80 group-hover:bg-primary group-active:scale-110 shadow-sm border border-white/80 transition-transform" />
          </div>
        </div>
      </div>
    </div>
  );
}
