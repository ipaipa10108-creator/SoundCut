import { useEffect, useMemo, useState } from 'react';
import { Download, X, FileAudio, AlertCircle, CheckCircle2 } from 'lucide-react';
import { useAudioStore } from '../store/useAudioStore';
import { sliceAudioBuffer } from '../utils/audioOperations';
import { bufferToWav, bufferToMp3Async, mixTracks } from '../utils/audioExport';
import { formatRulerTime } from '../utils/waveformDraw';
import type { ExportRequest } from '../types/audio';

type ExportFormat = 'mp3' | 'wav';
type Mp3Bitrate = 128 | 192 | 256 | 320;

const BITRATES: Mp3Bitrate[] = [128, 192, 256, 320];

function stripExtension(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) return 'SoundCut';
  const dotIdx = trimmed.lastIndexOf('.');
  return dotIdx > 0 ? trimmed.slice(0, dotIdx) : trimmed;
}

function sanitizeFileName(name: string): string {
  return name.trim().replace(/[<>:"/\\|?*]+/g, '_').replace(/\.+$/, '') || 'SoundCut_Export';
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '—';
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function triggerDownload(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.style.display = 'none';
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

interface ExportModalContentProps {
  request: ExportRequest;
}

function ExportModalContent({ request }: ExportModalContentProps) {
  const {
    closeExportModal,
    mainTrack,
    placedClips,
    clips,
    originalFileName,
    mixerVolume,
    mixerMuted,
    audioContext,
    addToast,
  } = useAudioStore();

  const hasSelection =
    mainTrack.buffer !== null && mainTrack.selectionEnd - mainTrack.selectionStart > 0.001;
  const targetClip = useMemo(
    () => (request.clipId !== undefined ? clips.find((c) => c.id === request.clipId) ?? null : null),
    [clips, request.clipId]
  );

  const initialMode: ExportRequest['mode'] = (() => {
    if (request.mode === 'clip' && targetClip) return 'clip';
    if (request.mode === 'selection' && hasSelection) return 'selection';
    if (request.mode === 'mixed' && mainTrack.buffer) return 'mixed';
    if (mainTrack.buffer) return 'main';
    return request.mode;
  })();

  const [mode, setMode] = useState<ExportRequest['mode']>(initialMode);
  const [format, setFormat] = useState<ExportFormat>('mp3');
  const [bitrate, setBitrate] = useState<Mp3Bitrate>(192);
  const [fileName, setFileName] = useState<string>(() => {
    if (request.suggestedName && request.suggestedName.trim()) {
      return stripExtension(request.suggestedName);
    }
    const base = stripExtension(originalFileName || 'SoundCut');
    if (initialMode === 'selection') return `${base}_selection`;
    if (initialMode === 'mixed') return `${base}_mixed`;
    if (initialMode === 'clip' && targetClip) return stripExtension(targetClip.name);
    return `${base}_edited`;
  });
  const [isExporting, setIsExporting] = useState(false);
  const [progress, setProgress] = useState(0);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Close with Escape when not actively encoding
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !isExporting) {
        e.preventDefault();
        closeExportModal();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [closeExportModal, isExporting]);

  const previewMeta = useMemo(() => {
    if (mode === 'clip' && targetClip) {
      return {
        duration: targetClip.buffer.duration,
        sampleRate: targetClip.buffer.sampleRate,
        channels: targetClip.buffer.numberOfChannels,
      };
    }
    if (!mainTrack.buffer) {
      return null;
    }
    if (mode === 'selection' && hasSelection) {
      return {
        duration: mainTrack.selectionEnd - mainTrack.selectionStart,
        sampleRate: mainTrack.buffer.sampleRate,
        channels: mainTrack.buffer.numberOfChannels,
      };
    }
    if (mode === 'mixed') {
      let totalDuration = mainTrack.buffer.duration;
      if (!mixerMuted) {
        placedClips.forEach((pClip) => {
          totalDuration = Math.max(
            totalDuration,
            Math.max(0, pClip.startTime) + pClip.buffer.duration
          );
        });
      }
      return {
        duration: totalDuration,
        sampleRate: mainTrack.buffer.sampleRate,
        channels: mainTrack.buffer.numberOfChannels,
      };
    }
    return {
      duration: mainTrack.buffer.duration,
      sampleRate: mainTrack.buffer.sampleRate,
      channels: mainTrack.buffer.numberOfChannels,
    };
  }, [
    mode,
    targetClip,
    mainTrack.buffer,
    mainTrack.selectionStart,
    mainTrack.selectionEnd,
    hasSelection,
    mixerMuted,
    placedClips,
  ]);

  const estimatedBytes = useMemo(() => {
    if (!previewMeta) return 0;
    if (format === 'wav') {
      return previewMeta.duration * previewMeta.sampleRate * previewMeta.channels * 2 + 44;
    }
    return (previewMeta.duration * bitrate * 1000) / 8;
  }, [previewMeta, format, bitrate]);

  const handleBackdropClick = () => {
    if (!isExporting) {
      closeExportModal();
    }
  };

  const handleExport = async () => {
    if (isExporting) return;
    if (!audioContext) {
      const msg = '音訊引擎尚未初始化，請重新載入頁面後再試。';
      setErrorMsg(msg);
      addToast('error', msg);
      return;
    }

    setErrorMsg(null);
    setIsExporting(true);
    setProgress(0);

    try {
      let exportBuffer: AudioBuffer;

      if (mode === 'clip') {
        if (!targetClip) throw new Error('找不到要匯出的片段。');
        exportBuffer = targetClip.buffer;
      } else if (!mainTrack.buffer) {
        throw new Error('主音軌沒有可匯出的音訊。');
      } else if (mode === 'selection') {
        if (!hasSelection) throw new Error('目前沒有有效的選取範圍。');
        exportBuffer = sliceAudioBuffer(
          audioContext,
          mainTrack.buffer,
          mainTrack.selectionStart,
          mainTrack.selectionEnd
        );
      } else if (mode === 'mixed') {
        exportBuffer = mixTracks(audioContext, mainTrack.buffer, placedClips, {
          mixerVolume,
          mixerMuted,
          softLimit: true,
        });
      } else {
        exportBuffer = mainTrack.buffer;
      }

      let blob: Blob;
      if (format === 'wav') {
        setProgress(35);
        await new Promise<void>((resolve) => setTimeout(resolve, 16));
        blob = bufferToWav(exportBuffer);
        setProgress(100);
      } else {
        blob = await bufferToMp3Async(exportBuffer, bitrate, (percent) => {
          setProgress(percent);
        });
      }

      const fullFileName = `${sanitizeFileName(fileName)}.${format}`;
      triggerDownload(blob, fullFileName);
      addToast('success', `已成功匯出「${fullFileName}」(${formatBytes(blob.size)})`);
      closeExportModal();
    } catch (error) {
      console.error(error);
      const message =
        error instanceof Error
          ? error.message
          : '匯出過程中發生未知錯誤，請稍後再試或改用 WAV 格式。';
      setErrorMsg(message);
      addToast('error', `匯出失敗：${message}`);
      setIsExporting(false);
    }
  };

  const canExport =
    previewMeta !== null &&
    (mode === 'clip'
      ? targetClip !== null
      : mode === 'selection'
        ? hasSelection
        : mainTrack.buffer !== null);

  return (
    <div
      className="fixed inset-0 z-[1000] bg-black/50 backdrop-blur-sm flex items-center justify-center p-4"
      onClick={handleBackdropClick}
      role="dialog"
      aria-modal="true"
      aria-labelledby="export-modal-title"
    >
      <div
        className="bg-white rounded-2xl shadow-2xl w-full max-w-md overflow-hidden animate-scale-in flex flex-col max-h-[90vh]"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-4 border-b border-gray-100">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-primary-light text-primary flex items-center justify-center">
              <FileAudio size={20} />
            </div>
            <div>
              <h2 id="export-modal-title" className="text-base font-bold text-gray-800">
                匯出音訊檔案
              </h2>
              <p className="text-xs text-gray-500">選擇範圍、格式與位元率</p>
            </div>
          </div>
          <button
            type="button"
            className="p-2 rounded-lg text-gray-400 hover:text-gray-700 hover:bg-gray-100 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
            onClick={closeExportModal}
            disabled={isExporting}
            aria-label="關閉匯出視窗"
          >
            <X size={18} />
          </button>
        </div>

        {/* Body */}
        <div className="p-5 space-y-5 overflow-y-auto">
          {/* Export Scope */}
          <div className="space-y-2">
            <label className="block text-xs font-semibold text-gray-700">匯出範圍</label>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                disabled={!hasSelection || isExporting}
                onClick={() => setMode('selection')}
                className={`px-3 py-2 rounded-lg border text-xs font-medium text-left transition-colors ${
                  mode === 'selection'
                    ? 'border-primary bg-primary-light/60 text-primary-dark'
                    : 'border-gray-200 bg-white text-gray-700 hover:bg-gray-50 disabled:bg-gray-50 disabled:text-gray-400 disabled:cursor-not-allowed'
                }`}
              >
                <div className="font-semibold">選取範圍</div>
                <div className="text-[11px] opacity-75">
                  {hasSelection
                    ? `${formatRulerTime(mainTrack.selectionStart)}–${formatRulerTime(mainTrack.selectionEnd)}`
                    : '尚未選取'}
                </div>
              </button>

              <button
                type="button"
                disabled={!mainTrack.buffer || isExporting}
                onClick={() => setMode('main')}
                className={`px-3 py-2 rounded-lg border text-xs font-medium text-left transition-colors ${
                  mode === 'main'
                    ? 'border-primary bg-primary-light/60 text-primary-dark'
                    : 'border-gray-200 bg-white text-gray-700 hover:bg-gray-50 disabled:bg-gray-50 disabled:text-gray-400 disabled:cursor-not-allowed'
                }`}
              >
                <div className="font-semibold">整個主音軌</div>
                <div className="text-[11px] opacity-75">
                  {mainTrack.buffer ? formatRulerTime(mainTrack.buffer.duration) : '無音訊'}
                </div>
              </button>

              <button
                type="button"
                disabled={!mainTrack.buffer || isExporting}
                onClick={() => setMode('mixed')}
                className={`px-3 py-2 rounded-lg border text-xs font-medium text-left transition-colors ${
                  mode === 'mixed'
                    ? 'border-primary bg-primary-light/60 text-primary-dark'
                    : 'border-gray-200 bg-white text-gray-700 hover:bg-gray-50 disabled:bg-gray-50 disabled:text-gray-400 disabled:cursor-not-allowed'
                }`}
              >
                <div className="font-semibold">混音合併軌</div>
                <div className="text-[11px] opacity-75">
                  {placedClips.length > 0
                    ? `含 ${placedClips.length} 個片段${mixerMuted ? ' (靜音)' : ''}`
                    : '僅主音軌'}
                </div>
              </button>

              {targetClip && (
                <button
                  type="button"
                  disabled={isExporting}
                  onClick={() => setMode('clip')}
                  className={`px-3 py-2 rounded-lg border text-xs font-medium text-left transition-colors ${
                    mode === 'clip'
                      ? 'border-primary bg-primary-light/60 text-primary-dark'
                      : 'border-gray-200 bg-white text-gray-700 hover:bg-gray-50'
                  }`}
                >
                  <div className="font-semibold truncate">片段：{targetClip.name}</div>
                  <div className="text-[11px] opacity-75">
                    {formatRulerTime(targetClip.buffer.duration)}
                  </div>
                </button>
              )}
            </div>
          </div>

          {/* Format Selection */}
          <div className="space-y-2">
            <label className="block text-xs font-semibold text-gray-700">輸出格式</label>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                disabled={isExporting}
                onClick={() => setFormat('mp3')}
                className={`px-3 py-2.5 rounded-lg border text-left transition-colors ${
                  format === 'mp3'
                    ? 'border-primary bg-primary-light/60 text-primary-dark'
                    : 'border-gray-200 bg-white text-gray-700 hover:bg-gray-50'
                }`}
              >
                <div className="text-sm font-bold">MP3</div>
                <div className="text-[11px] opacity-75">檔案小、相容性高</div>
              </button>

              <button
                type="button"
                disabled={isExporting}
                onClick={() => setFormat('wav')}
                className={`px-3 py-2.5 rounded-lg border text-left transition-colors ${
                  format === 'wav'
                    ? 'border-primary bg-primary-light/60 text-primary-dark'
                    : 'border-gray-200 bg-white text-gray-700 hover:bg-gray-50'
                }`}
              >
                <div className="text-sm font-bold">WAV</div>
                <div className="text-[11px] opacity-75">無損 16-bit PCM</div>
              </button>
            </div>

            {format === 'mp3' && (
              <div className="pt-2">
                <div className="flex items-center justify-between text-xs text-gray-600 mb-1.5">
                  <span>MP3 位元率</span>
                  <span className="font-mono font-semibold text-primary">{bitrate} kbps</span>
                </div>
                <div className="grid grid-cols-4 gap-1.5">
                  {BITRATES.map((rate) => (
                    <button
                      key={rate}
                      type="button"
                      disabled={isExporting}
                      onClick={() => setBitrate(rate)}
                      className={`py-1.5 rounded-md text-xs font-mono font-medium border transition-colors ${
                        bitrate === rate
                          ? 'bg-primary text-white border-primary'
                          : 'bg-gray-50 text-gray-700 border-gray-200 hover:bg-gray-100'
                      }`}
                    >
                      {rate}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>

          {/* Filename Input */}
          <div className="space-y-1.5">
            <label htmlFor="export-filename" className="block text-xs font-semibold text-gray-700">
              檔案名稱
            </label>
            <div className="flex items-center gap-2">
              <input
                id="export-filename"
                type="text"
                className="input flex-1"
                value={fileName}
                onChange={(e) => setFileName(e.target.value)}
                disabled={isExporting}
                placeholder="輸入檔名"
              />
              <span className="text-xs font-mono font-semibold text-gray-500 bg-gray-100 px-2.5 py-2 rounded-lg border border-gray-200">
                .{format}
              </span>
            </div>
          </div>

          {/* Metadata Summary */}
          {previewMeta && (
            <div className="bg-gray-50 border border-gray-200 rounded-xl p-3 grid grid-cols-2 sm:grid-cols-4 gap-2 text-center">
              <div>
                <div className="text-[10px] text-gray-500">預估時長</div>
                <div className="text-xs font-mono font-semibold text-gray-800">
                  {formatRulerTime(previewMeta.duration)}
                </div>
              </div>
              <div>
                <div className="text-[10px] text-gray-500">取樣率</div>
                <div className="text-xs font-mono font-semibold text-gray-800">
                  {previewMeta.sampleRate >= 1000
                    ? `${(previewMeta.sampleRate / 1000).toFixed(previewMeta.sampleRate % 1000 === 0 ? 0 : 1)} kHz`
                    : `${previewMeta.sampleRate} Hz`}
                </div>
              </div>
              <div>
                <div className="text-[10px] text-gray-500">聲道數</div>
                <div className="text-xs font-semibold text-gray-800">
                  {previewMeta.channels === 1 ? '單聲道' : previewMeta.channels === 2 ? '立體聲' : `${previewMeta.channels} 聲道`}
                </div>
              </div>
              <div>
                <div className="text-[10px] text-gray-500">約略大小</div>
                <div className="text-xs font-mono font-semibold text-gray-800">
                  {formatBytes(estimatedBytes)}
                </div>
              </div>
            </div>
          )}

          {/* Progress Bar */}
          {isExporting && (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-xs font-medium text-gray-700">
                <span>正在編碼為 {format.toUpperCase()}...</span>
                <span className="font-mono text-primary">{progress}%</span>
              </div>
              <div className="w-full h-2.5 bg-gray-200 rounded-full overflow-hidden">
                <div
                  className="h-full bg-primary transition-all duration-150 rounded-full"
                  style={{ width: `${Math.max(2, progress)}%` }}
                />
              </div>
              <p className="text-[11px] text-gray-500">編碼進行中，請勿關閉此視窗。</p>
            </div>
          )}

          {/* Error Notice */}
          {errorMsg && (
            <div className="flex items-start gap-2 p-3 rounded-lg bg-danger-light text-danger-dark text-xs border border-danger/20">
              <AlertCircle size={16} className="flex-shrink-0 mt-0.5" />
              <div className="leading-relaxed">{errorMsg}</div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-end gap-2 px-5 py-3.5 bg-gray-50 border-t border-gray-100">
          <button
            type="button"
            className="btn btn-default text-sm"
            onClick={closeExportModal}
            disabled={isExporting}
          >
            取消
          </button>
          <button
            type="button"
            className="btn btn-primary text-sm min-w-[120px]"
            onClick={handleExport}
            disabled={!canExport || isExporting}
          >
            {isExporting ? (
              <>
                <CheckCircle2 size={16} className="animate-pulse" />
                匯出中 {progress}%
              </>
            ) : (
              <>
                <Download size={16} />
                開始匯出
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );
}

export default function ExportModal() {
  const exportRequest = useAudioStore((state) => state.exportRequest);
  if (!exportRequest) return null;

  const modalKey = `${exportRequest.mode}-${exportRequest.clipId ?? 'none'}-${exportRequest.suggestedName ?? ''}`;
  return <ExportModalContent key={modalKey} request={exportRequest} />;
}
