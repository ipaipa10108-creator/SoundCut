import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useAudioStore } from '../store/useAudioStore';
import { drawSecondaryWaveform, formatRulerTime } from '../utils/waveformDraw';
import { estimateFrequencyAtTime } from '../utils/audioOperations';
import { createEqFilterChain } from '../utils/audioEqualizer';
import {
  Play,
  Pause,
  Download,
  Volume2,
  VolumeX,
  Trash2,
  X,
  Repeat,
  ChevronLeft,
  ChevronRight,
} from 'lucide-react';

const DRAG_THRESHOLD_PX = 3;

interface DragClipState {
  pointerId: number;
  clipId: number;
  initialClientX: number;
  initialStartTime: number;
  moved: boolean;
}

function safeDisconnectNodes(nodes: AudioNode[]): void {
  nodes.forEach((node) => {
    try {
      node.disconnect();
    } catch {
      // Ignore already disconnected nodes
    }
  });
}

function safeSetPointerCapture(el: HTMLElement | null, pointerId: number): void {
  if (!el || typeof el.setPointerCapture !== 'function') return;
  try {
    el.setPointerCapture(pointerId);
  } catch {
    // Ignore errors from synthetic events or detached elements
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
    // Ignore errors if capture was already released
  }
}

export default function MixerTrack() {
  const {
    mainTrack,
    placedClips,
    setPlacedClips,
    activeInsertClipId,
    clips,
    audioContext,
    setActivePlaybackNodes,
    setSpeedTracking,
    setIsPlayingMixed,
    isPlayingMixed,
    updateMainTrack,
    globalHoverTime,
    setGlobalHoverTime,
    globalHoverHz,
    setGlobalHoverHz,
    settings,
    verticalZoom,
    loopPlayback,
    mixerVolume,
    setMixerVolume,
    mixerMuted,
    setMixerMuted,
    addToast,
    openExportModal,
  } = useAudioStore();

  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const mixerGainNodeRef = useRef<GainNode | null>(null);
  const eqNodesRef = useRef<AudioNode[]>([]);
  const dragStateRef = useRef<DragClipState | null>(null);
  const isMountedRef = useRef(true);

  const [selectedPlacedClipId, setSelectedPlacedClipId] = useState<number | null>(null);
  const [isDraggingClip, setIsDraggingClip] = useState(false);

  const selectedPlacedClip = useMemo(
    () => placedClips.find((pc) => pc.id === selectedPlacedClipId) ?? null,
    [placedClips, selectedPlacedClipId]
  );
  const effectiveSelectedClipId = selectedPlacedClip?.id ?? null;

  const selectedClipName = useMemo(() => {
    if (!selectedPlacedClip) return '';
    return clips.find((c) => c.id === selectedPlacedClip.sourceClipId)?.name ?? '未命名片段';
  }, [clips, selectedPlacedClip]);

  const selectedClipHue = useMemo(() => {
    if (!selectedPlacedClip) return 210;
    return ((selectedPlacedClip.id % 360) + 360) % 360;
  }, [selectedPlacedClip]);

  // Disconnect mixer/EQ nodes if playback was stopped externally (e.g. Spacebar / resetApp)
  useEffect(() => {
    if (!mainTrack.sourceNode) {
      if (eqNodesRef.current.length > 0) {
        safeDisconnectNodes(eqNodesRef.current);
        eqNodesRef.current = [];
      }
      if (mixerGainNodeRef.current) {
        try {
          mixerGainNodeRef.current.disconnect();
        } catch {
          // Ignore already disconnected gain node
        }
        mixerGainNodeRef.current = null;
      }
    }
  }, [mainTrack.sourceNode]);

  // Sync live mixer gain node when volume or mute changes
  useEffect(() => {
    if (mixerGainNodeRef.current) {
      mixerGainNodeRef.current.gain.value = mixerMuted ? 0 : mixerVolume;
    }
  }, [mixerVolume, mixerMuted]);

  const stopPlayback = useCallback(() => {
    const state = useAudioStore.getState();
    state.activePlaybackNodes.forEach((node) => {
      try {
        node.stop();
      } catch {
        // Ignore nodes that have already stopped or not started
      }
      try {
        node.disconnect();
      } catch {
        // Ignore already disconnected nodes
      }
    });

    if (eqNodesRef.current.length > 0) {
      safeDisconnectNodes(eqNodesRef.current);
      eqNodesRef.current = [];
    }

    if (state.activeEqNodes.length > 0) {
      safeDisconnectNodes(state.activeEqNodes);
    }

    if (mixerGainNodeRef.current) {
      try {
        mixerGainNodeRef.current.disconnect();
      } catch {
        // Ignore already disconnected gain node
      }
      mixerGainNodeRef.current = null;
    }

    state.setActivePlaybackNodes([]);
    state.setIsPlayingMixed(false);
    state.updateMainTrack({ sourceNode: null });
  }, []);

  // Cleanup audio nodes on unmount
  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      if (eqNodesRef.current.length > 0) {
        safeDisconnectNodes(eqNodesRef.current);
        eqNodesRef.current = [];
      }
      if (mixerGainNodeRef.current) {
        try {
          mixerGainNodeRef.current.disconnect();
        } catch {
          // Ignore already disconnected gain node
        }
        mixerGainNodeRef.current = null;
      }
    };
  }, []);

  // Draw helper delegating HiDPI sizing to drawSecondaryWaveform
  const redraw = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas || !mainTrack.buffer) return;
    drawSecondaryWaveform(canvas, placedClips, mainTrack.viewStartTime, mainTrack.viewEndTime, {
      verticalZoom,
      selectedClipId: effectiveSelectedClipId,
    });
  }, [
    mainTrack.buffer,
    mainTrack.viewStartTime,
    mainTrack.viewEndTime,
    placedClips,
    verticalZoom,
    effectiveSelectedClipId,
  ]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container || !mainTrack.buffer) return;

    const resizeObserver = new ResizeObserver(() => {
      redraw();
    });

    resizeObserver.observe(container);
    return () => resizeObserver.disconnect();
  }, [mainTrack.buffer, redraw]);

  useEffect(() => {
    redraw();
  }, [redraw]);

  const clientXToTime = useCallback(
    (clientX: number): number | null => {
      const canvas = canvasRef.current;
      if (!canvas) return null;
      const rect = canvas.getBoundingClientRect();
      if (rect.width <= 0) return null;
      const viewDuration = mainTrack.viewEndTime - mainTrack.viewStartTime;
      return mainTrack.viewStartTime + ((clientX - rect.left) / rect.width) * viewDuration;
    },
    [mainTrack.viewStartTime, mainTrack.viewEndTime]
  );

  const findClipAtTime = useCallback(
    (timeSec: number) => {
      // Iterate backwards so the top-most rendered clip wins when overlapping
      for (let i = placedClips.length - 1; i >= 0; i--) {
        const clip = placedClips[i];
        if (timeSec >= clip.startTime && timeSec <= clip.startTime + clip.buffer.duration) {
          return clip;
        }
      }
      return null;
    },
    [placedClips]
  );

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!mainTrack.buffer || !canvasRef.current || !containerRef.current) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;

    const clickTime = clientXToTime(e.clientX);
    if (clickTime === null) return;

    const hitClip = findClipAtTime(clickTime);
    if (hitClip) {
      setSelectedPlacedClipId(hitClip.id);
      dragStateRef.current = {
        pointerId: e.pointerId,
        clipId: hitClip.id,
        initialClientX: e.clientX,
        initialStartTime: hitClip.startTime,
        moved: false,
      };
      safeSetPointerCapture(containerRef.current, e.pointerId);
      setIsDraggingClip(true);
      return;
    }

    // Clicked empty area
    if (activeInsertClipId) {
      const sourceClip = clips.find((c) => c.id === activeInsertClipId);
      if (!sourceClip) {
        addToast('error', '找不到選取的片段。');
        return;
      }

      const insertTime = Math.max(0, clickTime);
      const newPlacedClip = {
        buffer: sourceClip.buffer,
        startTime: insertTime,
        sourceClipId: sourceClip.id,
        id: Date.now() + Math.floor(Math.random() * 1000),
      };

      setPlacedClips((prev) => {
        const updated = [...prev, newPlacedClip];
        updated.sort((a, b) => a.startTime - b.startTime);
        return updated;
      });
      setSelectedPlacedClipId(newPlacedClip.id);
      addToast('success', `已將「${sourceClip.name}」安插於 ${formatRulerTime(insertTime)}`);
    } else if (selectedPlacedClipId !== null) {
      setSelectedPlacedClipId(null);
    } else {
      addToast('info', '請先從片段列表單選一個要安插的片段！');
    }
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!mainTrack.buffer || !canvasRef.current) return;
    const rect = canvasRef.current.getBoundingClientRect();
    if (rect.width <= 0) return;

    const viewDuration = mainTrack.viewEndTime - mainTrack.viewStartTime;
    const currentSeconds = mainTrack.viewStartTime + ((e.clientX - rect.left) / rect.width) * viewDuration;

    if (currentSeconds >= 0 && currentSeconds <= mainTrack.buffer.duration) {
      setGlobalHoverTime(currentSeconds);
      if (settings.showHoverHz) {
        setGlobalHoverHz(estimateFrequencyAtTime(mainTrack.buffer, currentSeconds));
      } else {
        setGlobalHoverHz(null);
      }
    } else {
      setGlobalHoverTime(null);
      setGlobalHoverHz(null);
    }

    const drag = dragStateRef.current;
    if (drag && e.pointerId === drag.pointerId) {
      const deltaPx = e.clientX - drag.initialClientX;
      if (!drag.moved && Math.abs(deltaPx) >= DRAG_THRESHOLD_PX) {
        drag.moved = true;
      }

      if (drag.moved) {
        const deltaTime = (deltaPx / rect.width) * viewDuration;
        const nextStartTime = Math.max(0, drag.initialStartTime + deltaTime);
        setPlacedClips((prev) =>
          prev.map((pc) => (pc.id === drag.clipId ? { ...pc, startTime: nextStartTime } : pc))
        );
      }
    }
  };

  const finishDrag = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragStateRef.current;
    if (!drag || e.pointerId !== drag.pointerId) return;

    safeReleasePointerCapture(containerRef.current, e.pointerId);
    const didMove = drag.moved;
    dragStateRef.current = null;
    setIsDraggingClip(false);

    if (didMove) {
      setPlacedClips((prev) => [...prev].sort((a, b) => a.startTime - b.startTime));
    }
  };

  const handlePointerLeave = () => {
    if (dragStateRef.current) return;
    setGlobalHoverTime(null);
    setGlobalHoverHz(null);
  };

  const handleContextMenu = (e: React.MouseEvent<HTMLDivElement>) => {
    e.preventDefault();
    if (!mainTrack.buffer || !canvasRef.current) return;

    const clickTime = clientXToTime(e.clientX);
    if (clickTime === null) return;

    const hitClip = findClipAtTime(clickTime);
    if (hitClip) {
      const clipName = clips.find((c) => c.id === hitClip.sourceClipId)?.name ?? '此片段';
      if (confirm(`確定要移除「${clipName}」嗎？`)) {
        setPlacedClips((prev) => prev.filter((pc) => pc.id !== hitClip.id));
        if (selectedPlacedClipId === hitClip.id) {
          setSelectedPlacedClipId(null);
        }
        addToast('info', `已移除混音片段「${clipName}」`);
      }
    }
  };

  const nudgeSelectedClip = (deltaSec: number) => {
    if (!selectedPlacedClip) return;
    const nextStart = Math.max(0, Number((selectedPlacedClip.startTime + deltaSec).toFixed(3)));
    setPlacedClips((prev) => {
      const updated = prev.map((pc) =>
        pc.id === selectedPlacedClip.id ? { ...pc, startTime: nextStart } : pc
      );
      updated.sort((a, b) => a.startTime - b.startTime);
      return updated;
    });
  };

  const deleteSelectedClip = () => {
    if (!selectedPlacedClip) return;
    const name = selectedClipName;
    setPlacedClips((prev) => prev.filter((pc) => pc.id !== selectedPlacedClip.id));
    setSelectedPlacedClipId(null);
    addToast('info', `已移除混音片段「${name}」`);
  };

  const togglePlayAll = useCallback(async () => {
    const state = useAudioStore.getState();
    if (state.activePlaybackNodes.length > 0 || state.mainTrack.sourceNode) {
      stopPlayback();
      return;
    }

    const ctx = state.audioContext;
    const mainBuffer = state.mainTrack.buffer;
    if (!mainBuffer || !ctx) return;

    const start = state.mainTrack.selectionStart;
    const end = state.mainTrack.selectionEnd;
    if (start >= end) {
      addToast('warning', '請先在主音軌上選取一個播放範圍！');
      return;
    }

    if (ctx.state === 'suspended') {
      try {
        await ctx.resume();
      } catch {
        // Ignore resume failure and attempt playback
      }
    }

    if (!isMountedRef.current) return;

    // Re-read fresh state after awaiting resume
    const fresh = useAudioStore.getState();
    if (fresh.activePlaybackNodes.length > 0 || fresh.mainTrack.sourceNode) {
      stopPlayback();
      return;
    }

    const speed = fresh.currentPlaybackSpeed;
    const duration = end - start;
    const scheduleStart = ctx.currentTime;
    const nodesToPlay: AudioBufferSourceNode[] = [];
    const createdEqNodes: AudioNode[] = [];

    // Create dedicated gain node for real-time mixer volume & mute control
    const mixerGainNode = ctx.createGain();
    mixerGainNode.gain.value = fresh.mixerMuted ? 0 : fresh.mixerVolume;
    mixerGainNode.connect(ctx.destination);
    mixerGainNodeRef.current = mixerGainNode;

    try {
      // 1. Main track (routed through EQ chain when enabled)
      const mainSource = ctx.createBufferSource();
      mainSource.buffer = mainBuffer;
      mainSource.playbackRate.value = speed;

      if (fresh.eqSettings.enabled) {
        const eqChain = createEqFilterChain(ctx, fresh.eqSettings);
        mainSource.connect(eqChain.input);
        eqChain.output.connect(ctx.destination);
        const uniqueNodes = Array.from(
          new Set<AudioNode>([eqChain.input, eqChain.output, ...eqChain.filters])
        );
        createdEqNodes.push(...uniqueNodes);
        eqNodesRef.current = createdEqNodes;
      } else {
        mainSource.connect(ctx.destination);
      }

      if (fresh.loopPlayback) {
        mainSource.loop = true;
        mainSource.loopStart = start;
        mainSource.loopEnd = end;
        mainSource.start(scheduleStart, start);
      } else {
        mainSource.start(scheduleStart, start, duration);
      }
      nodesToPlay.push(mainSource);

      // 2. Placed mixer clips (routed through mixerGainNode -> destination)
      fresh.placedClips.forEach((pClip) => {
        if (pClip.startTime < end && pClip.startTime + pClip.buffer.duration > start) {
          const offsetIntoClip = Math.max(0, start - pClip.startTime);
          const startTimeInContext = Math.max(0, pClip.startTime - start);
          const durationToPlay = Math.min(
            pClip.buffer.duration - offsetIntoClip,
            end - (pClip.startTime + offsetIntoClip)
          );

          if (durationToPlay > 0) {
            const clipSource = ctx.createBufferSource();
            clipSource.buffer = pClip.buffer;
            clipSource.connect(mixerGainNode);
            clipSource.playbackRate.value = speed;
            clipSource.start(
              scheduleStart + startTimeInContext / speed,
              offsetIntoClip,
              durationToPlay
            );
            nodesToPlay.push(clipSource);
          }
        }
      });

      // Only stop when the active mainSource itself finishes
      mainSource.onended = () => {
        if (useAudioStore.getState().mainTrack.sourceNode === mainSource) {
          stopPlayback();
        }
      };

      setIsPlayingMixed(true);
      setActivePlaybackNodes(nodesToPlay);
      updateMainTrack({
        playbackStartTime: scheduleStart,
        playbackOffset: start,
        sourceNode: mainSource,
      });
      setSpeedTracking(scheduleStart, 0);
    } catch (error) {
      nodesToPlay.forEach((node) => {
        try {
          node.stop();
        } catch {
          // Ignore unstarted nodes
        }
        try {
          node.disconnect();
        } catch {
          // Ignore disconnected nodes
        }
      });
      safeDisconnectNodes(createdEqNodes);
      eqNodesRef.current = [];
      try {
        mixerGainNode.disconnect();
      } catch {
        // Ignore disconnected gain node
      }
      mixerGainNodeRef.current = null;
      addToast('error', error instanceof Error ? `混音預覽失敗：${error.message}` : '混音預覽失敗。');
    }
  }, [
    addToast,
    setActivePlaybackNodes,
    setIsPlayingMixed,
    setSpeedTracking,
    stopPlayback,
    updateMainTrack,
  ]);

  // Keyboard shortcut for preview
  useEffect(() => {
    const handleKeydown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement;
      if (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT') return;

      if (e.key.toLowerCase() === settings.shortcuts.preview.toLowerCase()) {
        e.preventDefault();
        void togglePlayAll();
      }
    };
    window.addEventListener('keydown', handleKeydown);
    return () => window.removeEventListener('keydown', handleKeydown);
  }, [settings.shortcuts.preview, togglePlayAll]);

  const handleExportMixed = () => {
    if (!mainTrack.buffer || !audioContext) {
      addToast('warning', '主音軌沒有音訊，無法匯出。');
      return;
    }
    openExportModal({ mode: 'mixed' });
  };

  const viewDuration = mainTrack.viewEndTime - mainTrack.viewStartTime;
  const cursorClass = isDraggingClip
    ? 'cursor-grabbing'
    : activeInsertClipId
      ? 'cursor-copy'
      : 'cursor-default';

  return (
    <div className="flex flex-col border-b bg-gray-50">
      <div className="flex flex-wrap justify-between items-center gap-2 px-3 sm:px-4 py-2 border-b bg-white">
        <div className="flex items-center gap-2 sm:gap-3 min-w-0">
          <h3 className="text-sm font-bold text-gray-700 shrink-0">混音軌</h3>
          <span className="text-xs text-gray-500 hidden lg:inline truncate">
            單選片段後點擊空白處安插・拖曳調整時間・右鍵移除
          </span>
          {loopPlayback && (
            <span
              className="inline-flex items-center gap-1 text-[11px] font-medium text-primary bg-primary/10 px-2 py-0.5 rounded-full shrink-0"
              title="循環播放已啟用（預覽時主軌依選區循環）"
            >
              <Repeat size={12} /> 循環
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2 sm:gap-3">
          {/* Mixer Mute & Volume Controls */}
          <div className="flex items-center gap-1.5 bg-gray-50 border border-gray-200 rounded-lg px-2 py-1">
            <button
              type="button"
              onClick={() => setMixerMuted(!mixerMuted)}
              className={`p-1 rounded transition-colors ${
                mixerMuted
                  ? 'text-danger bg-danger/10 hover:bg-danger/20'
                  : 'text-gray-600 hover:bg-gray-200/70'
              }`}
              title={mixerMuted ? '取消靜音混音軌' : '靜音混音軌'}
              aria-label={mixerMuted ? '取消靜音混音軌' : '靜音混音軌'}
            >
              {mixerMuted ? <VolumeX size={16} /> : <Volume2 size={16} />}
            </button>
            <input
              type="range"
              min="0"
              max="2"
              step="0.01"
              value={mixerVolume}
              onChange={(e) => setMixerVolume(parseFloat(e.target.value))}
              className="!w-20 sm:!w-24"
              aria-label="混音音量"
              title={`混音音量：${Math.round(mixerVolume * 100)}%`}
            />
            <span
              className={`text-[11px] font-mono w-9 text-right tabular-nums ${
                mixerMuted ? 'text-danger font-semibold' : 'text-gray-600'
              }`}
            >
              {mixerMuted ? '靜音' : `${Math.round(mixerVolume * 100)}%`}
            </span>
          </div>

          <div className="flex gap-1.5">
            <button
              type="button"
              className={`btn !py-1.5 !px-3 !text-xs ${isPlayingMixed ? 'btn-danger' : 'btn-default'}`}
              onClick={() => void togglePlayAll()}
              disabled={!mainTrack.buffer}
            >
              {isPlayingMixed ? <Pause size={14} /> : <Play size={14} />}
              {isPlayingMixed ? '停止預覽' : '預覽'}
            </button>
            <button
              type="button"
              className="btn btn-primary !py-1.5 !px-3 !text-xs"
              onClick={handleExportMixed}
              disabled={!mainTrack.buffer}
            >
              <Download size={14} /> 匯出
            </button>
          </div>
        </div>
      </div>

      <div
        className={`relative w-full h-24 md:h-32 bg-gray-50 overflow-hidden select-none touch-none ${cursorClass}`}
        style={{ touchAction: 'none' }}
        ref={containerRef}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={finishDrag}
        onPointerCancel={finishDrag}
        onLostPointerCapture={finishDrag}
        onPointerLeave={handlePointerLeave}
        onContextMenu={handleContextMenu}
      >
        {globalHoverTime !== null &&
          viewDuration > 0 &&
          globalHoverTime >= mainTrack.viewStartTime &&
          globalHoverTime <= mainTrack.viewEndTime && (
            <div
              className="absolute w-[2px] h-full bg-secondary top-0 pointer-events-none z-[5]"
              style={{
                left: `${((globalHoverTime - mainTrack.viewStartTime) / viewDuration) * 100}%`,
              }}
            >
              <div className="absolute top-1 left-0 transform -translate-x-1/2 bg-black/80 text-white px-2 py-0.5 rounded text-[10px] whitespace-nowrap min-w-max flex flex-col items-center pointer-events-none">
                <span>{formatRulerTime(globalHoverTime)}</span>
                {settings.showHoverHz && globalHoverHz !== null && (
                  <span className="text-secondary-light font-mono opacity-90">{globalHoverHz} Hz</span>
                )}
              </div>
            </div>
          )}
        <canvas ref={canvasRef} className="block w-full h-full pointer-events-none" />
      </div>

      {/* Selected placed clip action bar (mobile & desktop friendly) */}
      {selectedPlacedClip && (
        <div className="flex flex-wrap items-center justify-between gap-2 px-3 sm:px-4 py-2 bg-white border-t border-gray-200 animate-fade-in">
          <div className="flex items-center gap-2 min-w-0">
            <span
              className="w-3 h-3 rounded-sm shrink-0 border border-black/15"
              style={{ backgroundColor: `hsl(${selectedClipHue}, 65%, 48%)` }}
            />
            <span className="text-xs font-semibold text-gray-800 truncate max-w-[140px] sm:max-w-[220px]">
              {selectedClipName}
            </span>
            <span className="text-xs font-mono text-gray-500 bg-gray-100 px-2 py-0.5 rounded tabular-nums shrink-0">
              {formatRulerTime(selectedPlacedClip.startTime, 2)}
            </span>
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => nudgeSelectedClip(-0.1)}
              disabled={selectedPlacedClip.startTime <= 0}
              className="btn btn-default !py-1 !px-2.5 !text-xs min-h-[36px]"
              title="往前微調 0.1 秒"
            >
              <ChevronLeft size={14} /> -0.1s
            </button>
            <button
              type="button"
              onClick={() => nudgeSelectedClip(0.1)}
              className="btn btn-default !py-1 !px-2.5 !text-xs min-h-[36px]"
              title="往後微調 0.1 秒"
            >
              +0.1s <ChevronRight size={14} />
            </button>
            <button
              type="button"
              onClick={deleteSelectedClip}
              className="btn btn-danger !py-1 !px-2.5 !text-xs min-h-[36px]"
              title="從混音軌刪除此片段"
            >
              <Trash2 size={14} /> 刪除
            </button>
            <button
              type="button"
              onClick={() => setSelectedPlacedClipId(null)}
              className="btn btn-default !py-1 !px-2 !text-xs min-h-[36px]"
              title="取消選取"
              aria-label="取消選取"
            >
              <X size={14} /> 取消
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
