import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';

export interface UseWaveformGesturesOptions {
  containerRef: React.RefObject<HTMLDivElement | null>;
  canvasRef: React.RefObject<HTMLCanvasElement | null>;
  buffer: AudioBuffer | null;
  viewStartTime: number;
  viewEndTime: number;
  selectionStart: number;
  selectionEnd: number;
  rulerHeight?: number;
  minViewDuration?: number;
  onUpdateSelection: (start: number, end: number) => void;
  onUpdateView: (start: number, end: number) => void;
  onDragEnd?: (start: number, end: number) => void;
  onHover?: (timeSeconds: number | null) => void;
}

type DragMode = 'none' | 'select' | 'resize-start' | 'resize-end' | 'pinch';

interface PointerPoint {
  clientX: number;
  clientY: number;
}

interface PinchState {
  initialDistance: number;
  initialDuration: number;
  anchorTime: number;
}

const EDGE_ZONE_RATIO = 0.08;
const AUTO_PAN_MAX_INTENSITY = 2.5;
const AUTO_PAN_SPEED_RATIO = 0.65; // viewport fraction per second at edge threshold

function clamp(value: number, min: number, max: number): number {
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

function clampViewWindow(
  start: number,
  duration: number,
  totalDuration: number
): { start: number; end: number } {
  const safeDuration = clamp(duration, 0, totalDuration);
  let nextStart = start;
  let nextEnd = start + safeDuration;

  if (nextStart < 0) {
    nextStart = 0;
    nextEnd = safeDuration;
  }
  if (nextEnd > totalDuration) {
    nextEnd = totalDuration;
    nextStart = Math.max(0, totalDuration - safeDuration);
  }

  return { start: nextStart, end: nextEnd };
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

export function useWaveformGestures({
  containerRef,
  canvasRef,
  buffer,
  viewStartTime,
  viewEndTime,
  selectionStart,
  selectionEnd,
  rulerHeight = 20,
  minViewDuration = 0.01,
  onUpdateSelection,
  onUpdateView,
  onDragEnd,
  onHover,
}: UseWaveformGesturesOptions) {
  const [isDragging, setIsDragging] = useState(false);

  // Refs synced in useLayoutEffect so high-frequency pointermove / RAF / wheel handlers
  // always read fresh state without stale closures.
  const bufferRef = useRef<AudioBuffer | null>(buffer);
  const viewRef = useRef({ start: viewStartTime, end: viewEndTime });
  const selectionRef = useRef({ start: selectionStart, end: selectionEnd });
  const rulerHeightRef = useRef(rulerHeight);
  const minViewDurationRef = useRef(minViewDuration);
  const callbacksRef = useRef({
    onUpdateSelection,
    onUpdateView,
    onDragEnd,
    onHover,
  });

  useLayoutEffect(() => {
    bufferRef.current = buffer;
    viewRef.current = { start: viewStartTime, end: viewEndTime };
    selectionRef.current = { start: selectionStart, end: selectionEnd };
    rulerHeightRef.current = rulerHeight;
    minViewDurationRef.current = minViewDuration;
    callbacksRef.current = {
      onUpdateSelection,
      onUpdateView,
      onDragEnd,
      onHover,
    };
  }, [
    buffer,
    viewStartTime,
    viewEndTime,
    selectionStart,
    selectionEnd,
    rulerHeight,
    minViewDuration,
    onUpdateSelection,
    onUpdateView,
    onDragEnd,
    onHover,
  ]);

  const activePointersRef = useRef<Map<number, PointerPoint>>(new Map());
  const dragModeRef = useRef<DragMode>('none');
  const primaryPointerIdRef = useRef<number | null>(null);
  const dragAnchorSecRef = useRef<number>(0);
  const lastClientXRef = useRef<number>(0);
  const prePinchSelectionRef = useRef<{ start: number; end: number } | null>(null);
  const pinchStateRef = useRef<PinchState | null>(null);
  const rafIdRef = useRef<number | null>(null);
  const lastFrameTimeRef = useRef<number>(0);

  const getRect = useCallback((): DOMRect | null => {
    const el = canvasRef.current ?? containerRef.current;
    if (!el) return null;
    const rect = el.getBoundingClientRect();
    return rect.width > 0 ? rect : null;
  }, [canvasRef, containerRef]);

  const clientXToTime = useCallback(
    (clientX: number, rect: DOMRect): number => {
      const { start, end } = viewRef.current;
      const ratio = (clientX - rect.left) / rect.width;
      return start + ratio * (end - start);
    },
    []
  );

  const commitSelection = useCallback((start: number, end: number) => {
    selectionRef.current = { start, end };
    callbacksRef.current.onUpdateSelection(start, end);
  }, []);

  const commitView = useCallback((start: number, end: number) => {
    viewRef.current = { start, end };
    callbacksRef.current.onUpdateView(start, end);
  }, []);

  const applySelectionFromClientX = useCallback(
    (clientX: number) => {
      const buf = bufferRef.current;
      const rect = getRect();
      if (!buf || !rect) return;

      const rawTime = clientXToTime(clientX, rect);
      const clampedTime = clamp(rawTime, 0, buf.duration);
      const anchor = dragAnchorSecRef.current;
      const nextStart = Math.min(anchor, clampedTime);
      const nextEnd = Math.max(anchor, clampedTime);
      commitSelection(nextStart, nextEnd);
    },
    [clientXToTime, commitSelection, getRect]
  );

  const stopAutoPan = useCallback(() => {
    if (rafIdRef.current !== null) {
      cancelAnimationFrame(rafIdRef.current);
      rafIdRef.current = null;
    }
    lastFrameTimeRef.current = 0;
  }, []);

  const scheduleAutoPan = useCallback(() => {
    if (rafIdRef.current !== null) return;

    const tick = (now: number) => {
      rafIdRef.current = null;

      const mode = dragModeRef.current;
      const buf = bufferRef.current;
      const rect = getRect();
      if (
        !buf ||
        !rect ||
        (mode !== 'select' && mode !== 'resize-start' && mode !== 'resize-end')
      ) {
        lastFrameTimeRef.current = 0;
        return;
      }

      const { start, end } = viewRef.current;
      const viewDuration = end - start;
      if (viewDuration <= 0 || viewDuration >= buf.duration - 1e-4) {
        lastFrameTimeRef.current = 0;
        return;
      }

      const ratio = (lastClientXRef.current - rect.left) / rect.width;
      let direction = 0;
      let intensity = 0;

      if (ratio < EDGE_ZONE_RATIO) {
        direction = -1;
        intensity = clamp((EDGE_ZONE_RATIO - ratio) / EDGE_ZONE_RATIO, 0, AUTO_PAN_MAX_INTENSITY);
      } else if (ratio > 1 - EDGE_ZONE_RATIO) {
        direction = 1;
        intensity = clamp(
          (ratio - (1 - EDGE_ZONE_RATIO)) / EDGE_ZONE_RATIO,
          0,
          AUTO_PAN_MAX_INTENSITY
        );
      }

      if (direction === 0 || intensity <= 0) {
        lastFrameTimeRef.current = 0;
        return;
      }

      const prevNow = lastFrameTimeRef.current || now - 16;
      const dt = clamp(now - prevNow, 1, 50);
      lastFrameTimeRef.current = now;

      const delta = direction * intensity * viewDuration * AUTO_PAN_SPEED_RATIO * (dt / 1000);
      const next = clampViewWindow(start + delta, viewDuration, buf.duration);

      const moved =
        Math.abs(next.start - start) > 1e-6 || Math.abs(next.end - end) > 1e-6;
      if (!moved) {
        lastFrameTimeRef.current = 0;
        return;
      }

      commitView(next.start, next.end);
      applySelectionFromClientX(lastClientXRef.current);

      rafIdRef.current = requestAnimationFrame(tick);
    };

    lastFrameTimeRef.current = performance.now();
    rafIdRef.current = requestAnimationFrame(tick);
  }, [applySelectionFromClientX, commitView, getRect]);

  const enterPinchMode = useCallback(() => {
    const buf = bufferRef.current;
    const rect = getRect();
    if (!buf || !rect || activePointersRef.current.size < 2) return;

    stopAutoPan();

    // Restore selection from before the first finger started dragging so pinching never clears it.
    if (dragModeRef.current === 'select' && prePinchSelectionRef.current) {
      commitSelection(prePinchSelectionRef.current.start, prePinchSelectionRef.current.end);
    }

    const points = Array.from(activePointersRef.current.values());
    const p1 = points[0];
    const p2 = points[1];
    const initialDistance = Math.max(
      10,
      Math.hypot(p2.clientX - p1.clientX, p2.clientY - p1.clientY)
    );
    const centerClientX = (p1.clientX + p2.clientX) / 2;
    const centerRatio = (centerClientX - rect.left) / rect.width;
    const { start, end } = viewRef.current;
    const initialDuration = Math.max(0, end - start);
    const anchorTime = start + centerRatio * initialDuration;

    pinchStateRef.current = {
      initialDistance,
      initialDuration,
      anchorTime,
    };
    dragModeRef.current = 'pinch';
    primaryPointerIdRef.current = null;
    setIsDragging(true);
  }, [commitSelection, getRect, stopAutoPan]);

  const updatePinch = useCallback(() => {
    const buf = bufferRef.current;
    const rect = getRect();
    const pinch = pinchStateRef.current;
    if (!buf || !rect || !pinch || activePointersRef.current.size < 2) return;

    const points = Array.from(activePointersRef.current.values());
    const p1 = points[0];
    const p2 = points[1];
    const distance = Math.max(
      10,
      Math.hypot(p2.clientX - p1.clientX, p2.clientY - p1.clientY)
    );

    const scale = pinch.initialDistance / distance;
    const minDur = Math.min(minViewDurationRef.current, buf.duration);
    const nextDuration = clamp(pinch.initialDuration * scale, minDur, buf.duration);

    const centerClientX = (p1.clientX + p2.clientX) / 2;
    const centerRatio = (centerClientX - rect.left) / rect.width;
    const desiredStart = pinch.anchorTime - centerRatio * nextDuration;
    const next = clampViewWindow(desiredStart, nextDuration, buf.duration);

    commitView(next.start, next.end);
  }, [commitView, getRect]);

  const beginHandleResize = useCallback(
    (mode: 'resize-start' | 'resize-end', e: React.PointerEvent<HTMLElement>) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      e.stopPropagation();

      const buf = bufferRef.current;
      if (!buf) return;

      safeSetPointerCapture(containerRef.current, e.pointerId);
      activePointersRef.current.set(e.pointerId, {
        clientX: e.clientX,
        clientY: e.clientY,
      });

      if (activePointersRef.current.size === 2) {
        enterPinchMode();
        return;
      }
      if (activePointersRef.current.size > 2) return;

      prePinchSelectionRef.current = { ...selectionRef.current };
      dragModeRef.current = mode;
      primaryPointerIdRef.current = e.pointerId;
      dragAnchorSecRef.current =
        mode === 'resize-start' ? selectionRef.current.end : selectionRef.current.start;
      lastClientXRef.current = e.clientX;
      setIsDragging(true);
      scheduleAutoPan();
    },
    [containerRef, enterPinchMode, scheduleAutoPan]
  );

  const onContainerPointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;

      const buf = bufferRef.current;
      const rect = getRect();
      if (!buf || !rect) return;

      safeSetPointerCapture(containerRef.current, e.pointerId);
      activePointersRef.current.set(e.pointerId, {
        clientX: e.clientX,
        clientY: e.clientY,
      });

      if (activePointersRef.current.size === 2) {
        enterPinchMode();
        return;
      }
      if (activePointersRef.current.size > 2) return;

      const y = e.clientY - rect.top;
      const clickedTime = clamp(clientXToTime(e.clientX, rect), 0, buf.duration);

      // Ruler click moves cursor only and does not start a drag selection.
      if (y < rulerHeightRef.current) {
        prePinchSelectionRef.current = { ...selectionRef.current };
        commitSelection(clickedTime, clickedTime);
        dragModeRef.current = 'none';
        primaryPointerIdRef.current = null;
        return;
      }

      prePinchSelectionRef.current = { ...selectionRef.current };
      dragModeRef.current = 'select';
      primaryPointerIdRef.current = e.pointerId;
      dragAnchorSecRef.current = clickedTime;
      lastClientXRef.current = e.clientX;

      commitSelection(clickedTime, clickedTime);
      setIsDragging(true);
    },
    [clientXToTime, commitSelection, containerRef, enterPinchMode, getRect]
  );

  const onContainerPointerMove = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      const buf = bufferRef.current;
      const rect = getRect();
      if (!buf || !rect) return;

      if (activePointersRef.current.has(e.pointerId)) {
        activePointersRef.current.set(e.pointerId, {
          clientX: e.clientX,
          clientY: e.clientY,
        });
      }

      if (dragModeRef.current === 'pinch') {
        updatePinch();
        return;
      }

      const rawTime = clientXToTime(e.clientX, rect);
      if (rawTime >= 0 && rawTime <= buf.duration) {
        callbacksRef.current.onHover?.(rawTime);
      } else {
        callbacksRef.current.onHover?.(null);
      }

      const mode = dragModeRef.current;
      if (
        (mode === 'select' || mode === 'resize-start' || mode === 'resize-end') &&
        e.pointerId === primaryPointerIdRef.current
      ) {
        lastClientXRef.current = e.clientX;
        applySelectionFromClientX(e.clientX);
        scheduleAutoPan();
      }
    },
    [applySelectionFromClientX, clientXToTime, getRect, scheduleAutoPan, updatePinch]
  );

  const finishPointer = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      const pointerId = e.pointerId;
      const hadPointer = activePointersRef.current.has(pointerId);
      activePointersRef.current.delete(pointerId);
      safeReleasePointerCapture(containerRef.current, pointerId);

      const mode = dragModeRef.current;
      if (mode === 'pinch') {
        if (activePointersRef.current.size < 2) {
          stopAutoPan();
          pinchStateRef.current = null;
          dragModeRef.current = 'none';
          primaryPointerIdRef.current = null;
          prePinchSelectionRef.current = null;
          setIsDragging(false);
        }
        return;
      }

      if (
        (hadPointer || pointerId === primaryPointerIdRef.current) &&
        pointerId === primaryPointerIdRef.current
      ) {
        const wasSelectionDrag =
          mode === 'select' || mode === 'resize-start' || mode === 'resize-end';
        stopAutoPan();
        dragModeRef.current = 'none';
        primaryPointerIdRef.current = null;
        prePinchSelectionRef.current = null;
        setIsDragging(false);

        if (wasSelectionDrag) {
          callbacksRef.current.onDragEnd?.(
            selectionRef.current.start,
            selectionRef.current.end
          );
        }
      }
    },
    [containerRef, stopAutoPan]
  );

  const onContainerPointerLeave = useCallback(() => {
    // Never interrupt an active drag or pinch on pointerleave.
    if (dragModeRef.current !== 'none') return;
    callbacksRef.current.onHover?.(null);
  }, []);

  const onStartHandlePointerDown = useCallback(
    (e: React.PointerEvent<HTMLElement>) => {
      beginHandleResize('resize-start', e);
    },
    [beginHandleResize]
  );

  const onEndHandlePointerDown = useCallback(
    (e: React.PointerEvent<HTMLElement>) => {
      beginHandleResize('resize-end', e);
    },
    [beginHandleResize]
  );

  const hasBuffer = buffer !== null;

  // Non-passive native wheel listener for smooth zooming & horizontal panning
  // without triggering React passive event warnings.
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const handleWheel = (e: WheelEvent) => {
      const buf = bufferRef.current;
      if (!buf) return;

      e.preventDefault();

      const el = canvasRef.current ?? container;
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0) return;

      const { start, end } = viewRef.current;
      const viewDuration = end - start;
      if (viewDuration <= 0) return;

      if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
        const rawDelta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
        const panSec = (rawDelta / rect.width) * viewDuration * 0.8;
        const next = clampViewWindow(start + panSec, viewDuration, buf.duration);
        commitView(next.start, next.end);
      } else {
        const ratio = clamp((e.clientX - rect.left) / rect.width, 0, 1);
        const anchorTime = start + ratio * viewDuration;
        const zoomFactor = Math.exp(e.deltaY * 0.002);
        const minDur = Math.min(minViewDurationRef.current, buf.duration);
        const nextDuration = clamp(viewDuration * zoomFactor, minDur, buf.duration);
        const desiredStart = anchorTime - ratio * nextDuration;
        const next = clampViewWindow(desiredStart, nextDuration, buf.duration);
        commitView(next.start, next.end);
      }
    };

    container.addEventListener('wheel', handleWheel, { passive: false });
    return () => {
      container.removeEventListener('wheel', handleWheel);
    };
  }, [canvasRef, commitView, containerRef, hasBuffer]);

  // Cancel any pending auto-pan RAF on unmount.
  useEffect(() => {
    return () => {
      stopAutoPan();
    };
  }, [stopAutoPan]);

  return {
    isDragging,
    containerProps: {
      onPointerDown: onContainerPointerDown,
      onPointerMove: onContainerPointerMove,
      onPointerUp: finishPointer,
      onPointerCancel: finishPointer,
      onLostPointerCapture: finishPointer,
      onPointerLeave: onContainerPointerLeave,
    },
    startHandleProps: {
      onPointerDown: onStartHandlePointerDown,
    },
    endHandleProps: {
      onPointerDown: onEndHandlePointerDown,
    },
  };
}
