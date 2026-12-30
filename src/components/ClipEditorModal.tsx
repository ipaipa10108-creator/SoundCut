import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useAudioStore } from '../store/useAudioStore';
import { drawWaveform, formatRulerTime } from '../utils/waveformDraw';
import { useWaveformGestures } from '../hooks/useWaveformGestures';
import {
  Play,
  Pause,
  Scissors,
  Volume2,
  VolumeX,
  Target,
  Check,
  X,
  ZoomIn,
  ZoomOut,
  RotateCcw,
  Maximize2,
  TrendingUp,
  TrendingDown,
  Gauge,
} from 'lucide-react';
import {
  amplifyBufferRegion,
  cutoutBufferRegion,
  fadeAudioRegion,
  normalizeAudioRegion,
  silenceAudioRegion,
  sliceAudioBuffer,
} from '../utils/audioOperations';

const MIN_VIEW_DURATION = 0.01;
const MIN_SELECTION_GAP = 0.001;
const AMPLIFY_PRESETS = [0.5, 1.2, 1.5, 2.0];

export default function ClipEditorModal() {
  const {
    modalTrack,
    updateModalTrack,
    audioContext,
    clips,
    setClips,
    placedClips,
    setPlacedClips,
    setLoading,
    setActivePlaybackNodes,
    currentPlaybackSpeed,
    addToast,
  } = useAudioStore();

  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const playheadRef = useRef<HTMLDivElement>(null);
  const activeSourceRef = useRef<AudioBufferSourceNode | null>(null);

  const [verticalZoom, setVerticalZoom] = useState(1.0);
  const [showAmplifyBar, setShowAmplifyBar] = useState(false);
  const [amplifyGain, setAmplifyGain] = useState('1.5');
  const [amplifySoftLimit, setAmplifySoftLimit] = useState(true);

  const { editingClipId, buffer, viewStartTime, viewEndTime, selectionStart, selectionEnd, sourceNode } =
    modalTrack;

  const editingClipName = useMemo(() => {
    if (!editingClipId) return '';
    return clips.find((c) => c.id === editingClipId)?.name ?? '片段';
  }, [clips, editingClipId]);

  const stopPlayback = useCallback(() => {
    const state = useAudioStore.getState();
    if (activeSourceRef.current) {
      const src = activeSourceRef.current;
      activeSourceRef.current = null;
      try {
        src.stop();
      } catch {
        // Ignore already stopped source
      }
      try {
        src.disconnect();
      } catch {
        // Ignore already disconnected source
      }
    }

    state.activePlaybackNodes.forEach((node) => {
      try {
        node.stop();
      } catch {
        // Ignore already stopped source
      }
      try {
        node.disconnect();
      } catch {
        // Ignore already disconnected source
      }
    });

    state.setActivePlaybackNodes([]);
    state.updateModalTrack({ sourceNode: null });
  }, []);

  // Reset local editor controls when switching clips & stop playback when closing or unmounting
  useEffect(() => {
    setVerticalZoom(1.0);
    setShowAmplifyBar(false);
    setAmplifyGain('1.5');
    setAmplifySoftLimit(true);

    return () => {
      stopPlayback();
    };
  }, [editingClipId, stopPlayback]);

  // Draw waveform via HiDPI-aware drawWaveform
  const redraw = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas || !buffer) return;
    drawWaveform({
      canvas,
      buffer,
      viewStartTime,
      viewEndTime,
      isMain: false,
      rulerHeight: 0,
      verticalZoom,
    });
  }, [buffer, viewStartTime, viewEndTime, verticalZoom]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container || !buffer) return;

    const resizeObserver = new ResizeObserver(() => {
      redraw();
    });

    resizeObserver.observe(container);
    return () => resizeObserver.disconnect();
  }, [buffer, redraw]);

  useEffect(() => {
    redraw();
  }, [redraw]);

  const handleUpdateSelection = useCallback(
    (start: number, end: number) => {
      updateModalTrack({ selectionStart: start, selectionEnd: end });
    },
    [updateModalTrack]
  );

  const handleUpdateView = useCallback(
    (start: number, end: number) => {
      updateModalTrack({ viewStartTime: start, viewEndTime: end });
    },
    [updateModalTrack]
  );

  const { isDragging, containerProps, startHandleProps, endHandleProps } = useWaveformGestures({
    containerRef,
    canvasRef,
    buffer,
    viewStartTime,
    viewEndTime,
    selectionStart,
    selectionEnd,
    rulerHeight: 0,
    minViewDuration: MIN_VIEW_DURATION,
    onUpdateSelection: handleUpdateSelection,
    onUpdateView: handleUpdateView,
  });

  const clampWindow = useCallback(
    (start: number, duration: number) => {
      if (!buffer) return { start: 0, end: 0 };
      const minDur = Math.min(MIN_VIEW_DURATION, buffer.duration);
      const safeDuration = Math.max(minDur, Math.min(buffer.duration, duration));
      let nextStart = start;
      let nextEnd = start + safeDuration;
      if (nextStart < 0) {
        nextStart = 0;
        nextEnd = safeDuration;
      }
      if (nextEnd > buffer.duration) {
        nextEnd = buffer.duration;
        nextStart = Math.max(0, buffer.duration - safeDuration);
      }
      return { start: nextStart, end: nextEnd };
    },
    [buffer]
  );

  const pan = (direction: -1 | 1) => {
    if (!buffer) return;
    const viewDuration = viewEndTime - viewStartTime;
    const panAmount = viewDuration * 0.25 * direction;
    const next = clampWindow(viewStartTime + panAmount, viewDuration);
    updateModalTrack({ viewStartTime: next.start, viewEndTime: next.end });
  };

  const zoom = (factor: number) => {
    if (!buffer) return;
    const currentDuration = viewEndTime - viewStartTime;
    if (currentDuration <= 0) return;

    const hasVisibleSelection =
      selectionEnd - selectionStart > MIN_SELECTION_GAP &&
      selectionEnd > viewStartTime &&
      selectionStart < viewEndTime;
    const center = hasVisibleSelection
      ? (selectionStart + selectionEnd) / 2
      : viewStartTime + currentDuration / 2;

    const minDur = Math.min(MIN_VIEW_DURATION, buffer.duration);
    const nextDuration = Math.max(minDur, Math.min(buffer.duration, currentDuration * factor));
    const next = clampWindow(center - nextDuration / 2, nextDuration);
    updateModalTrack({ viewStartTime: next.start, viewEndTime: next.end });
  };

  const resetView = () => {
    if (!buffer) return;
    updateModalTrack({ viewStartTime: 0, viewEndTime: buffer.duration });
  };

  const zoomToSelection = () => {
    if (!buffer) return;
    const selLen = selectionEnd - selectionStart;
    if (selLen <= MIN_SELECTION_GAP) {
      addToast('warning', '請先選取有效範圍再進行選區縮放。');
      return;
    }
    const padding = selLen * 0.05;
    const desiredStart = selectionStart - padding;
    const desiredDuration = selLen + padding * 2;
    const next = clampWindow(desiredStart, desiredDuration);
    updateModalTrack({ viewStartTime: next.start, viewEndTime: next.end });
  };

  const playSelection = useCallback(async () => {
    if (!audioContext || !buffer) return;

    if (activeSourceRef.current || useAudioStore.getState().modalTrack.sourceNode) {
      stopPlayback();
      return;
    }

    if (audioContext.state === 'suspended') {
      try {
        await audioContext.resume();
      } catch {
        // Ignore resume errors and proceed
      }
    }

    let duration = selectionEnd - selectionStart;
    if (duration <= MIN_SELECTION_GAP) duration = buffer.duration - selectionStart;
    if (duration <= 0) return;

    const newSource = audioContext.createBufferSource();
    newSource.buffer = buffer;
    newSource.connect(audioContext.destination);
    activeSourceRef.current = newSource;

    newSource.onended = () => {
      if (activeSourceRef.current === newSource) {
        activeSourceRef.current = null;
        try {
          newSource.disconnect();
        } catch {
          // Ignore already disconnected source
        }
        useAudioStore.getState().setActivePlaybackNodes([]);
        useAudioStore.getState().updateModalTrack({ sourceNode: null });
      }
    };

    const startTime = audioContext.currentTime;
    updateModalTrack({
      sourceNode: newSource,
      playbackStartTime: startTime,
      playbackOffset: selectionStart,
    });

    newSource.playbackRate.value = currentPlaybackSpeed;
    newSource.start(startTime, selectionStart, duration);
    setActivePlaybackNodes([newSource]);
  }, [
    audioContext,
    buffer,
    currentPlaybackSpeed,
    selectionEnd,
    selectionStart,
    setActivePlaybackNodes,
    stopPlayback,
    updateModalTrack,
  ]);

  // Playhead animation
  useEffect(() => {
    if (!sourceNode || !audioContext) {
      if (playheadRef.current) playheadRef.current.style.display = 'none';
      return;
    }

    let animationFrameId: number;
    const updatePlayhead = () => {
      const now = audioContext.currentTime;
      const currentPlayTime =
        modalTrack.playbackOffset + (now - modalTrack.playbackStartTime) * currentPlaybackSpeed;
      const viewDuration = viewEndTime - viewStartTime;
      const progress = viewDuration > 0 ? (currentPlayTime - viewStartTime) / viewDuration : -1;

      if (playheadRef.current) {
        if (progress >= 0 && progress <= 1) {
          playheadRef.current.style.left = `${progress * 100}%`;
          playheadRef.current.style.display = 'block';
        } else {
          playheadRef.current.style.display = 'none';
        }
      }
      animationFrameId = requestAnimationFrame(updatePlayhead);
    };

    animationFrameId = requestAnimationFrame(updatePlayhead);
    return () => cancelAnimationFrame(animationFrameId);
  }, [
    sourceNode,
    modalTrack.playbackOffset,
    modalTrack.playbackStartTime,
    viewStartTime,
    viewEndTime,
    audioContext,
    currentPlaybackSpeed,
  ]);

  const handleCancel = useCallback(() => {
    stopPlayback();
    setShowAmplifyBar(false);
    updateModalTrack({ editingClipId: null, buffer: null });
  }, [stopPlayback, updateModalTrack]);

  // Close on Escape key
  useEffect(() => {
    if (!editingClipId || !buffer) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        if (showAmplifyBar) {
          setShowAmplifyBar(false);
        } else {
          handleCancel();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [editingClipId, buffer, showAmplifyBar, handleCancel]);

  const requireValidSelection = (): boolean => {
    if (selectionEnd - selectionStart < MIN_SELECTION_GAP) {
      addToast('warning', '請先在波形上選取有效範圍！');
      return false;
    }
    return true;
  };

  const applyAmplify = async () => {
    if (!audioContext || !buffer) return;
    if (!requireValidSelection()) return;

    const gain = parseFloat(amplifyGain);
    if (!Number.isFinite(gain) || gain <= 0) {
      addToast('warning', '請輸入有效的正數音量倍率。');
      return;
    }

    stopPlayback();
    setLoading(true, '正在增強音量...');
    try {
      const newBuf = await amplifyBufferRegion(
        audioContext,
        buffer,
        selectionStart,
        selectionEnd,
        gain,
        { softLimit: amplifySoftLimit }
      );
      updateModalTrack({ buffer: newBuf });
      setShowAmplifyBar(false);
      addToast(
        'success',
        `已套用 ${gain.toFixed(2)}x 音量調整${amplifySoftLimit ? '（軟限幅）' : ''}`
      );
    } catch (e) {
      console.error(e);
      addToast('error', `增強失敗：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setLoading(false, '');
    }
  };

  const handleAction = async (
    action: 'cutout' | 'keep' | 'fadeIn' | 'fadeOut' | 'mute' | 'normalize'
  ) => {
    if (!audioContext || !buffer) return;
    if (!requireValidSelection()) return;

    try {
      if (action === 'cutout') {
        if (!confirm('確定要永久剪除選取區段嗎？')) return;
        stopPlayback();
        setLoading(true, '正在剪除選區...');
        const newBuf = await cutoutBufferRegion(audioContext, buffer, selectionStart, selectionEnd);
        updateModalTrack({
          buffer: newBuf,
          selectionStart: 0,
          selectionEnd: newBuf.duration,
          viewStartTime: 0,
          viewEndTime: newBuf.duration,
        });
        addToast('success', '已剪除選取區段');
      } else if (action === 'keep') {
        if (!confirm('確定要保留選取區段，並捨棄其餘部分嗎？')) return;
        stopPlayback();
        setLoading(true, '正在保留選區...');
        const newBuf = sliceAudioBuffer(audioContext, buffer, selectionStart, selectionEnd);
        updateModalTrack({
          buffer: newBuf,
          selectionStart: 0,
          selectionEnd: newBuf.duration,
          viewStartTime: 0,
          viewEndTime: newBuf.duration,
        });
        addToast('success', '已保留選取區段');
      } else if (action === 'fadeIn') {
        stopPlayback();
        setLoading(true, '正在套用淡入...');
        const newBuf = await fadeAudioRegion(audioContext, buffer, selectionStart, selectionEnd, 'in');
        updateModalTrack({ buffer: newBuf });
        addToast('success', '已套用淡入效果');
      } else if (action === 'fadeOut') {
        stopPlayback();
        setLoading(true, '正在套用淡出...');
        const newBuf = await fadeAudioRegion(audioContext, buffer, selectionStart, selectionEnd, 'out');
        updateModalTrack({ buffer: newBuf });
        addToast('success', '已套用淡出效果');
      } else if (action === 'mute') {
        stopPlayback();
        setLoading(true, '正在靜音選區...');
        const newBuf = await silenceAudioRegion(audioContext, buffer, selectionStart, selectionEnd);
        updateModalTrack({ buffer: newBuf });
        addToast('success', '已將選區設為靜音');
      } else if (action === 'normalize') {
        stopPlayback();
        setLoading(true, '正在正規化音量...');
        const newBuf = await normalizeAudioRegion(audioContext, buffer, selectionStart, selectionEnd);
        updateModalTrack({ buffer: newBuf });
        addToast('success', '已將選區音量正規化至 95% 峰值');
      }
    } catch (e) {
      console.error(e);
      addToast('error', `操作失敗：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setLoading(false, '');
    }
  };

  const handleSave = () => {
    if (!buffer || !editingClipId) return;
    stopPlayback();
    setLoading(true, '正在套用變更...');

    setClips(clips.map((c) => (c.id === editingClipId ? { ...c, buffer } : c)));
    setPlacedClips(
      placedClips.map((pc) => (pc.sourceClipId === editingClipId ? { ...pc, buffer } : pc))
    );

    setShowAmplifyBar(false);
    updateModalTrack({ editingClipId: null, buffer: null });
    setLoading(false, '');
    addToast('success', `已將變更套用至「${editingClipName}」`);
  };

  if (!editingClipId || !buffer) return null;

  const isSelected = selectionEnd - selectionStart > MIN_SELECTION_GAP;
  const viewDuration = viewEndTime - viewStartTime;
  const startPercent = viewDuration > 0 ? ((selectionStart - viewStartTime) / viewDuration) * 100 : -1;
  const endPercent = viewDuration > 0 ? ((selectionEnd - viewStartTime) / viewDuration) * 100 : -1;
  const overlayLeft = Math.max(0, startPercent);
  const overlayRight = Math.min(100, endPercent);
  const overlayWidth = Math.max(0, overlayRight - overlayLeft);
  const showOverlay = isSelected && overlayWidth > 0 && overlayLeft < 100 && overlayRight > 0;
  const showStartHandle = isSelected && startPercent >= -1 && startPercent <= 101;
  const showEndHandle = isSelected && endPercent >= -1 && endPercent <= 101;

  return (
    <div
      className="fixed inset-0 bg-black/60 z-[1000] flex flex-col items-center justify-center p-2 sm:p-4 backdrop-blur-sm transition-opacity safe-all"
      onClick={(e) => {
        if (e.target === e.currentTarget) handleCancel();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="clip-editor-title"
        className="bg-white rounded-xl shadow-2xl w-full max-w-4xl p-4 sm:p-6 relative flex flex-col max-h-[92vh] animate-scale-in"
      >
        <div className="flex items-start justify-between gap-3 border-b pb-3 mb-3 shrink-0">
          <div className="min-w-0">
            <h3
              id="clip-editor-title"
              className="text-lg sm:text-xl font-bold text-gray-800 truncate"
            >
              編輯片段：{editingClipName}
            </h3>
            <div className="flex flex-wrap items-center gap-2 mt-1 text-xs text-gray-500">
              <span className="bg-gray-100 px-2.5 py-0.5 rounded-full font-mono tabular-nums">
                檢視 {formatRulerTime(viewStartTime, 2)} - {formatRulerTime(viewEndTime, 2)}
              </span>
              <span className="bg-gray-100 px-2.5 py-0.5 rounded-full font-mono tabular-nums">
                總長 {formatRulerTime(buffer.duration, 2)}
              </span>
            </div>
          </div>
          <button
            type="button"
            onClick={handleCancel}
            className="text-gray-400 hover:text-gray-800 transition-colors p-1.5 rounded-lg hover:bg-gray-100 touch-target shrink-0"
            aria-label="關閉編輯視窗"
          >
            <X size={22} />
          </button>
        </div>

        <div className="flex-grow overflow-y-auto py-1 flex flex-col gap-4">
          {/* Waveform container wired to useWaveformGestures */}
          <div
            className={`waveform-container !h-[160px] sm:!h-[190px] ${
              isDragging ? 'ring-2 ring-primary/40' : ''
            }`}
            style={{ touchAction: 'none' }}
            ref={containerRef}
            {...containerProps}
          >
            <div
              ref={playheadRef}
              className="absolute w-[2px] h-full bg-danger top-0 left-0 pointer-events-none z-10 hidden"
            />
            <canvas ref={canvasRef} className="block w-full h-full pointer-events-none" />

            {/* Selection highlight */}
            {showOverlay && (
              <div
                className="absolute top-0 h-full bg-primary/20 border-x-2 border-primary pointer-events-none box-border z-[5]"
                style={{ left: `${overlayLeft}%`, width: `${overlayWidth}%` }}
              />
            )}

            {/* Draggable Start Handle with generous touch target */}
            {showStartHandle && (
              <div
                {...startHandleProps}
                style={{
                  left: `${Math.max(0, Math.min(100, startPercent))}%`,
                  touchAction: 'none',
                }}
                className="absolute top-0 h-full w-9 -translate-x-1/2 cursor-ew-resize z-20 flex flex-col items-center justify-start group"
                title="拖曳調整選區起點"
                aria-label="選區起點把手"
              >
                <div className="w-[3px] h-full bg-primary group-hover:bg-primary-dark transition-colors" />
                <div className="absolute top-1.5 w-3.5 h-6 rounded bg-primary border-2 border-white shadow-md group-hover:scale-110 transition-transform" />
              </div>
            )}

            {/* Draggable End Handle with generous touch target */}
            {showEndHandle && (
              <div
                {...endHandleProps}
                style={{
                  left: `${Math.max(0, Math.min(100, endPercent))}%`,
                  touchAction: 'none',
                }}
                className="absolute top-0 h-full w-9 -translate-x-1/2 cursor-ew-resize z-20 flex flex-col items-center justify-start group"
                title="拖曳調整選區終點"
                aria-label="選區終點把手"
              >
                <div className="w-[3px] h-full bg-primary group-hover:bg-primary-dark transition-colors" />
                <div className="absolute top-1.5 w-3.5 h-6 rounded bg-primary border-2 border-white shadow-md group-hover:scale-110 transition-transform" />
              </div>
            )}
          </div>

          {/* Zoom, Pan, Reset, Selection Zoom, and Vertical Zoom controls */}
          <div className="flex flex-wrap justify-between items-center gap-3 bg-gray-50 border border-gray-200 rounded-lg px-3 py-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                className="btn btn-default !py-1.5 !px-2.5 !text-xs"
                onClick={() => pan(-1)}
                title="向左平移"
                aria-label="向左平移"
              >
                ◀
              </button>
              <button
                type="button"
                className="btn btn-default !py-1.5 !px-2.5 !text-xs"
                onClick={() => zoom(2.0)}
                title="縮小檢視"
                aria-label="縮小檢視"
              >
                <ZoomOut size={14} />
              </button>
              <button
                type="button"
                className="btn btn-default !py-1.5 !px-2.5 !text-xs"
                onClick={() => zoom(0.5)}
                title="放大檢視"
                aria-label="放大檢視"
              >
                <ZoomIn size={14} />
              </button>
              <button
                type="button"
                className="btn btn-default !py-1.5 !px-2.5 !text-xs"
                onClick={() => pan(1)}
                title="向右平移"
                aria-label="向右平移"
              >
                ▶
              </button>
              <button
                type="button"
                className="btn btn-default !py-1.5 !px-2.5 !text-xs"
                onClick={zoomToSelection}
                disabled={!isSelected}
                title="縮放至選取範圍"
              >
                <Maximize2 size={14} /> <span className="hidden sm:inline">選區縮放</span>
              </button>
              <button
                type="button"
                className="btn btn-default !py-1.5 !px-2.5 !text-xs"
                onClick={resetView}
                title="重設檢視 (100%)"
              >
                <RotateCcw size={14} /> <span className="hidden sm:inline">100%</span>
              </button>
            </div>

            <div className="flex items-center gap-2 min-w-[160px]">
              <span className="text-xs text-gray-500 whitespace-nowrap">垂直倍率</span>
              <input
                type="range"
                min="0.5"
                max="8"
                step="0.1"
                value={verticalZoom}
                onChange={(e) => setVerticalZoom(parseFloat(e.target.value))}
                className="!w-24"
                aria-label="垂直振幅縮放"
              />
              <span className="text-xs font-mono text-gray-700 w-9 text-right tabular-nums">
                {verticalZoom.toFixed(1)}x
              </span>
            </div>
          </div>

          {/* Selection time inputs */}
          <div className="flex flex-wrap justify-center items-end gap-4">
            <div className="flex flex-col">
              <label className="text-xs text-gray-500 mb-1">開始時間 (秒)</label>
              <input
                type="number"
                step="0.001"
                min="0"
                max={buffer.duration}
                className="input !py-1.5 text-right w-32 font-mono tabular-nums"
                value={Number(selectionStart.toFixed(3))}
                onChange={(e) => {
                  const val = parseFloat(e.target.value);
                  if (Number.isFinite(val)) {
                    const clamped = Math.max(0, Math.min(buffer.duration, val));
                    updateModalTrack({
                      selectionStart: clamped,
                      selectionEnd: Math.max(clamped, selectionEnd),
                    });
                  }
                }}
              />
            </div>
            <div className="flex flex-col">
              <label className="text-xs text-gray-500 mb-1">結束時間 (秒)</label>
              <input
                type="number"
                step="0.001"
                min="0"
                max={buffer.duration}
                className="input !py-1.5 text-right w-32 font-mono tabular-nums"
                value={Number(selectionEnd.toFixed(3))}
                onChange={(e) => {
                  const val = parseFloat(e.target.value);
                  if (Number.isFinite(val)) {
                    const clamped = Math.max(0, Math.min(buffer.duration, val));
                    updateModalTrack({
                      selectionStart: Math.min(selectionStart, clamped),
                      selectionEnd: clamped,
                    });
                  }
                }}
              />
            </div>
            <div className="text-xs text-gray-500 pb-2 font-mono tabular-nums">
              選取長度：{formatRulerTime(Math.max(0, selectionEnd - selectionStart), 2)}
            </div>
          </div>

          {/* Editing actions */}
          <div className="card !p-3 sm:!p-4 bg-gray-50/70 shadow-none border border-gray-200">
            <h4 className="font-semibold text-gray-700 mb-2.5 text-sm">
              操作選區（此處操作會修改此片段，按「套用至列表」後生效）
            </h4>
            <div className="flex flex-wrap justify-center gap-2">
              <button
                type="button"
                disabled={!isSelected}
                className={`btn !text-xs sm:!text-sm !px-3 !py-2 ${
                  showAmplifyBar ? 'btn-warning ring-2 ring-warning/40' : 'btn-warning'
                }`}
                onClick={() => setShowAmplifyBar((prev) => !prev)}
              >
                <Volume2 size={15} /> 增強
              </button>
              <button
                type="button"
                disabled={!isSelected}
                className="btn btn-default !text-xs sm:!text-sm !px-3 !py-2"
                onClick={() => void handleAction('fadeIn')}
              >
                <TrendingUp size={15} /> 淡入
              </button>
              <button
                type="button"
                disabled={!isSelected}
                className="btn btn-default !text-xs sm:!text-sm !px-3 !py-2"
                onClick={() => void handleAction('fadeOut')}
              >
                <TrendingDown size={15} /> 淡出
              </button>
              <button
                type="button"
                disabled={!isSelected}
                className="btn btn-default !text-xs sm:!text-sm !px-3 !py-2"
                onClick={() => void handleAction('mute')}
              >
                <VolumeX size={15} /> 靜音
              </button>
              <button
                type="button"
                disabled={!isSelected}
                className="btn btn-default !text-xs sm:!text-sm !px-3 !py-2"
                onClick={() => void handleAction('normalize')}
              >
                <Gauge size={15} /> 正規化
              </button>
              <button
                type="button"
                disabled={!isSelected}
                className="btn btn-danger !text-xs sm:!text-sm !px-3 !py-2"
                onClick={() => void handleAction('cutout')}
              >
                <Scissors size={15} /> 剪除
              </button>
              <button
                type="button"
                disabled={!isSelected}
                className="btn btn-primary !text-xs sm:!text-sm !px-3 !py-2"
                onClick={() => void handleAction('keep')}
              >
                <Target size={15} /> 保留
              </button>
            </div>

            {/* Inline Amplify control bar (replaces prompt()) */}
            {showAmplifyBar && (
              <div className="mt-3 p-3 bg-white border border-warning/40 rounded-lg flex flex-wrap items-center justify-between gap-3 animate-fade-in">
                <div className="flex flex-wrap items-center gap-2.5">
                  <label htmlFor="clip-amplify-gain" className="text-xs font-medium text-gray-700">
                    音量倍率
                  </label>
                  <input
                    id="clip-amplify-gain"
                    type="number"
                    min="0.1"
                    max="10"
                    step="0.1"
                    value={amplifyGain}
                    onChange={(e) => setAmplifyGain(e.target.value)}
                    className="input !py-1 !px-2 w-20 text-right font-mono tabular-nums"
                  />
                  <div className="flex items-center gap-1">
                    {AMPLIFY_PRESETS.map((preset) => (
                      <button
                        key={preset}
                        type="button"
                        onClick={() => setAmplifyGain(String(preset))}
                        className={`px-2 py-1 rounded text-xs font-mono border transition-colors ${
                          parseFloat(amplifyGain) === preset
                            ? 'bg-warning/15 border-warning text-warning-dark font-semibold'
                            : 'bg-gray-50 border-gray-200 text-gray-600 hover:bg-gray-100'
                        }`}
                      >
                        {preset}x
                      </button>
                    ))}
                  </div>
                  <label className="inline-flex items-center gap-1.5 text-xs text-gray-700 cursor-pointer select-none ml-1">
                    <input
                      type="checkbox"
                      checked={amplifySoftLimit}
                      onChange={(e) => setAmplifySoftLimit(e.target.checked)}
                      className="w-4 h-4 rounded text-primary focus:ring-primary"
                    />
                    軟限幅防爆音
                  </label>
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    className="btn btn-default !py-1.5 !px-3 !text-xs"
                    onClick={() => setShowAmplifyBar(false)}
                  >
                    取消
                  </button>
                  <button
                    type="button"
                    className="btn btn-warning !py-1.5 !px-3 !text-xs"
                    onClick={() => void applyAmplify()}
                  >
                    套用增強
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>

        <div className="flex flex-wrap justify-between items-center gap-2 pt-3 border-t mt-3 shrink-0">
          <button
            type="button"
            className={`btn ${sourceNode ? 'btn-danger' : 'btn-default'}`}
            onClick={() => void playSelection()}
          >
            {sourceNode ? <Pause size={18} /> : <Play size={18} />}
            {sourceNode ? '暫停' : '播放片段'}
          </button>
          <div className="flex gap-2">
            <button type="button" className="btn btn-default" onClick={handleCancel}>
              <X size={18} /> 取消
            </button>
            <button type="button" className="btn btn-primary" onClick={handleSave}>
              <Check size={18} /> 套用至列表
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
