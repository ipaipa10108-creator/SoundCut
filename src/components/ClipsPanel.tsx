import { useCallback, useEffect, useRef, useState } from 'react';
import { useAudioStore } from '../store/useAudioStore';
import {
  Play,
  Square,
  Edit2,
  Pencil,
  Download,
  Trash2,
  Layers,
  XCircle,
} from 'lucide-react';
import { formatRulerTime } from '../utils/waveformDraw';
import type { AudioClip } from '../types/audio';

function formatChannels(count: number): string {
  if (count === 1) return '單聲道';
  if (count === 2) return '立體聲';
  return `${count} 聲道`;
}

function formatSampleRate(hz: number): string {
  if (hz >= 1000) {
    const khz = hz / 1000;
    return `${Number.isInteger(khz) ? khz : khz.toFixed(1)} kHz`;
  }
  return `${hz} Hz`;
}

export default function ClipsPanel() {
  const {
    clips,
    setClips,
    activeInsertClipId,
    setActiveInsertClipId,
    setPlacedClips,
    audioContext,
    setLoading,
    updateModalTrack,
    mainTrack,
    addToast,
    openExportModal,
  } = useAudioStore();

  const [selectedForCombine, setSelectedForCombine] = useState<number[]>([]);
  const [playingClipId, setPlayingClipId] = useState<number | null>(null);
  const [renamingClipId, setRenamingClipId] = useState<number | null>(null);
  const [renameDraft, setRenameDraft] = useState('');

  const previewSourceRef = useRef<AudioBufferSourceNode | null>(null);
  const renameInputRef = useRef<HTMLInputElement>(null);

  const stopPreview = useCallback(() => {
    const current = previewSourceRef.current;
    previewSourceRef.current = null;
    if (current) {
      try {
        current.stop();
      } catch {
        // Ignore already stopped source
      }
      try {
        current.disconnect();
      } catch {
        // Ignore already disconnected source
      }
    }
    setPlayingClipId(null);
  }, []);

  // Cleanup preview audio on unmount
  useEffect(() => {
    return () => {
      if (previewSourceRef.current) {
        try {
          previewSourceRef.current.stop();
        } catch {
          // Ignore already stopped source
        }
        try {
          previewSourceRef.current.disconnect();
        } catch {
          // Ignore already disconnected source
        }
        previewSourceRef.current = null;
      }
    };
  }, []);

  // Focus and select text when entering inline rename mode
  useEffect(() => {
    if (renamingClipId !== null && renameInputRef.current) {
      renameInputRef.current.focus();
      renameInputRef.current.select();
    }
  }, [renamingClipId]);

  const handleToggleCombine = (id: number) => {
    setSelectedForCombine((prev) =>
      prev.includes(id) ? prev.filter((cId) => cId !== id) : [...prev, id]
    );
  };

  const handleCombineClips = async () => {
    if (selectedForCombine.length < 2 || !audioContext) {
      addToast('warning', '請至少勾選兩個片段進行合併。');
      return;
    }

    const clipsToCombine = selectedForCombine
      .map((id) => clips.find((c) => c.id === id))
      .filter((c): c is AudioClip => Boolean(c));
    if (clipsToCombine.length < 2) return;

    setLoading(true, '正在合併片段...');
    await new Promise((r) => setTimeout(r, 30));

    try {
      const totalLength = clipsToCombine.reduce((sum, clip) => sum + clip.buffer.length, 0);
      const numChannels = clipsToCombine[0].buffer.numberOfChannels;
      const sampleRate = clipsToCombine[0].buffer.sampleRate;
      const combinedBuffer = audioContext.createBuffer(numChannels, totalLength, sampleRate);

      let offset = 0;
      for (const clip of clipsToCombine) {
        const clipChannels = clip.buffer.numberOfChannels;
        for (let i = 0; i < numChannels; i++) {
          combinedBuffer
            .getChannelData(i)
            .set(clip.buffer.getChannelData(Math.min(i, clipChannels - 1)), offset);
        }
        offset += clip.buffer.length;
      }

      const combinedCount = clips.filter((c) => c.name.startsWith('合併')).length;
      const newClip: AudioClip = {
        id: Date.now(),
        name: `合併片段 ${combinedCount + 1}`,
        buffer: combinedBuffer,
      };

      setClips([...clips, newClip]);
      setSelectedForCombine([]);
      addToast('success', `已合併為「${newClip.name}」`);
    } catch (e) {
      console.error(e);
      addToast('error', `片段合併失敗：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setLoading(false, '');
    }
  };

  const togglePlayClip = async (clip: AudioClip) => {
    if (!audioContext) return;

    // Clicking the currently playing clip stops it
    if (playingClipId === clip.id && previewSourceRef.current) {
      stopPreview();
      return;
    }

    // Stop any previous preview before starting the new one
    stopPreview();

    if (audioContext.state === 'suspended') {
      try {
        await audioContext.resume();
      } catch {
        // Ignore resume failure and attempt playback
      }
    }

    try {
      const sourceNode = audioContext.createBufferSource();
      sourceNode.buffer = clip.buffer;
      sourceNode.connect(audioContext.destination);

      sourceNode.onended = () => {
        if (previewSourceRef.current === sourceNode) {
          previewSourceRef.current = null;
          try {
            sourceNode.disconnect();
          } catch {
            // Ignore already disconnected source
          }
          setPlayingClipId(null);
        }
      };

      previewSourceRef.current = sourceNode;
      setPlayingClipId(clip.id);
      sourceNode.start(0);
    } catch (e) {
      console.error(e);
      previewSourceRef.current = null;
      setPlayingClipId(null);
      addToast('error', '播放預覽失敗。');
    }
  };

  const startRename = (clip: AudioClip) => {
    setRenamingClipId(clip.id);
    setRenameDraft(clip.name);
  };

  const cancelRename = () => {
    setRenamingClipId(null);
    setRenameDraft('');
  };

  const commitRename = (clip: AudioClip) => {
    if (renamingClipId !== clip.id) return;
    const trimmed = renameDraft.trim();
    setRenamingClipId(null);
    setRenameDraft('');

    if (!trimmed || trimmed === clip.name) return;
    setClips(clips.map((c) => (c.id === clip.id ? { ...c, name: trimmed } : c)));
    addToast('success', `已重新命名為「${trimmed}」`);
  };

  const deleteClip = (clip: AudioClip) => {
    if (!confirm(`確定刪除「${clip.name}」？`)) return;
    if (playingClipId === clip.id) {
      stopPreview();
    }
    setClips(clips.filter((c) => c.id !== clip.id));
    if (activeInsertClipId === clip.id) setActiveInsertClipId(null);
    setPlacedClips((prev) => prev.filter((pc) => pc.sourceClipId !== clip.id));
    setSelectedForCombine((prev) => prev.filter((cId) => cId !== clip.id));
    addToast('info', `已刪除片段「${clip.name}」`);
  };

  const downloadClip = (clip: AudioClip) => {
    openExportModal({
      mode: 'clip',
      clipId: clip.id,
      suggestedName: clip.name,
    });
  };

  const clearClips = () => {
    if (!confirm('確定要清空所有片段嗎？此操作無法復原。')) return;
    stopPreview();
    setClips([]);
    setPlacedClips([]);
    setSelectedForCombine([]);
    setActiveInsertClipId(null);
    addToast('info', '已清空所有片段');
  };

  const editClip = (clip: AudioClip) => {
    if (!audioContext) return;
    stopPreview();

    const newBuffer = audioContext.createBuffer(
      clip.buffer.numberOfChannels,
      clip.buffer.length,
      clip.buffer.sampleRate
    );
    for (let i = 0; i < clip.buffer.numberOfChannels; i++) {
      newBuffer.getChannelData(i).set(clip.buffer.getChannelData(i));
    }

    updateModalTrack({
      editingClipId: clip.id,
      buffer: newBuffer,
      viewStartTime: 0,
      viewEndTime: newBuffer.duration,
      selectionStart: 0,
      selectionEnd: newBuffer.duration,
    });
  };

  if (!mainTrack.buffer) return null;

  return (
    <div className="flex flex-col h-full opacity-100 transition-opacity duration-300">
      <div className="flex justify-between items-center mb-1.5 border-b pb-2 shrink-0">
        <h2 className="text-lg sm:text-xl font-bold text-gray-800">剪輯片段列表</h2>
        <span className="text-xs font-medium text-gray-500 bg-gray-100 px-2 py-0.5 rounded-full">
          {clips.length} 個片段
        </span>
      </div>
      <p className="text-xs text-gray-500 mb-3 shrink-0">多選以序列合併，單選以安插至混音軌</p>

      <div className="flex-grow overflow-y-auto space-y-2.5 pr-1 mb-3">
        {clips.length === 0 ? (
          <div className="text-center text-gray-400 text-sm py-8 border-2 border-dashed border-gray-200 rounded-lg">
            尚無片段。
            <br />
            請從主音軌提取或剪裁。
          </div>
        ) : (
          clips.map((clip) => {
            const isActiveInsert = activeInsertClipId === clip.id;
            const isPlaying = playingClipId === clip.id;
            const isRenaming = renamingClipId === clip.id;

            return (
              <div
                key={clip.id}
                className={`p-3 rounded-xl border flex flex-col gap-2.5 transition-all ${
                  isActiveInsert
                    ? 'bg-primary/5 border-primary shadow-sm'
                    : 'bg-white border-gray-200 hover:border-gray-300'
                }`}
              >
                <div className="flex items-start gap-3">
                  <div className="flex flex-col items-center gap-3 pt-0.5 shrink-0">
                    <input
                      type="checkbox"
                      title="勾選以用於合併"
                      aria-label={`勾選 ${clip.name} 用於合併`}
                      className="w-4 h-4 text-primary rounded focus:ring-primary cursor-pointer"
                      checked={selectedForCombine.includes(clip.id)}
                      onChange={() => handleToggleCombine(clip.id)}
                    />
                    <input
                      type="radio"
                      title="選取以安插至混音軌"
                      aria-label={`選取 ${clip.name} 安插至混音軌`}
                      name="clip-insert-select"
                      className="w-4 h-4 text-primary focus:ring-primary cursor-pointer"
                      checked={isActiveInsert}
                      onChange={() => setActiveInsertClipId(clip.id)}
                    />
                  </div>

                  <div className="flex-grow min-w-0">
                    {isRenaming ? (
                      <input
                        ref={renameInputRef}
                        type="text"
                        value={renameDraft}
                        onChange={(e) => setRenameDraft(e.target.value)}
                        onBlur={() => commitRename(clip)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            commitRename(clip);
                          } else if (e.key === 'Escape') {
                            e.preventDefault();
                            cancelRename();
                          }
                        }}
                        className="input !py-1 !px-2 text-sm font-semibold w-full"
                        aria-label="重新命名片段"
                      />
                    ) : (
                      <div className="flex items-center gap-1.5 min-w-0">
                        <button
                          type="button"
                          onClick={() => startRename(clip)}
                          className="font-bold text-sm text-gray-800 hover:text-primary truncate text-left transition-colors"
                          title="點擊以重新命名"
                        >
                          {clip.name}
                        </button>
                        <button
                          type="button"
                          onClick={() => startRename(clip)}
                          className="p-1 text-gray-400 hover:text-primary rounded transition-colors shrink-0"
                          title="重新命名"
                          aria-label={`重新命名 ${clip.name}`}
                        >
                          <Pencil size={13} />
                        </button>
                      </div>
                    )}

                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-gray-500 mt-1">
                      <span className="font-mono tabular-nums">
                        {formatRulerTime(clip.buffer.duration, 2)}
                      </span>
                      <span className="text-gray-300">•</span>
                      <span className="font-mono tabular-nums">
                        {formatSampleRate(clip.buffer.sampleRate)}
                      </span>
                      <span className="text-gray-300">•</span>
                      <span>{formatChannels(clip.buffer.numberOfChannels)}</span>
                    </div>
                  </div>
                </div>

                <div className="flex items-center justify-end gap-1 pt-1 border-t border-gray-100">
                  <button
                    type="button"
                    onClick={() => void togglePlayClip(clip)}
                    className={`min-w-[38px] min-h-[38px] sm:min-w-[34px] sm:min-h-[34px] inline-flex items-center justify-center rounded-lg transition-colors ${
                      isPlaying
                        ? 'text-white bg-danger hover:bg-danger-dark shadow-sm'
                        : 'text-gray-600 hover:bg-gray-100 hover:text-primary'
                    }`}
                    title={isPlaying ? '停止播放' : '預覽播放'}
                    aria-label={isPlaying ? `停止播放 ${clip.name}` : `預覽播放 ${clip.name}`}
                  >
                    {isPlaying ? (
                      <Square size={14} fill="currentColor" />
                    ) : (
                      <Play size={16} fill="currentColor" />
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={() => editClip(clip)}
                    className="min-w-[38px] min-h-[38px] sm:min-w-[34px] sm:min-h-[34px] inline-flex items-center justify-center text-gray-600 hover:bg-gray-100 hover:text-primary rounded-lg transition-colors"
                    title="編輯片段"
                    aria-label={`編輯 ${clip.name}`}
                  >
                    <Edit2 size={16} />
                  </button>
                  <button
                    type="button"
                    onClick={() => downloadClip(clip)}
                    className="min-w-[38px] min-h-[38px] sm:min-w-[34px] sm:min-h-[34px] inline-flex items-center justify-center text-gray-600 hover:bg-gray-100 hover:text-primary rounded-lg transition-colors"
                    title="下載匯出"
                    aria-label={`下載 ${clip.name}`}
                  >
                    <Download size={16} />
                  </button>
                  <button
                    type="button"
                    onClick={() => deleteClip(clip)}
                    className="min-w-[38px] min-h-[38px] sm:min-w-[34px] sm:min-h-[34px] inline-flex items-center justify-center text-danger hover:bg-danger-light rounded-lg transition-colors"
                    title="刪除片段"
                    aria-label={`刪除 ${clip.name}`}
                  >
                    <Trash2 size={16} />
                  </button>
                </div>
              </div>
            );
          })
        )}
      </div>

      <div className="shrink-0 flex gap-2 pt-3 border-t">
        <button
          type="button"
          className="btn btn-primary flex-1 !text-sm whitespace-nowrap"
          disabled={selectedForCombine.length < 2}
          onClick={() => void handleCombineClips()}
        >
          <Layers size={16} />
          序列合併{selectedForCombine.length >= 2 ? ` (${selectedForCombine.length})` : ''}
        </button>
        <button
          type="button"
          className="btn btn-default !text-danger hover:!bg-danger-light border-gray-200 !px-3"
          disabled={clips.length === 0}
          onClick={clearClips}
          title="清空所有片段"
        >
          <XCircle size={16} /> 清空
        </button>
      </div>
    </div>
  );
}
