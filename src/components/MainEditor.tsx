import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Play,
  Pause,
  Scissors,
  Volume2,
  VolumeX,
  Target,
  Search,
  Layers,
  X,
  AlignLeft,
  Download,
  Wrench,
  Sliders,
  Repeat,
  ZoomIn,
  ZoomOut,
  RotateCcw,
  Maximize2,
  ChevronLeft,
  ChevronRight,
  FlipHorizontal,
  Sparkles,
  TrendingUp,
  TrendingDown,
} from 'lucide-react';
import { useAudioStore } from '../store/useAudioStore';
import { drawWaveform, drawSecondaryWaveform, formatRulerTime } from '../utils/waveformDraw';
import { useWaveformGestures } from '../hooks/useWaveformGestures';
import {
  amplifyBufferRegion,
  cutoutBufferRegion,
  sliceAudioBuffer,
  fadeAudioRegion,
  silenceAudioRegion,
  reverseAudioRegion,
  normalizeAudioRegion,
  findSegmentsByVolume,
  findSegmentsByFrequency,
  estimateFrequencyAtTime,
} from '../utils/audioOperations';
import type { Segment, TrackHeightMode } from '../types/audio';
import MixerTrack from './MixerTrack';
import WaveformMinimap from './WaveformMinimap';
import EqualizerPanel from './EqualizerPanel';

interface MainEditorProps {
  onOpenRepair?: () => void;
}

const SPEED_OPTIONS = [0.5, 0.75, 1.0, 1.25, 1.5, 2.0];
const HEIGHT_OPTIONS: Array<{ mode: TrackHeightMode; label: string; className: string }> = [
  { mode: 'compact', label: '緊湊', className: 'h-36 sm:h-44' },
  { mode: 'normal', label: '標準', className: 'h-48 sm:h-64' },
  { mode: 'tall', label: '加高', className: 'h-64 sm:h-80' },
];
const MIN_VIEW_DURATION = 0.01;
const MAX_ZOOM_FACTOR = 100;

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, value));
}

function gainToDb(gain: number): number {
  return 20 * Math.log10(Math.max(0.01, gain));
}

function dbToGain(db: number): number {
  return Math.pow(10, db / 20);
}

function zoomRatioToSlider(ratio: number): number {
  const clamped = clamp(ratio, 1, MAX_ZOOM_FACTOR);
  return Math.log(clamped) / Math.log(MAX_ZOOM_FACTOR);
}

function sliderToZoomRatio(slider: number): number {
  const clamped = clamp(slider, 0, 1);
  return Math.pow(MAX_ZOOM_FACTOR, clamped);
}

function secondsToMinSec(s: number): string {
  const safe = Math.max(0, Number.isFinite(s) ? s : 0);
  const m = Math.floor(safe / 60);
  const sec = (safe - m * 60).toFixed(2).padStart(5, '0');
  return `${m}:${sec}`;
}

function parseTimeInput(str: string, useMinSec: boolean): number | null {
  const trimmed = str.trim();
  if (!trimmed) return null;
  if (trimmed.includes(':')) {
    const parts = trimmed.split(':');
    if (parts.length !== 2) return null;
    const m = parseFloat(parts[0]);
    const sec = parseFloat(parts[1]);
    if (!Number.isFinite(m) || !Number.isFinite(sec) || m < 0 || sec < 0) return null;
    return m * 60 + sec;
  }
  const num = parseFloat(trimmed);
  if (!Number.isFinite(num) || num < 0) return null;
  return useMinSec ? num : num;
}

export default function MainEditor({ onOpenRepair }: MainEditorProps = {}) {
  const {
    mainTrack,
    updateMainTrack,
    audioContext,
    setLoading,
    clips,
    setClips,
    foundSegments,
    currentSegmentIndex,
    setSegmentsState,
    currentPlaybackSpeed,
    setPlaybackSpeed,
    speedLastUpdate,
    speedAccumulatedTime,
    globalHoverTime,
    setGlobalHoverTime,
    globalHoverHz,
    setGlobalHoverHz,
    pushHistory,
    undo,
    redo,
    mainTrackHistory,
    mainTrackRedoHistory,
    settings,
    showMixerOnMain,
    setShowMixerOnMain,
    showAllSearchTargets,
    setShowAllSearchTargets,
    placedClips,
    verticalZoom,
    setVerticalZoom,
    trackHeight,
    setTrackHeight,
    loopPlayback,
    setLoopPlayback,
    eqSettings,
    addToast,
    openExportModal,
    exportRequest,
    modalTrack,
    showClipsModal,
  } = useAudioStore();

  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const mixerCanvasRef = useRef<HTMLCanvasElement>(null);
  const overlayRef = useRef<HTMLDivElement>(null);
  const playheadRef = useRef<HTMLDivElement>(null);

  // Search controls state
  const [searchType, setSearchType] = useState<'volume' | 'frequency'>('volume');
  const [volumeMode, setVolumeMode] = useState<'loud' | 'silent'>('silent');
  const [freqBand, setFreqBand] = useState<'low' | 'mid' | 'high' | 'custom'>('low');
  const [customMinHz, setCustomMinHz] = useState(500);
  const [customMaxHz, setCustomMaxHz] = useState(2000);
  const [threshold, setThreshold] = useState(0.05);
  const [minDur, setMinDur] = useState(0.5);

  // UI panels & modals state
  const [showMobileOps, setShowMobileOps] = useState(false);
  const [showSearchModal, setShowSearchModal] = useState(false);
  const [showEqPanel, setShowEqPanel] = useState(false);
  const [showAmplifyModal, setShowAmplifyModal] = useState(false);
  const [amplifyGain, setAmplifyGain] = useState(1.5);
  const [amplifySoftLimit, setAmplifySoftLimit] = useState(true);
  const [isSearching, setIsSearching] = useState(false);

  // Manual time input draft state (avoids overwriting mid-edit with .toFixed(2))
  const [useMinSec, setUseMinSec] = useState(false);
  const [editingTimeField, setEditingTimeField] = useState<'start' | 'end' | null>(null);
  const [draftStart, setDraftStart] = useState('');
  const [draftEnd, setDraftEnd] = useState('');

  const isSelectionActive = mainTrack.selectionEnd - mainTrack.selectionStart > 0.001;
  const selectionDuration = Math.max(0, mainTrack.selectionEnd - mainTrack.selectionStart);
  const totalDuration = mainTrack.buffer?.duration ?? 0;
  const viewDuration = Math.max(0, mainTrack.viewEndTime - mainTrack.viewStartTime);
  const currentZoomRatio =
    totalDuration > 0 && viewDuration > 0
      ? clamp(totalDuration / viewDuration, 1, MAX_ZOOM_FACTOR)
      : 1;
  const heightClass =
    HEIGHT_OPTIONS.find((opt) => opt.mode === trackHeight)?.className ?? 'h-48 sm:h-64';

  // Gesture callbacks (memoized to avoid unnecessary hook updates)
  const handleUpdateSelection = useCallback(
    (start: number, end: number) => {
      updateMainTrack({ selectionStart: start, selectionEnd: end });
    },
    [updateMainTrack]
  );

  const handleUpdateView = useCallback(
    (start: number, end: number) => {
      updateMainTrack({ viewStartTime: start, viewEndTime: end });
    },
    [updateMainTrack]
  );

  const handleDragEnd = useCallback(
    (start: number, end: number) => {
      const state = useAudioStore.getState();
      if (state.settings.mobileModalMode && end - start > 0.001) {
        setShowMobileOps(true);
      }
    },
    []
  );

  const handleHover = useCallback(
    (timeSeconds: number | null) => {
      const state = useAudioStore.getState();
      const buf = state.mainTrack.buffer;
      if (timeSeconds === null || !buf || timeSeconds < 0 || timeSeconds > buf.duration) {
        setGlobalHoverTime(null);
        setGlobalHoverHz(null);
        return;
      }
      setGlobalHoverTime(timeSeconds);
      if (state.settings.showHoverHz) {
        setGlobalHoverHz(estimateFrequencyAtTime(buf, timeSeconds));
      } else {
        setGlobalHoverHz(null);
      }
    },
    [setGlobalHoverHz, setGlobalHoverTime]
  );

  const { containerProps, startHandleProps, endHandleProps, isDragging } = useWaveformGestures({
    containerRef,
    canvasRef,
    buffer: mainTrack.buffer,
    viewStartTime: mainTrack.viewStartTime,
    viewEndTime: mainTrack.viewEndTime,
    selectionStart: mainTrack.selectionStart,
    selectionEnd: mainTrack.selectionEnd,
    rulerHeight: 20,
    minViewDuration: MIN_VIEW_DURATION,
    onUpdateSelection: handleUpdateSelection,
    onUpdateView: handleUpdateView,
    onDragEnd: handleDragEnd,
    onHover: handleHover,
  });

  // Draw main waveform (HiDPI managed inside drawWaveform)
  useEffect(() => {
    const container = containerRef.current;
    const canvas = canvasRef.current;
    if (!container || !canvas || !mainTrack.buffer) return;

    const renderMain = () => {
      drawWaveform({
        canvas,
        buffer: mainTrack.buffer!,
        viewStartTime: mainTrack.viewStartTime,
        viewEndTime: mainTrack.viewEndTime,
        isMain: true,
        rulerHeight: 20,
        verticalZoom,
      });

      if (mixerCanvasRef.current && showMixerOnMain) {
        drawSecondaryWaveform(
          mixerCanvasRef.current,
          placedClips,
          mainTrack.viewStartTime,
          mainTrack.viewEndTime,
          { verticalZoom }
        );
      }
    };

    renderMain();

    const resizeObserver = new ResizeObserver((entries) => {
      for (const entry of entries) {
        if (entry.contentRect.width > 0 && entry.contentRect.height > 0) {
          renderMain();
        }
      }
    });

    resizeObserver.observe(container);
    return () => resizeObserver.disconnect();
  }, [
    mainTrack.buffer,
    mainTrack.viewStartTime,
    mainTrack.viewEndTime,
    verticalZoom,
    trackHeight,
    showMixerOnMain,
    placedClips,
  ]);

  // Clear secondary canvas immediately when mixer overlay is toggled off
  useEffect(() => {
    const mixerCanvas = mixerCanvasRef.current;
    if (!mixerCanvas || !mainTrack.buffer) return;
    if (showMixerOnMain) {
      drawSecondaryWaveform(
        mixerCanvas,
        placedClips,
        mainTrack.viewStartTime,
        mainTrack.viewEndTime,
        { verticalZoom }
      );
    } else {
      const ctx = mixerCanvas.getContext('2d');
      if (ctx) ctx.clearRect(0, 0, mixerCanvas.width, mixerCanvas.height);
    }
  }, [
    placedClips,
    showMixerOnMain,
    mainTrack.viewStartTime,
    mainTrack.viewEndTime,
    mainTrack.buffer,
    verticalZoom,
    trackHeight,
  ]);

  // Update selection overlay position
  useEffect(() => {
    const { selectionStart, selectionEnd, viewStartTime, viewEndTime } = mainTrack;
    if (!overlayRef.current) return;
    const dur = viewEndTime - viewStartTime;
    if (dur <= 0 || selectionEnd - selectionStart <= 0.001) {
      overlayRef.current.style.display = 'none';
      return;
    }
    const left = Math.max(0, ((selectionStart - viewStartTime) / dur) * 100);
    const right = Math.min(100, ((selectionEnd - viewStartTime) / dur) * 100);
    const width = Math.max(0, right - left);
    if (width <= 0 || left >= 100 || right <= 0) {
      overlayRef.current.style.display = 'none';
    } else {
      overlayRef.current.style.display = 'block';
      overlayRef.current.style.left = `${left}%`;
      overlayRef.current.style.width = `${width}%`;
    }
  }, [mainTrack]);

  // Playhead animation frame (supports live speed change & loop wrapping)
  useEffect(() => {
    let animationFrameId = 0;

    const updatePlayhead = () => {
      const el = playheadRef.current;
      if (mainTrack.sourceNode && audioContext && el) {
        const now = audioContext.currentTime;
        const elapsed = speedAccumulatedTime + (now - speedLastUpdate) * currentPlaybackSpeed;
        let currentPlayTime = mainTrack.playbackOffset + elapsed;

        if (loopPlayback && mainTrack.buffer) {
          const loopStart = mainTrack.playbackOffset;
          const selDur = mainTrack.selectionEnd - mainTrack.selectionStart;
          const loopDur = selDur > 0.001 ? selDur : mainTrack.buffer.duration;
          if (loopDur > 0.001) {
            currentPlayTime = loopStart + (elapsed % loopDur);
          }
        }

        const span = mainTrack.viewEndTime - mainTrack.viewStartTime;
        const progress = span > 0 ? (currentPlayTime - mainTrack.viewStartTime) / span : -1;

        if (progress >= 0 && progress <= 1) {
          el.style.left = `${progress * 100}%`;
          el.style.display = 'block';
        } else {
          el.style.display = 'none';
        }
        animationFrameId = requestAnimationFrame(updatePlayhead);
      } else if (el) {
        el.style.display = 'none';
      }
    };

    if (mainTrack.sourceNode) {
      animationFrameId = requestAnimationFrame(updatePlayhead);
    } else if (playheadRef.current) {
      playheadRef.current.style.display = 'none';
    }

    return () => cancelAnimationFrame(animationFrameId);
  }, [
    mainTrack.sourceNode,
    mainTrack.playbackOffset,
    mainTrack.viewStartTime,
    mainTrack.viewEndTime,
    mainTrack.selectionStart,
    mainTrack.selectionEnd,
    mainTrack.buffer,
    audioContext,
    currentPlaybackSpeed,
    speedAccumulatedTime,
    speedLastUpdate,
    loopPlayback,
  ]);

  // Pan & Zoom helpers
  const pan = (direction: -1 | 1) => {
    if (!mainTrack.buffer) return;
    const dur = mainTrack.buffer.duration;
    const span = mainTrack.viewEndTime - mainTrack.viewStartTime;
    const panAmount = span * 0.25 * direction;
    let newStart = mainTrack.viewStartTime + panAmount;
    let newEnd = mainTrack.viewEndTime + panAmount;

    if (newStart < 0) {
      newEnd -= newStart;
      newStart = 0;
    }
    if (newEnd > dur) {
      newStart -= newEnd - dur;
      newEnd = dur;
    }
    updateMainTrack({
      viewStartTime: Math.max(0, newStart),
      viewEndTime: Math.min(dur, newEnd),
    });
  };

  const applyZoomDuration = (targetDuration: number) => {
    if (!mainTrack.buffer) return;
    const dur = mainTrack.buffer.duration;
    const minDur = Math.min(MIN_VIEW_DURATION, dur);
    const clampedDur = clamp(targetDuration, minDur, dur);
    const currentSpan = mainTrack.viewEndTime - mainTrack.viewStartTime;
    const center = isSelectionActive
      ? (mainTrack.selectionStart + mainTrack.selectionEnd) / 2
      : mainTrack.viewStartTime + currentSpan / 2;

    let newStart = center - clampedDur / 2;
    let newEnd = newStart + clampedDur;
    if (newStart < 0) {
      newStart = 0;
      newEnd = Math.min(dur, clampedDur);
    }
    if (newEnd > dur) {
      newEnd = dur;
      newStart = Math.max(0, dur - clampedDur);
    }
    updateMainTrack({ viewStartTime: newStart, viewEndTime: newEnd });
  };

  const zoom = (factor: number) => {
    if (!mainTrack.buffer) return;
    const currentSpan = mainTrack.viewEndTime - mainTrack.viewStartTime;
    applyZoomDuration(currentSpan * factor);
  };

  const zoomToSelection = () => {
    if (!mainTrack.buffer || !isSelectionActive) return;
    const dur = mainTrack.buffer.duration;
    const pad = Math.max(0.01, selectionDuration * 0.05);
    const nextStart = clamp(mainTrack.selectionStart - pad, 0, dur);
    const nextEnd = clamp(mainTrack.selectionEnd + pad, Math.min(dur, nextStart + MIN_VIEW_DURATION), dur);
    updateMainTrack({ viewStartTime: nextStart, viewEndTime: nextEnd });
  };

  const resetZoom = () => {
    if (!mainTrack.buffer) return;
    updateMainTrack({ viewStartTime: 0, viewEndTime: mainTrack.buffer.duration });
  };

  const selectAll = () => {
    if (!mainTrack.buffer) return;
    updateMainTrack({
      selectionStart: 0,
      selectionEnd: mainTrack.buffer.duration,
    });
  };

  const playSelection = () => {
    useAudioStore.getState().toggleMainPlayback();
  };

  const handleOpenExport = () => {
    if (!mainTrack.buffer) return;
    openExportModal({ mode: isSelectionActive ? 'selection' : 'main' });
  };

  // Manual time input handlers
  const handleTimeFocus = (field: 'start' | 'end') => {
    setEditingTimeField(field);
    if (field === 'start') {
      setDraftStart(
        useMinSec ? secondsToMinSec(mainTrack.selectionStart) : mainTrack.selectionStart.toFixed(2)
      );
    } else {
      setDraftEnd(
        useMinSec ? secondsToMinSec(mainTrack.selectionEnd) : mainTrack.selectionEnd.toFixed(2)
      );
    }
  };

  const commitTimeEdit = (field: 'start' | 'end') => {
    if (!mainTrack.buffer) {
      setEditingTimeField(null);
      return;
    }
    const raw = field === 'start' ? draftStart : draftEnd;
    const parsed = parseTimeInput(raw, useMinSec);
    if (parsed !== null) {
      const clamped = clamp(parsed, 0, mainTrack.buffer.duration);
      if (field === 'start') {
        const nextEnd = Math.max(clamped, mainTrack.selectionEnd);
        updateMainTrack({ selectionStart: clamped, selectionEnd: nextEnd });
      } else {
        const nextStart = Math.min(mainTrack.selectionStart, clamped);
        updateMainTrack({ selectionStart: nextStart, selectionEnd: clamped });
      }
    }
    setEditingTimeField(null);
  };

  const handleTimeKeyDown = (field: 'start' | 'end', e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      commitTimeEdit(field);
      e.currentTarget.blur();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      setEditingTimeField(null);
      e.currentTarget.blur();
    }
  };

  const displayedStart =
    editingTimeField === 'start'
      ? draftStart
      : useMinSec
        ? secondsToMinSec(mainTrack.selectionStart)
        : mainTrack.selectionStart.toFixed(2);

  const displayedEnd =
    editingTimeField === 'end'
      ? draftEnd
      : useMinSec
        ? secondsToMinSec(mainTrack.selectionEnd)
        : mainTrack.selectionEnd.toFixed(2);

  // Region edit actions
  const handleAction = useCallback(
    async (
      action:
        | 'extract'
        | 'amplify'
        | 'cutout'
        | 'keep'
        | 'fadeIn'
        | 'fadeOut'
        | 'silence'
        | 'reverse'
        | 'normalize'
    ) => {
      if (!audioContext || !mainTrack.buffer) return;

      const { selectionStart, selectionEnd, buffer } = mainTrack;
      if (selectionEnd - selectionStart <= 0.001) {
        addToast('warning', '請先在波形上選取有效範圍！');
        return;
      }

      if (action === 'amplify') {
        setShowAmplifyModal(true);
        return;
      }

      try {
        if (action === 'extract') {
          setLoading(true, '正在提取片段...');
          const sliced = sliceAudioBuffer(audioContext, buffer, selectionStart, selectionEnd);
          setClips([...clips, { id: Date.now(), name: `片段 ${clips.length + 1}`, buffer: sliced }]);
          setLoading(false, '片段已成功提取至列表！');
          addToast('success', `已提取「片段 ${clips.length + 1}」至片段列表！`);
        } else if (action === 'cutout') {
          if (!confirm('確定要永久剪除選取區段嗎？')) return;
          pushHistory(buffer);
          setLoading(true, '正在剪除選區...');
          const newBuf = await cutoutBufferRegion(audioContext, buffer, selectionStart, selectionEnd);
          updateMainTrack({
            buffer: newBuf,
            selectionStart: Math.min(selectionStart, newBuf.duration),
            selectionEnd: Math.min(selectionStart, newBuf.duration),
            viewStartTime: Math.min(mainTrack.viewStartTime, newBuf.duration),
            viewEndTime: Math.min(mainTrack.viewEndTime, newBuf.duration),
          });
          setLoading(false, '選區已剪除！');
          addToast('success', '已永久剪除選取區段（可按 Ctrl+Z 復原）。');
        } else if (action === 'keep') {
          if (!confirm('確定要保留選取區段，並捨棄其餘部分嗎？')) return;
          pushHistory(buffer);
          setLoading(true, '正在保留選區...');
          const newBuf = sliceAudioBuffer(audioContext, buffer, selectionStart, selectionEnd);
          updateMainTrack({
            buffer: newBuf,
            selectionStart: 0,
            selectionEnd: newBuf.duration,
            viewStartTime: 0,
            viewEndTime: newBuf.duration,
          });
          setLoading(false, '選區已保留！');
          addToast('success', '已保留選取區段（可按 Ctrl+Z 復原）。');
        } else if (action === 'fadeIn' || action === 'fadeOut') {
          const label = action === 'fadeIn' ? '淡入' : '淡出';
          pushHistory(buffer);
          setLoading(true, `正在套用${label}...`);
          const newBuf = await fadeAudioRegion(
            audioContext,
            buffer,
            selectionStart,
            selectionEnd,
            action === 'fadeIn' ? 'in' : 'out'
          );
          updateMainTrack({ buffer: newBuf });
          setLoading(false, `已套用${label}！`);
          addToast('success', `已對選區套用平滑${label}！`);
        } else if (action === 'silence') {
          pushHistory(buffer);
          setLoading(true, '正在靜音選區...');
          const newBuf = await silenceAudioRegion(audioContext, buffer, selectionStart, selectionEnd);
          updateMainTrack({ buffer: newBuf });
          setLoading(false, '選區已靜音！');
          addToast('success', '已將選取區段設為靜音！');
        } else if (action === 'reverse') {
          pushHistory(buffer);
          setLoading(true, '正在反轉選區...');
          const newBuf = await reverseAudioRegion(audioContext, buffer, selectionStart, selectionEnd);
          updateMainTrack({ buffer: newBuf });
          setLoading(false, '選區已反轉！');
          addToast('success', '已反轉選取區段！');
        } else if (action === 'normalize') {
          pushHistory(buffer);
          setLoading(true, '正在正規化音量...');
          const newBuf = await normalizeAudioRegion(
            audioContext,
            buffer,
            selectionStart,
            selectionEnd,
            0.95
          );
          updateMainTrack({ buffer: newBuf });
          setLoading(false, '音量已正規化至 95% 峰值！');
          addToast('success', '選區音量已正規化（目標峰值 95%）！');
        }
      } catch (e) {
        console.error(e);
        const msg = e instanceof Error ? e.message : String(e);
        setLoading(false, `操作失敗: ${msg}`);
        addToast('error', `操作失敗：${msg}`);
      }
    },
    [audioContext, mainTrack, clips, setClips, pushHistory, updateMainTrack, setLoading, addToast]
  );

  const handleConfirmAmplify = async () => {
    if (!audioContext || !mainTrack.buffer) return;
    if (!isSelectionActive) {
      addToast('warning', '請先在波形上選取有效範圍！');
      setShowAmplifyModal(false);
      return;
    }
    const safeGain = clamp(amplifyGain, 0.1, 5.0);
    try {
      setShowAmplifyModal(false);
      pushHistory(mainTrack.buffer);
      setLoading(true, '正在調整選區音量...');
      const newBuf = await amplifyBufferRegion(
        audioContext,
        mainTrack.buffer,
        mainTrack.selectionStart,
        mainTrack.selectionEnd,
        safeGain,
        { softLimit: amplifySoftLimit }
      );
      updateMainTrack({ buffer: newBuf });
      const db = gainToDb(safeGain);
      const dbText = `${db >= 0 ? '+' : ''}${db.toFixed(1)} dB`;
      setLoading(false, `音量已調整為 ${safeGain.toFixed(2)}x (${dbText})！`);
      addToast(
        'success',
        `已調整音量為 ${safeGain.toFixed(2)}x (${dbText})${amplifySoftLimit ? '，已啟用軟限幅防爆音' : ''}。`
      );
    } catch (e) {
      console.error(e);
      const msg = e instanceof Error ? e.message : String(e);
      setLoading(false, `音量調整失敗: ${msg}`);
      addToast('error', `音量調整失敗：${msg}`);
    }
  };

  // Close amplify modal with Escape
  useEffect(() => {
    if (!showAmplifyModal) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setShowAmplifyModal(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [showAmplifyModal]);

  // Global keyboard shortcuts for editor actions
  useEffect(() => {
    const handleKeydown = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (
        exportRequest !== null ||
        modalTrack.editingClipId !== null ||
        showClipsModal ||
        showAmplifyModal
      ) {
        return;
      }

      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT')
      ) {
        return;
      }

      const key = e.key.toLowerCase();
      const s = settings.shortcuts;

      if (key === s.extract.toLowerCase()) {
        e.preventDefault();
        void handleAction('extract');
      } else if (key === s.amplify.toLowerCase()) {
        e.preventDefault();
        void handleAction('amplify');
      } else if (key === s.cutout.toLowerCase()) {
        e.preventDefault();
        void handleAction('cutout');
      } else if (key === s.keep.toLowerCase()) {
        e.preventDefault();
        void handleAction('keep');
      }
    };
    window.addEventListener('keydown', handleKeydown);
    return () => window.removeEventListener('keydown', handleKeydown);
  }, [
    settings.shortcuts,
    handleAction,
    exportRequest,
    modalTrack.editingClipId,
    showClipsModal,
    showAmplifyModal,
  ]);

  // Smart Search
  const performSearch = async () => {
    if (!mainTrack.buffer || isSearching) return;

    if (searchType === 'frequency' && freqBand === 'custom' && customMaxHz <= customMinHz) {
      addToast('warning', '自訂頻段的上限頻率必須大於下限頻率。');
      return;
    }

    setIsSearching(true);
    setLoading(true, '正在智慧分析音訊段落...');
    setSegmentsState([], -1);
    setShowSearchModal(false);

    try {
      const buf = mainTrack.buffer;
      let segments: Segment[] = [];
      if (searchType === 'volume') {
        segments = await findSegmentsByVolume(buf, threshold, minDur, volumeMode);
      } else {
        segments = await findSegmentsByFrequency(
          buf,
          threshold,
          freqBand,
          minDur,
          freqBand === 'custom' ? { minHz: customMinHz, maxHz: customMaxHz } : undefined
        );
      }

      if (segments.length > 0) {
        setSegmentsState(segments, 0);
        const first = segments[0];
        const pad = Math.max(0.5, (first.end - first.start) * 0.5);
        updateMainTrack({
          selectionStart: first.start,
          selectionEnd: first.end,
          viewStartTime: Math.max(0, first.start - pad),
          viewEndTime: Math.min(buf.duration, first.end + pad),
        });
        setShowAllSearchTargets(true);
        setLoading(false, `智慧尋找完成，共找到 ${segments.length} 個區段。`);
        addToast('success', `找到 ${segments.length} 個符合條件的區段！`);
        if (settings.mobileModalMode) setShowMobileOps(true);
      } else {
        setLoading(false, '符合條件的區段為 0 個。');
        addToast('info', '找不到符合條件的區段，建議調整閾值或最短長度後再試。');
      }
    } catch (e) {
      console.error(e);
      const msg = e instanceof Error ? e.message : String(e);
      setLoading(false, '智慧尋找失敗。');
      addToast('error', `智慧尋找失敗：${msg}`);
    } finally {
      setIsSearching(false);
    }
  };

  const jumpToSegment = (index: number) => {
    if (foundSegments.length === 0 || !mainTrack.buffer) return;
    const newIndex = (index + foundSegments.length) % foundSegments.length;
    const target = foundSegments[newIndex];
    const pad = Math.max(0.5, (target.end - target.start) * 0.5);
    setSegmentsState(foundSegments, newIndex);
    updateMainTrack({
      selectionStart: target.start,
      selectionEnd: target.end,
      viewStartTime: Math.max(0, target.start - pad),
      viewEndTime: Math.min(mainTrack.buffer.duration, target.end + pad),
    });
  };

  const renderSearchControls = () => (
    <div className="flex flex-col gap-3 p-3.5 sm:p-4 bg-gray-50 rounded-xl border border-gray-200/80">
      <div className="flex flex-wrap items-center gap-2">
        <Target size={16} className="text-gray-500 hidden sm:block" />
        <select
          className="input !py-1.5 text-xs sm:text-sm"
          value={searchType}
          onChange={(e) => setSearchType(e.target.value as 'volume' | 'frequency')}
          aria-label="搜尋類型"
        >
          <option value="volume">依音量搜尋</option>
          <option value="frequency">依頻率搜尋</option>
        </select>

        {searchType === 'volume' ? (
          <select
            className="input !py-1.5 text-xs sm:text-sm"
            value={volumeMode}
            onChange={(e) => setVolumeMode(e.target.value as 'loud' | 'silent')}
            aria-label="音量模式"
          >
            <option value="silent">靜音段落 (&lt; 閾值)</option>
            <option value="loud">高音量段落 (&gt; 閾值)</option>
          </select>
        ) : (
          <select
            className="input !py-1.5 text-xs sm:text-sm"
            value={freqBand}
            onChange={(e) => setFreqBand(e.target.value as 'low' | 'mid' | 'high' | 'custom')}
            aria-label="目標頻段"
          >
            <option value="low">低頻 (&lt; 300Hz)</option>
            <option value="mid">中頻 (300–3000Hz)</option>
            <option value="high">高頻 (&gt; 3000Hz)</option>
            <option value="custom">自訂頻段 (Min–Max Hz)</option>
          </select>
        )}
      </div>

      {searchType === 'frequency' && freqBand === 'custom' && (
        <div className="flex flex-wrap items-center gap-2 text-xs text-gray-600 bg-white p-2 rounded-lg border border-gray-200">
          <label className="flex items-center gap-1.5">
            <span>下限 (Hz):</span>
            <input
              type="number"
              min={20}
              max={19000}
              step={10}
              value={customMinHz}
              onChange={(e) => setCustomMinHz(parseFloat(e.target.value) || 20)}
              className="input !py-1 w-20 font-mono text-xs"
            />
          </label>
          <span className="text-gray-400">–</span>
          <label className="flex items-center gap-1.5">
            <span>上限 (Hz):</span>
            <input
              type="number"
              min={30}
              max={20000}
              step={10}
              value={customMaxHz}
              onChange={(e) => setCustomMaxHz(parseFloat(e.target.value) || 2000)}
              className="input !py-1 w-20 font-mono text-xs"
            />
          </label>
        </div>
      )}

      <div className="flex flex-wrap gap-3 items-center">
        <label className="flex items-center gap-1.5 text-xs sm:text-sm text-gray-600">
          <span className="whitespace-nowrap">閾值:</span>
          <input
            type="number"
            step="0.01"
            min="0.001"
            max="1"
            value={threshold}
            onChange={(e) => setThreshold(parseFloat(e.target.value) || 0.01)}
            className="input !py-1.5 w-20 font-mono text-xs"
          />
        </label>
        <label className="flex items-center gap-1.5 text-xs sm:text-sm text-gray-600">
          <span className="whitespace-nowrap">最短(秒):</span>
          <input
            type="number"
            step="0.1"
            min="0.05"
            value={minDur}
            onChange={(e) => setMinDur(parseFloat(e.target.value) || 0.1)}
            className="input !py-1.5 w-20 font-mono text-xs"
          />
        </label>
        <button
          type="button"
          className="btn btn-primary sm:ml-auto w-full sm:w-auto !py-1.5 text-xs sm:text-sm"
          onClick={performSearch}
          disabled={isSearching || !mainTrack.buffer}
        >
          <Search size={15} /> {isSearching ? '搜尋中...' : '執行尋找'}
        </button>
      </div>

      {foundSegments.length > 0 && typeof currentSegmentIndex === 'number' && (
        <div className="flex flex-wrap items-center justify-between pt-2.5 border-t border-gray-200 gap-2">
          <div className="text-xs sm:text-sm font-medium text-gray-700">
            結果：第 {currentSegmentIndex + 1} / {foundSegments.length} 段
          </div>
          <div className="flex flex-wrap gap-1.5">
            <button
              type="button"
              className="btn btn-default !py-1 !px-2.5 text-xs"
              onClick={() => setShowAllSearchTargets(!showAllSearchTargets)}
            >
              {showAllSearchTargets ? '隱藏標記' : '顯示全部標記'}
            </button>
            <button
              type="button"
              className="btn btn-default !py-1 !px-2.5 text-xs"
              onClick={() => jumpToSegment(currentSegmentIndex - 1)}
            >
              <ChevronLeft size={14} /> 上一段
            </button>
            <button
              type="button"
              className="btn btn-default !py-1 !px-2.5 text-xs"
              onClick={() => jumpToSegment(currentSegmentIndex + 1)}
            >
              下一段 <ChevronRight size={14} />
            </button>
          </div>
        </div>
      )}
    </div>
  );

  const renderOperationsControls = () => (
    <div className="space-y-2.5">
      {/* Primary Edit Actions */}
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          className="btn btn-default !py-1.5 !px-3 text-xs sm:text-sm"
          onClick={selectAll}
          title="全選整個音軌"
          disabled={!mainTrack.buffer}
        >
          <AlignLeft size={15} /> 全選
        </button>
        <button
          type="button"
          className="btn btn-primary !py-1.5 !px-3.5 text-xs sm:text-sm"
          onClick={playSelection}
          title="播放 / 暫停 (空白鍵)"
          disabled={!mainTrack.buffer}
        >
          {mainTrack.sourceNode ? <Pause size={16} /> : <Play size={16} />}
          {mainTrack.sourceNode ? '暫停' : '播放'}
        </button>
        <button
          type="button"
          className="btn btn-default !py-1.5 !px-3 text-xs sm:text-sm"
          onClick={() => handleAction('extract')}
          disabled={!isSelectionActive}
          title="提取選區至片段列表"
        >
          <Scissors size={15} className="text-primary" /> 提取
        </button>
        <button
          type="button"
          className="btn btn-default !py-1.5 !px-3 text-xs sm:text-sm"
          onClick={() => handleAction('amplify')}
          disabled={!isSelectionActive}
          title="增強或減弱選區音量"
        >
          <Volume2 size={15} className="text-primary" /> 增強
        </button>
        <button
          type="button"
          className="btn btn-danger !py-1.5 !px-3 text-xs sm:text-sm"
          onClick={() => handleAction('cutout')}
          disabled={!isSelectionActive}
        >
          剪除
        </button>
        <button
          type="button"
          className="btn btn-warning !py-1.5 !px-3 text-xs sm:text-sm"
          onClick={() => handleAction('keep')}
          disabled={!isSelectionActive}
        >
          保留
        </button>
        <button
          type="button"
          className="btn btn-default !py-1.5 !px-3 text-xs sm:text-sm"
          onClick={handleOpenExport}
          disabled={!mainTrack.buffer}
          title="開啟匯出設定視窗"
        >
          <Download size={15} className="text-primary" /> {isSelectionActive ? '匯出選區' : '匯出'}
        </button>
        {onOpenRepair && (
          <button
            type="button"
            className="btn btn-default !py-1.5 !px-3 text-xs sm:text-sm"
            onClick={onOpenRepair}
            disabled={!mainTrack.buffer}
            title="音訊健康度檢查與修復"
          >
            <Wrench size={15} className="text-emerald-600" /> 診斷修復
          </button>
        )}
      </div>

      {/* Extended DSP Region Actions */}
      <div className="flex flex-wrap gap-1.5 pt-2 border-t border-gray-100">
        <button
          type="button"
          className="btn btn-default !py-1 !px-2.5 text-xs"
          onClick={() => handleAction('fadeIn')}
          disabled={!isSelectionActive}
          title="對選區套用等功率淡入"
        >
          <TrendingUp size={14} className="text-sky-600" /> 淡入
        </button>
        <button
          type="button"
          className="btn btn-default !py-1 !px-2.5 text-xs"
          onClick={() => handleAction('fadeOut')}
          disabled={!isSelectionActive}
          title="對選區套用等功率淡出"
        >
          <TrendingDown size={14} className="text-indigo-600" /> 淡出
        </button>
        <button
          type="button"
          className="btn btn-default !py-1 !px-2.5 text-xs"
          onClick={() => handleAction('silence')}
          disabled={!isSelectionActive}
          title="將選區設為靜音"
        >
          <VolumeX size={14} className="text-gray-600" /> 靜音
        </button>
        <button
          type="button"
          className="btn btn-default !py-1 !px-2.5 text-xs"
          onClick={() => handleAction('reverse')}
          disabled={!isSelectionActive}
          title="反轉選區波形"
        >
          <FlipHorizontal size={14} className="text-purple-600" /> 反轉
        </button>
        <button
          type="button"
          className="btn btn-default !py-1 !px-2.5 text-xs"
          onClick={() => handleAction('normalize')}
          disabled={!isSelectionActive}
          title="將選區音量正規化至 95% 峰值"
        >
          <Sparkles size={14} className="text-amber-600" /> 正規化
        </button>
      </div>
    </div>
  );

  // Compute handle positions safely
  const startHandleVisible =
    viewDuration > 0 &&
    mainTrack.selectionStart >= mainTrack.viewStartTime &&
    mainTrack.selectionStart <= mainTrack.viewEndTime;
  const endHandleVisible =
    isSelectionActive &&
    viewDuration > 0 &&
    mainTrack.selectionEnd >= mainTrack.viewStartTime &&
    mainTrack.selectionEnd <= mainTrack.viewEndTime;
  const startHandlePct = startHandleVisible
    ? ((mainTrack.selectionStart - mainTrack.viewStartTime) / viewDuration) * 100
    : 0;
  const endHandlePct = endHandleVisible
    ? ((mainTrack.selectionEnd - mainTrack.viewStartTime) / viewDuration) * 100
    : 0;

  return (
    <div className="flex flex-col gap-5">
      {/* Main Waveform Card */}
      <div className="border border-gray-200 rounded-xl overflow-hidden bg-white shadow-sm flex-shrink-0 flex flex-col">
        {/* Main Track Header & Playback Bar */}
        <div className="flex flex-wrap justify-between items-center gap-2 px-3 sm:px-4 py-2 bg-white border-b relative z-10">
          <div className="flex items-center gap-2.5">
            <span className="font-bold text-sm text-gray-800">主音軌</span>
            <span className="text-[11px] text-gray-500 font-mono hidden sm:inline">
              視圖 [{formatRulerTime(mainTrack.viewStartTime)} - {formatRulerTime(mainTrack.viewEndTime)}]
            </span>
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            {/* Speed Selector */}
            <div className="flex items-center gap-1 bg-gray-100 rounded-lg p-0.5 border border-gray-200">
              <span className="text-[10px] text-gray-500 pl-1.5 pr-0.5 hidden sm:inline">倍速</span>
              <select
                className="bg-white text-xs font-mono font-semibold text-gray-700 rounded-md px-1.5 py-1 border border-gray-200 focus:outline-none focus:ring-2 focus:ring-primary/30 cursor-pointer"
                value={currentPlaybackSpeed}
                onChange={(e) => setPlaybackSpeed(parseFloat(e.target.value))}
                aria-label="播放倍速"
              >
                {SPEED_OPTIONS.map((spd) => (
                  <option key={spd} value={spd}>
                    {spd}x
                  </option>
                ))}
              </select>
            </div>

            {/* Loop Playback Toggle */}
            <button
              type="button"
              onClick={() => setLoopPlayback(!loopPlayback)}
              className={`btn !py-1 !px-2.5 text-xs ${
                loopPlayback
                  ? 'bg-primary text-white border-primary'
                  : 'btn-default'
              }`}
              aria-pressed={loopPlayback}
              title="切換循環播放"
            >
              <Repeat size={13} />
              <span className="hidden sm:inline">循環</span>
            </button>
          </div>
        </div>

        {/* Full-Track Overview Minimap */}
        {mainTrack.buffer && (
          <WaveformMinimap
            buffer={mainTrack.buffer}
            viewStartTime={mainTrack.viewStartTime}
            viewEndTime={mainTrack.viewEndTime}
            selectionStart={mainTrack.selectionStart}
            selectionEnd={mainTrack.selectionEnd}
            onUpdateView={handleUpdateView}
          />
        )}

        {/* Main Interactive Waveform Area */}
        <div
          className={`waveform-container relative w-full ${heightClass} bg-gray-50 !rounded-none !border-x-0 !border-t-0 border-b border-gray-200 flex-shrink-0 ${
            isDragging ? 'cursor-grabbing' : 'cursor-crosshair'
          }`}
          ref={containerRef}
          {...containerProps}
        >
          {/* Base Waveform Canvas */}
          <canvas ref={canvasRef} className="block w-full h-full relative z-0 pointer-events-none" />

          {/* Secondary Mixer Overlay Canvas */}
          <canvas
            ref={mixerCanvasRef}
            className={`absolute top-0 left-0 w-full h-full pointer-events-none z-0 mix-blend-multiply opacity-80 ${
              showMixerOnMain ? 'block' : 'hidden'
            }`}
          />

          {/* Overlays */}
          <div className="absolute inset-0 pointer-events-none z-10">
            {/* Playhead (Red) */}
            <div
              ref={playheadRef}
              className="absolute w-[2px] h-full bg-danger top-0 left-0 hidden shadow-[0_0_4px_rgba(239,68,68,0.8)] z-40"
            />

            {/* Search Targets Green Overlay */}
            {showAllSearchTargets &&
              viewDuration > 0 &&
              foundSegments.map((seg, idx) => {
                if (seg.end < mainTrack.viewStartTime || seg.start > mainTrack.viewEndTime) {
                  return null;
                }
                const left = Math.max(0, ((seg.start - mainTrack.viewStartTime) / viewDuration) * 100);
                const right = Math.min(100, ((seg.end - mainTrack.viewStartTime) / viewDuration) * 100);
                const width = right - left;
                return (
                  <div
                    key={`search-${idx}`}
                    className={`absolute top-5 h-[calc(100%-20px)] box-border shadow-sm z-10 ${
                      idx === currentSegmentIndex
                        ? 'bg-green-400/55 border-x-2 border-green-600'
                        : 'bg-green-300/35 border-r border-green-500/50'
                    }`}
                    style={{ left: `${left}%`, width: `${width}%` }}
                  />
                );
              })}

            {/* Selection Highlight Region */}
            <div
              ref={overlayRef}
              className="absolute top-5 h-[calc(100%-20px)] bg-yellow-300/30 border-x-2 border-yellow-500 box-border hidden z-20 pointer-events-none shadow-[inset_0_0_10px_rgba(234,179,8,0.2)]"
            />

            {/* Hover Indicator */}
            {globalHoverTime !== null &&
              viewDuration > 0 &&
              globalHoverTime >= mainTrack.viewStartTime &&
              globalHoverTime <= mainTrack.viewEndTime && (
                <div
                  className="absolute w-[1.5px] h-full bg-secondary/90 top-0 z-20"
                  style={{
                    left: `${((globalHoverTime - mainTrack.viewStartTime) / viewDuration) * 100}%`,
                  }}
                >
                  <div className="absolute top-1 left-0 transform -translate-x-1/2 bg-black/80 text-white px-1.5 py-0.5 rounded text-[10px] whitespace-nowrap min-w-max flex flex-col items-center">
                    <span>{formatRulerTime(globalHoverTime)}</span>
                    {settings.showHoverHz && globalHoverHz !== null && (
                      <span className="text-secondary-light font-mono opacity-90">{globalHoverHz} Hz</span>
                    )}
                  </div>
                </div>
              )}

            {/* Draggable Selection Start Handle (also acts as cursor when collapsed) */}
            {!mainTrack.sourceNode && startHandleVisible && (
              <div
                className="absolute top-0 bottom-0 z-30 pointer-events-none"
                style={{ left: `${startHandlePct}%` }}
              >
                <div className="absolute top-0 bottom-0 w-[2px] -ml-[1px] bg-orange-500 shadow-[0_0_4px_rgba(249,115,22,0.75)]" />
                <div
                  className={`absolute top-5 bg-orange-500 text-white px-1.5 py-0.5 rounded text-[10px] font-mono whitespace-nowrap shadow-sm ${
                    startHandlePct < 10
                      ? 'left-0.5'
                      : startHandlePct > 90
                        ? 'right-0.5'
                        : 'left-0 -translate-x-1/2'
                  }`}
                >
                  {formatRulerTime(mainTrack.selectionStart)}
                </div>
                {isSelectionActive && (
                  <button
                    type="button"
                    {...startHandleProps}
                    className="pointer-events-auto absolute top-5 bottom-0 -left-5 w-10 min-w-[44px] flex items-center justify-center cursor-ew-resize bg-transparent border-0 p-0 focus:outline-none group"
                    style={{ touchAction: 'none' }}
                    aria-label="調整選取起點"
                  >
                    <span className="w-3 h-10 rounded-full bg-orange-500 border-2 border-white shadow-md group-hover:scale-110 group-active:scale-110 transition-transform flex items-center justify-center">
                      <span className="w-0.5 h-4 bg-white/90 rounded-full" />
                    </span>
                  </button>
                )}
              </div>
            )}

            {/* Draggable Selection End Handle */}
            {!mainTrack.sourceNode && endHandleVisible && (
              <div
                className="absolute top-0 bottom-0 z-30 pointer-events-none"
                style={{ left: `${endHandlePct}%` }}
              >
                <div className="absolute top-0 bottom-0 w-[2px] -ml-[1px] bg-amber-600 shadow-[0_0_4px_rgba(217,119,6,0.75)]" />
                <div
                  className={`absolute top-5 bg-amber-600 text-white px-1.5 py-0.5 rounded text-[10px] font-mono whitespace-nowrap shadow-sm ${
                    endHandlePct < 10
                      ? 'left-0.5'
                      : endHandlePct > 90
                        ? 'right-0.5'
                        : 'left-0 -translate-x-1/2'
                  }`}
                >
                  {formatRulerTime(mainTrack.selectionEnd)}
                </div>
                <button
                  type="button"
                  {...endHandleProps}
                  className="pointer-events-auto absolute top-5 bottom-0 -left-5 w-10 min-w-[44px] flex items-center justify-center cursor-ew-resize bg-transparent border-0 p-0 focus:outline-none group"
                  style={{ touchAction: 'none' }}
                  aria-label="調整選取終點"
                >
                  <span className="w-3 h-10 rounded-full bg-amber-600 border-2 border-white shadow-md group-hover:scale-110 group-active:scale-110 transition-transform flex items-center justify-center">
                    <span className="w-0.5 h-4 bg-white/90 rounded-full" />
                  </span>
                </button>
              </div>
            )}
          </div>
        </div>

        {/* Integrated MixerTrack */}
        <div className="flex-shrink-0">{mainTrack.buffer && <MixerTrack />}</div>

        {/* Enhanced Toolbar: History, Mixer Overlay, EQ Toggle, Search (Mobile), Display Controls */}
        <div className="bg-white border-t border-gray-200 px-3 sm:px-4 py-2.5 space-y-2.5">
          {/* Row 1: History, Mixer Overlay, EQ Panel Toggle, Mobile Search */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
              <button
                type="button"
                className="btn btn-default !px-2.5 sm:!px-3 !py-1 text-xs sm:text-sm flex-shrink-0"
                disabled={mainTrackHistory.length === 0}
                onClick={undo}
                title="復原 (Ctrl+Z)"
              >
                ↶ 復原
              </button>
              <button
                type="button"
                className="btn btn-default !px-2.5 sm:!px-3 !py-1 text-xs sm:text-sm flex-shrink-0"
                disabled={mainTrackRedoHistory.length === 0}
                onClick={redo}
                title="重做 (Ctrl+Y)"
              >
                ↷ 重做
              </button>
              <div className="hidden sm:block w-px h-5 bg-gray-200 mx-0.5 flex-shrink-0" />
              <button
                type="button"
                className={`btn !px-2.5 sm:!px-3 !py-1 text-xs sm:text-sm flex-shrink-0 font-medium ${
                  showMixerOnMain ? 'bg-primary text-white border-primary' : 'btn-default'
                }`}
                onClick={() => setShowMixerOnMain(!showMixerOnMain)}
                title="在主音軌疊加顯示混音軌道以便對齊"
              >
                <Layers size={14} /> 顯示混音
              </button>
              <button
                type="button"
                className={`btn !px-2.5 sm:!px-3 !py-1 text-xs sm:text-sm flex-shrink-0 font-medium ${
                  showEqPanel
                    ? 'bg-primary-light text-primary-dark border-primary/40'
                    : 'btn-default'
                }`}
                onClick={() => setShowEqPanel(!showEqPanel)}
                aria-expanded={showEqPanel}
                title="展開或收合 5 段等化器與濾波器"
              >
                <Sliders size={14} />
                音頻段調整 (EQ)
                {eqSettings.enabled && (
                  <span
                    className="w-2 h-2 rounded-full bg-secondary inline-block"
                    title="EQ 即時試聽啟用中"
                  />
                )}
              </button>
              {settings.mobileModalMode && (
                <button
                  type="button"
                  className="btn btn-default !px-2.5 !py-1 text-xs sm:text-sm flex-shrink-0 text-secondary border-secondary/50"
                  onClick={() => setShowSearchModal(true)}
                >
                  <Search size={14} /> 尋找 ({foundSegments.length})
                </button>
              )}
            </div>

            {/* Track Height Mode Switcher */}
            <div className="flex items-center gap-1 bg-gray-100 rounded-lg p-0.5 border border-gray-200 text-[11px]">
              <span className="text-gray-500 pl-1.5 pr-1 hidden md:inline">高度</span>
              {HEIGHT_OPTIONS.map((opt) => (
                <button
                  key={opt.mode}
                  type="button"
                  onClick={() => setTrackHeight(opt.mode)}
                  className={`px-2 py-1 rounded-md font-medium transition-colors ${
                    trackHeight === opt.mode
                      ? 'bg-white text-primary shadow-sm'
                      : 'text-gray-600 hover:text-gray-900'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          {/* Row 2: Horizontal Zoom + Pan + Vertical Amplitude Zoom (Always visible on mobile!) */}
          <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-gray-100">
            {/* Horizontal Pan & Zoom */}
            <div className="flex flex-wrap items-center gap-1 sm:gap-1.5 flex-1 min-w-0">
              <button
                type="button"
                className="btn btn-default !py-1 !px-1.5 sm:!px-2 text-xs flex-shrink-0"
                onClick={() => pan(-1)}
                title="視圖左移"
                aria-label="視圖左移"
              >
                <ChevronLeft size={15} />
                <span className="hidden sm:inline">左移</span>
              </button>
              <button
                type="button"
                className="btn btn-default !py-1 !px-1.5 sm:!px-2 text-xs flex-shrink-0"
                onClick={() => zoom(2.0)}
                title="水平縮小"
                aria-label="水平縮小"
              >
                <ZoomOut size={15} />
              </button>

              <div className="flex items-center gap-1 sm:gap-1.5 flex-1 min-w-[72px] max-w-[180px] px-0.5">
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.01}
                  value={zoomRatioToSlider(currentZoomRatio)}
                  onChange={(e) => {
                    const ratio = sliderToZoomRatio(parseFloat(e.target.value));
                    if (totalDuration > 0) applyZoomDuration(totalDuration / ratio);
                  }}
                  aria-label="水平縮放倍率"
                />
                <span className="text-[10px] sm:text-[11px] font-mono text-gray-600 w-9 sm:w-11 text-right flex-shrink-0 tabular-nums">
                  {currentZoomRatio >= 10
                    ? `${Math.round(currentZoomRatio)}x`
                    : `${currentZoomRatio.toFixed(1)}x`}
                </span>
              </div>

              <button
                type="button"
                className="btn btn-default !py-1 !px-1.5 sm:!px-2 text-xs flex-shrink-0"
                onClick={() => zoom(0.5)}
                title="水平放大"
                aria-label="水平放大"
              >
                <ZoomIn size={15} />
              </button>
              <button
                type="button"
                className="btn btn-default !py-1 !px-1.5 sm:!px-2 text-xs flex-shrink-0"
                onClick={zoomToSelection}
                disabled={!isSelectionActive}
                title="縮放至目前選區"
              >
                <Maximize2 size={13} />
                <span className="hidden sm:inline">選區縮放</span>
              </button>
              <button
                type="button"
                className="btn btn-default !py-1 !px-1.5 sm:!px-2 text-xs flex-shrink-0"
                onClick={resetZoom}
                disabled={!mainTrack.buffer}
                title="重設縮放至全軌 (100%)"
              >
                <RotateCcw size={13} />
                <span className="hidden sm:inline">重設</span>
              </button>
              <button
                type="button"
                className="btn btn-default !py-1 !px-1.5 sm:!px-2 text-xs flex-shrink-0"
                onClick={() => pan(1)}
                title="視圖右移"
                aria-label="視圖右移"
              >
                <span className="hidden sm:inline">右移</span>
                <ChevronRight size={15} />
              </button>
            </div>

            {/* Vertical Amplitude Zoom */}
            <div className="flex items-center gap-1.5 bg-gray-50 px-2 py-1 rounded-lg border border-gray-200 flex-shrink-0">
              <span className="text-[11px] text-gray-500">振幅</span>
              <button
                type="button"
                className="px-1.5 py-0.5 rounded bg-white border border-gray-200 hover:bg-gray-100 text-xs font-bold text-gray-700"
                onClick={() => setVerticalZoom(verticalZoom - 0.5)}
                disabled={verticalZoom <= 0.5}
                aria-label="縮小振幅"
              >
                −
              </button>
              <button
                type="button"
                className="text-[11px] font-mono font-semibold text-gray-700 w-10 text-center hover:text-primary"
                onClick={() => setVerticalZoom(1.0)}
                title="點擊重設振幅至 1.0x"
              >
                {verticalZoom.toFixed(1)}x
              </button>
              <button
                type="button"
                className="px-1.5 py-0.5 rounded bg-white border border-gray-200 hover:bg-gray-100 text-xs font-bold text-gray-700"
                onClick={() => setVerticalZoom(verticalZoom + 0.5)}
                disabled={verticalZoom >= 8.0}
                aria-label="放大振幅"
              >
                ＋
              </button>
            </div>
          </div>
        </div>

        {/* Manual Time Inputs with Draft State + Selection Length */}
        <div className="bg-gray-50 border-t border-gray-200 p-2.5 px-3 sm:px-4 flex flex-wrap items-center justify-between gap-3 text-xs sm:text-sm text-gray-600">
          <div className="flex flex-wrap items-center gap-3">
            <label className="flex items-center gap-1.5 font-medium text-gray-700">
              <span>起點:</span>
              <input
                type={useMinSec ? 'text' : 'number'}
                step={useMinSec ? undefined : '0.01'}
                min={useMinSec ? undefined : 0}
                className="input !py-1 w-24 font-mono text-right bg-white text-xs sm:text-sm"
                value={displayedStart}
                onFocus={() => handleTimeFocus('start')}
                onChange={(e) => setDraftStart(e.target.value)}
                onBlur={() => commitTimeEdit('start')}
                onKeyDown={(e) => handleTimeKeyDown('start', e)}
                placeholder={useMinSec ? 'm:ss.xx' : '0.00'}
              />
            </label>
            <label className="flex items-center gap-1.5 font-medium text-gray-700">
              <span>終點:</span>
              <input
                type={useMinSec ? 'text' : 'number'}
                step={useMinSec ? undefined : '0.01'}
                min={useMinSec ? undefined : 0}
                className="input !py-1 w-24 font-mono text-right bg-white text-xs sm:text-sm"
                value={displayedEnd}
                onFocus={() => handleTimeFocus('end')}
                onChange={(e) => setDraftEnd(e.target.value)}
                onBlur={() => commitTimeEdit('end')}
                onKeyDown={(e) => handleTimeKeyDown('end', e)}
                placeholder={useMinSec ? 'm:ss.xx' : '0.00'}
              />
            </label>
            <label className="flex items-center gap-1.5 text-xs text-gray-500 cursor-pointer select-none">
              <input
                type="checkbox"
                className="w-3.5 h-3.5 text-primary rounded cursor-pointer"
                checked={useMinSec}
                onChange={(e) => {
                  setEditingTimeField(null);
                  setUseMinSec(e.target.checked);
                }}
              />
              分:秒格式
            </label>
          </div>

          <div className="flex flex-wrap items-center gap-2 font-mono text-xs">
            <span className="bg-amber-50 border border-amber-200 text-amber-800 px-2.5 py-1 rounded-full whitespace-nowrap">
              選取長度：{useMinSec ? secondsToMinSec(selectionDuration) : `${selectionDuration.toFixed(2)}s`}
            </span>
            {mainTrack.buffer && (
              <span className="bg-white border border-gray-200 text-gray-700 px-2.5 py-1 rounded-full whitespace-nowrap shadow-sm">
                總時長：{secondsToMinSec(mainTrack.buffer.duration)}
              </span>
            )}
          </div>
        </div>
      </div>

      {/* Collapsible Equalizer Panel */}
      {showEqPanel && <EqualizerPanel />}

      {/* Operation Actions & Smart Search Panel (Desktop / Non-modal mode) */}
      {!settings.mobileModalMode && (
        <div className="bg-white p-4 sm:p-5 rounded-xl shadow-sm border border-gray-200 space-y-4">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
            <div className="lg:col-span-6">
              <h3 className="font-semibold text-gray-700 mb-3 text-sm">操作選區 / 播放</h3>
              {renderOperationsControls()}
            </div>

            <div className="lg:col-span-6">
              <h3 className="font-semibold text-gray-700 mb-3 text-sm flex items-center gap-2">
                智慧尋找
                {foundSegments.length > 0 && (
                  <span className="text-xs bg-secondary-light text-secondary-dark px-2 py-0.5 rounded-full">
                    {foundSegments.length} 處符合
                  </span>
                )}
              </h3>
              {renderSearchControls()}
            </div>
          </div>
        </div>
      )}

      {/* Amplify Volume Control Modal (Replaces prompt()) */}
      {showAmplifyModal && (
        <div
          className="fixed inset-0 z-[1000] bg-black/45 backdrop-blur-sm flex items-center justify-center p-4"
          onClick={() => setShowAmplifyModal(false)}
          role="dialog"
          aria-modal="true"
          aria-labelledby="amplify-modal-title"
        >
          <div
            className="bg-white rounded-2xl shadow-2xl w-full max-w-sm p-5 space-y-4 animate-scale-in"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <h3 id="amplify-modal-title" className="font-bold text-base text-gray-800 flex items-center gap-2">
                <Volume2 size={18} className="text-primary" />
                增強 / 調整選區音量
              </h3>
              <button
                type="button"
                className="p-1.5 rounded-lg text-gray-400 hover:text-gray-700 hover:bg-gray-100"
                onClick={() => setShowAmplifyModal(false)}
                aria-label="關閉音量調整視窗"
              >
                <X size={18} />
              </button>
            </div>

            <div className="space-y-3">
              <div>
                <div className="flex justify-between text-xs text-gray-600 mb-1">
                  <span>增益倍率 (0.1x – 5.0x)</span>
                  <span className="font-mono font-semibold text-primary">
                    {amplifyGain.toFixed(2)}x ({gainToDb(amplifyGain) >= 0 ? '+' : ''}
                    {gainToDb(amplifyGain).toFixed(1)} dB)
                  </span>
                </div>
                <input
                  type="range"
                  min={0.1}
                  max={5.0}
                  step={0.05}
                  value={amplifyGain}
                  onChange={(e) => setAmplifyGain(clamp(parseFloat(e.target.value), 0.1, 5.0))}
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <label className="text-xs text-gray-600 space-y-1">
                  <span className="block font-medium">倍率 (x)</span>
                  <input
                    type="number"
                    min={0.1}
                    max={5.0}
                    step={0.1}
                    value={Number(amplifyGain.toFixed(2))}
                    onChange={(e) => {
                      const v = parseFloat(e.target.value);
                      if (Number.isFinite(v)) setAmplifyGain(clamp(v, 0.1, 5.0));
                    }}
                    className="input w-full !py-1.5 font-mono text-right"
                  />
                </label>
                <label className="text-xs text-gray-600 space-y-1">
                  <span className="block font-medium">分貝 (dB)</span>
                  <input
                    type="number"
                    min={-20}
                    max={14}
                    step={0.5}
                    value={Number(gainToDb(amplifyGain).toFixed(1))}
                    onChange={(e) => {
                      const db = parseFloat(e.target.value);
                      if (Number.isFinite(db)) {
                        setAmplifyGain(clamp(dbToGain(clamp(db, -20, 14)), 0.1, 5.0));
                      }
                    }}
                    className="input w-full !py-1.5 font-mono text-right"
                  />
                </label>
              </div>

              <div className="flex flex-wrap gap-1.5">
                {[0.5, 1.2, 1.5, 2.0, 3.0].map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => setAmplifyGain(preset)}
                    className={`px-2.5 py-1 rounded-md text-xs font-mono border transition-colors ${
                      Math.abs(amplifyGain - preset) < 0.01
                        ? 'bg-primary text-white border-primary'
                        : 'bg-gray-50 text-gray-700 border-gray-200 hover:bg-gray-100'
                    }`}
                  >
                    {preset}x
                  </button>
                ))}
              </div>

              <label className="flex items-center gap-2 text-xs text-gray-700 bg-emerald-50 border border-emerald-200 rounded-lg p-2.5 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={amplifySoftLimit}
                  onChange={(e) => setAmplifySoftLimit(e.target.checked)}
                  className="w-4 h-4 rounded text-emerald-600 cursor-pointer"
                />
                <span>
                  <span className="font-semibold">軟限幅防爆音 (Soft Limit)</span>
                  <span className="block text-[11px] text-emerald-700/80">
                    使用 tanh 平滑壓縮超過 0 dB 的峰值，避免破音削波
                  </span>
                </span>
              </label>
            </div>

            <div className="flex justify-end gap-2 pt-2 border-t border-gray-100">
              <button
                type="button"
                className="btn btn-default text-sm"
                onClick={() => setShowAmplifyModal(false)}
              >
                取消
              </button>
              <button
                type="button"
                className="btn btn-primary text-sm"
                onClick={handleConfirmAmplify}
              >
                套用調整
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Mobile Mode Modals */}
      {settings.mobileModalMode && showMobileOps && isSelectionActive && (
        <div
          className="fixed inset-0 z-[100] flex items-center justify-center pointer-events-auto p-4 bg-black/30 backdrop-blur-sm"
          onClick={() => setShowMobileOps(false)}
          role="dialog"
          aria-modal="true"
        >
          <div
            className="bg-white rounded-xl shadow-2xl p-5 relative w-full max-w-sm animate-scale-in"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 className="font-bold text-lg mb-3 text-center">選區操作</h3>
            <div className="flex flex-col gap-3">
              {renderOperationsControls()}
              <button
                type="button"
                className="btn btn-default mt-2 border-gray-200"
                onClick={() => setShowMobileOps(false)}
              >
                關閉
              </button>
            </div>
          </div>
        </div>
      )}

      {settings.mobileModalMode && showSearchModal && (
        <div
          className="fixed inset-0 z-[100] flex items-center justify-center pointer-events-auto p-4 bg-black/30 backdrop-blur-sm"
          onClick={() => setShowSearchModal(false)}
          role="dialog"
          aria-modal="true"
        >
          <div
            className="bg-white rounded-xl shadow-2xl p-5 relative w-full max-w-md animate-scale-in"
            onClick={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              className="absolute top-4 right-4 text-gray-400 hover:text-gray-800"
              onClick={() => setShowSearchModal(false)}
              aria-label="關閉搜尋視窗"
            >
              <X size={20} />
            </button>
            <h3 className="font-bold text-lg mb-4">目標尋找器</h3>
            {renderSearchControls()}
          </div>
        </div>
      )}
    </div>
  );
}
