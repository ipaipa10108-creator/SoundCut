import { useEffect, useState, useRef } from 'react';
import {
  X,
  Wrench,
  Upload,
  CheckCircle2,
  AlertTriangle,
  AlertCircle,
  Download,
  ArrowRightCircle,
  ShieldCheck,
  Sparkles,
  FileAudio,
  Activity,
} from 'lucide-react';
import { useAudioStore } from '../store/useAudioStore';
import {
  analyzeAudioBinary,
  repairAudioBinary,
  analyzeAudioBufferQuality,
  repairAudioBufferQuality,
  autoDecodeWithRepair,
} from '../utils/audioDiagnostics';
import type { DiagnosticIssue, AudioQualityStats } from '../utils/audioDiagnostics';
import { bufferToWav } from '../utils/audioExport';
import { formatRulerTime } from '../utils/waveformDraw';

interface AudioRepairModalProps {
  onClose: () => void;
}

interface AnalysisState {
  detectedFormat: string;
  status: 'idle' | 'healthy' | 'warning' | 'corrupted';
  issues: DiagnosticIssue[];
  stats: AudioQualityStats | null;
  repairLogs: string[];
  audioBuffer: AudioBuffer | null;
}

const EMPTY_ANALYSIS: AnalysisState = {
  detectedFormat: '',
  status: 'idle',
  issues: [],
  stats: null,
  repairLogs: [],
  audioBuffer: null,
};

function computeStatusFromIssues(issues: DiagnosticIssue[]): 'healthy' | 'warning' | 'corrupted' {
  if (issues.some((i) => i.severity === 'error')) return 'corrupted';
  if (issues.some((i) => i.severity === 'warning')) return 'warning';
  return 'healthy';
}

function formatSampleRate(sampleRate: number): string {
  const khz = sampleRate / 1000;
  const formatted = Number.isInteger(khz) ? String(khz) : String(parseFloat(khz.toFixed(2)));
  return `${formatted} kHz`;
}

function formatPeakDb(peak: number): string {
  if (peak <= 0) return '-∞ dB';
  return `${(20 * Math.log10(peak)).toFixed(1)} dB`;
}

export default function AudioRepairModal({ onClose }: AudioRepairModalProps) {
  const {
    mainTrack,
    updateMainTrack,
    setOriginalFileName,
    initAudioContext,
    pushHistory,
    addToast,
  } = useAudioStore();

  const fileInputRef = useRef<HTMLInputElement>(null);
  const dragCounterRef = useRef(0);

  // States
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [fileBuffer, setFileBuffer] = useState<ArrayBuffer | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [analyzing, setAnalyzing] = useState(false);
  const [repairing, setRepairing] = useState(false);
  const [activeTab, setActiveTab] = useState<'current' | 'upload'>('upload');

  // Preserve upload and current track diagnostics independently
  const [uploadState, setUploadState] = useState<AnalysisState>(EMPTY_ANALYSIS);
  const [currentState, setCurrentState] = useState<AnalysisState>(EMPTY_ANALYSIS);

  // Repair options
  const [fixBinary, setFixBinary] = useState(true);
  const [removeDcOffset, setRemoveDcOffset] = useState(true);
  const [fixClipping, setFixClipping] = useState(true);
  const [normalizePeak, setNormalizePeak] = useState(false);
  const [trimSilence, setTrimSilence] = useState(false);

  const activeAnalysis = activeTab === 'upload' ? uploadState : currentState;
  const {
    detectedFormat,
    status,
    issues,
    stats,
    repairLogs,
    audioBuffer: repairedAudioBuffer,
  } = activeAnalysis;

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onClose]);

  // Analyze uploaded or dropped file
  const processFile = async (file: File) => {
    setSelectedFile(file);
    setAnalyzing(true);
    setUploadState({ ...EMPTY_ANALYSIS });

    try {
      const buffer = await file.arrayBuffer();
      setFileBuffer(buffer);

      // Binary analysis
      const binReport = analyzeAudioBinary(buffer, file.name);
      const allIssues = [...binReport.issues];
      let qualityStats: AudioQualityStats | null = null;
      let decodedBuffer: AudioBuffer | null = null;

      // Try decode to get PCM quality stats if possible
      initAudioContext();
      const ctx = useAudioStore.getState().audioContext;
      if (ctx) {
        if (ctx.state === 'suspended') {
          await ctx.resume().catch(() => {});
        }
        try {
          const { audioBuffer } = await autoDecodeWithRepair(buffer, file.name, ctx);
          const pcmReport = analyzeAudioBufferQuality(audioBuffer);
          allIssues.push(...pcmReport.issues);
          qualityStats = pcmReport.stats;
          decodedBuffer = audioBuffer;
        } catch {
          // If decode fails, binary issues are already recorded
        }
      }

      setUploadState({
        detectedFormat: binReport.detectedFormat,
        status: computeStatusFromIssues(allIssues),
        issues: allIssues,
        stats: qualityStats,
        repairLogs: [],
        audioBuffer: decodedBuffer,
      });
    } catch (err) {
      console.error(err);
      addToast('error', `讀取或分析檔案失敗：${err instanceof Error ? err.message : '未知錯誤'}`);
    } finally {
      setAnalyzing(false);
    }
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    void processFile(file);
  };

  const handleDragEnter = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    dragCounterRef.current += 1;
    setIsDragging(true);
  };

  const handleDragOver = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
  };

  const handleDragLeave = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    dragCounterRef.current -= 1;
    if (dragCounterRef.current <= 0) {
      dragCounterRef.current = 0;
      setIsDragging(false);
    }
  };

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    dragCounterRef.current = 0;
    setIsDragging(false);
    const file = e.dataTransfer.files?.[0];
    if (file) {
      void processFile(file);
    }
  };

  // Analyze current track in editor
  const handleAnalyzeCurrentTrack = () => {
    if (!mainTrack.buffer) return;
    setActiveTab('current');
    setAnalyzing(true);

    try {
      const pcmReport = analyzeAudioBufferQuality(mainTrack.buffer);
      setCurrentState({
        detectedFormat: `目前編輯器音訊 (${mainTrack.buffer.numberOfChannels} 聲道, ${formatSampleRate(mainTrack.buffer.sampleRate)})`,
        status: computeStatusFromIssues(pcmReport.issues),
        issues: pcmReport.issues,
        stats: pcmReport.stats,
        repairLogs: [],
        audioBuffer: mainTrack.buffer,
      });
    } finally {
      setAnalyzing(false);
    }
  };

  // Perform Repair
  const handleExecuteRepair = async () => {
    setRepairing(true);
    const logs: string[] = [];

    initAudioContext();
    const ctx = useAudioStore.getState().audioContext;
    if (!ctx) {
      addToast('error', '無法初始化音訊引擎，無法執行修復。');
      setRepairing(false);
      return;
    }

    try {
      let currentBuffer: AudioBuffer | null = repairedAudioBuffer;

      // 1. Binary repair if source is an uploaded file
      if (activeTab === 'upload' && fileBuffer && selectedFile) {
        let bufToUse = fileBuffer;
        if (fixBinary) {
          const { repairedBuffer, logs: binLogs } = repairAudioBinary(fileBuffer, selectedFile.name);
          bufToUse = repairedBuffer;
          logs.push(...binLogs);
        }

        // Decode with repair pipeline
        const decodeResult = await autoDecodeWithRepair(bufToUse, selectedFile.name, ctx);
        currentBuffer = decodeResult.audioBuffer;
        logs.push(...decodeResult.report.repairLogs);
      }

      // 2. PCM quality repair
      if (currentBuffer) {
        const { repairedAudioBuffer: finalBuffer, logs: qualityLogs } = repairAudioBufferQuality(
          currentBuffer,
          ctx,
          {
            removeDcOffset,
            fixClipping,
            normalizePeak,
            trimSilence,
          }
        );
        logs.push(...qualityLogs);
        currentBuffer = finalBuffer;
      }

      if (logs.length === 0) {
        logs.push('檢測完畢，音訊狀況良好，未發現需要強制修復之結構性錯誤。');
      }

      // Re-analyze stats and remaining issues after repair
      let nextStats: AudioQualityStats | null = stats;
      let nextIssues: DiagnosticIssue[] = [];
      let nextStatus: 'healthy' | 'warning' | 'corrupted' = 'healthy';

      if (currentBuffer) {
        const postReport = analyzeAudioBufferQuality(currentBuffer);
        nextStats = postReport.stats;
        nextIssues = postReport.issues;
        nextStatus = computeStatusFromIssues(postReport.issues);
      }

      const nextState: AnalysisState = {
        detectedFormat,
        status: nextStatus,
        issues: nextIssues,
        stats: nextStats,
        repairLogs: logs,
        audioBuffer: currentBuffer,
      };

      if (activeTab === 'upload') {
        setUploadState(nextState);
      } else {
        setCurrentState(nextState);
      }

      addToast('success', '音檔修復完成！已更新音質統計指標。');
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : '未知錯誤';
      const nextLogs = [`修復過程遭遇問題: ${msg}`];
      const updateLogs = (prev: AnalysisState): AnalysisState => ({
        ...prev,
        repairLogs: nextLogs,
      });
      if (activeTab === 'upload') {
        setUploadState(updateLogs);
      } else {
        setCurrentState(updateLogs);
      }
      addToast('error', `修復失敗：${msg}`);
    } finally {
      setRepairing(false);
    }
  };

  // Load repaired audio into editor
  const handleLoadIntoEditor = () => {
    if (!repairedAudioBuffer) return;

    if (mainTrack.buffer) {
      pushHistory(mainTrack.buffer);
    }

    if (activeTab === 'upload' && selectedFile) {
      setOriginalFileName(selectedFile.name.replace(/\.[^/.]+$/, '') + '_repaired.wav');
    }

    updateMainTrack({
      buffer: repairedAudioBuffer,
      viewStartTime: 0,
      viewEndTime: repairedAudioBuffer.duration,
      selectionStart: 0,
      selectionEnd: repairedAudioBuffer.duration,
    });

    addToast('success', '已將修復後的音訊載入主編輯器！');
    onClose();
  };

  // Download repaired WAV file
  const handleDownloadRepairedWav = () => {
    if (!repairedAudioBuffer) return;
    try {
      const blob = bufferToWav(repairedAudioBuffer);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      const namePrefix =
        activeTab === 'upload' && selectedFile
          ? selectedFile.name.replace(/\.[^/.]+$/, '')
          : 'soundcut_repaired';
      const fileName = `${namePrefix}_repaired.wav`;
      a.download = fileName;
      a.click();
      URL.revokeObjectURL(url);
      addToast('success', `已開始下載 ${fileName}`);
    } catch (err: unknown) {
      addToast('error', `下載失敗：${err instanceof Error ? err.message : '未知錯誤'}`);
    }
  };

  return (
    <div
      className="fixed inset-0 bg-black/60 z-[950] flex items-center justify-center p-4 backdrop-blur-sm animate-fade-in"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="repair-modal-title"
        className="bg-white rounded-2xl shadow-2xl w-full max-w-2xl max-h-[90vh] flex flex-col overflow-hidden animate-scale-in"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-6 py-4 border-b flex items-center justify-between gap-3 bg-gray-50/80">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-10 h-10 rounded-xl bg-primary/10 text-primary flex items-center justify-center shrink-0">
              <ShieldCheck className="w-6 h-6" />
            </div>
            <div className="min-w-0">
              <h2 id="repair-modal-title" className="text-lg sm:text-xl font-bold text-gray-800 flex flex-wrap items-center gap-2">
                音檔檢查與修復工具
                <span className="text-xs bg-emerald-100 text-emerald-800 px-2 py-0.5 rounded-full font-semibold">
                  支援 .arm/.amr/WAV/MP3
                </span>
              </h2>
              <p className="text-xs text-gray-500">檢測標頭損壞、AMR 補齊、DC 偏移、削波失真及異常長度修復</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="關閉檢查與修復視窗"
            className="w-9 h-9 rounded-full flex items-center justify-center text-gray-400 hover:text-gray-700 hover:bg-gray-200 transition-colors shrink-0"
          >
            <X size={20} />
          </button>
        </div>

        {/* Content Body */}
        <div className="p-5 sm:p-6 overflow-y-auto flex-1 flex flex-col gap-5">
          {/* Source Tabs */}
          <div className="flex bg-gray-100 p-1 rounded-xl gap-1">
            <button
              type="button"
              className={`flex-1 py-2 px-2 text-xs sm:text-sm font-medium rounded-lg transition-all flex items-center justify-center gap-1.5 ${
                activeTab === 'upload' ? 'bg-white text-primary shadow-sm font-bold' : 'text-gray-600 hover:text-gray-900'
              }`}
              onClick={() => setActiveTab('upload')}
            >
              <Upload size={15} className="shrink-0" />
              <span className="truncate">上傳本機檔案檢測</span>
            </button>
            <button
              type="button"
              className={`flex-1 py-2 px-2 text-xs sm:text-sm font-medium rounded-lg transition-all flex items-center justify-center gap-1.5 disabled:opacity-50 disabled:cursor-not-allowed ${
                activeTab === 'current' ? 'bg-white text-primary shadow-sm font-bold' : 'text-gray-600 hover:text-gray-900'
              }`}
              onClick={handleAnalyzeCurrentTrack}
              disabled={!mainTrack.buffer}
            >
              <FileAudio size={15} className="shrink-0" />
              <span className="truncate">檢查目前主音軌</span>
            </button>
          </div>

          {/* Upload Area */}
          {activeTab === 'upload' && (
            <div>
              <input
                type="file"
                ref={fileInputRef}
                onChange={handleFileChange}
                accept="audio/*,video/mp4,audio/flac,audio/m4a,audio/aac,.amr,.arm"
                className="hidden"
              />
              <div
                role="button"
                tabIndex={0}
                aria-label="點擊選擇或拖放音訊檔案進行檢測"
                className={`border-2 border-dashed rounded-xl p-6 flex flex-col items-center justify-center cursor-pointer transition-all focus:outline-none focus:ring-2 focus:ring-primary/40 ${
                  isDragging
                    ? 'border-primary bg-primary/10 ring-4 ring-primary/15 scale-[1.01]'
                    : 'border-gray-300 bg-gray-50/60 hover:bg-primary/5 hover:border-primary/40'
                }`}
                onClick={() => fileInputRef.current?.click()}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    fileInputRef.current?.click();
                  }
                }}
                onDragEnter={handleDragEnter}
                onDragOver={handleDragOver}
                onDragLeave={handleDragLeave}
                onDrop={handleDrop}
              >
                <div
                  className={`w-12 h-12 rounded-full flex items-center justify-center mb-2 transition-transform ${
                    isDragging ? 'bg-primary text-white scale-110' : 'bg-primary/10 text-primary'
                  }`}
                >
                  <Upload size={24} />
                </div>
                <div className="text-sm font-semibold text-gray-700 text-center break-all">
                  {isDragging
                    ? '放開滑鼠以開始檢測此檔案'
                    : selectedFile
                    ? selectedFile.name
                    : '點擊選擇或拖放音訊檔案至此'}
                </div>
                <div className="text-xs text-gray-500 mt-1 text-center">
                  完整支援 .arm, .amr (Adaptive Multi-Rate), WAV, MP3, AAC, M4A, FLAC, OGG
                </div>
              </div>
            </div>
          )}

          {/* Analyzing Spinner */}
          {analyzing && (
            <div className="flex items-center justify-center gap-3 py-6 text-gray-500">
              <div className="w-6 h-6 border-2 border-primary border-t-transparent rounded-full animate-spin"></div>
              <span>正在全面診斷音檔結構與訊號指標...</span>
            </div>
          )}

          {/* Diagnostics Result Card */}
          {status !== 'idle' && !analyzing && (
            <div className="flex flex-col gap-4">
              {/* Status Header Badge */}
              <div
                className={`p-4 rounded-xl border flex items-center justify-between gap-3 ${
                  status === 'healthy'
                    ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                    : status === 'warning'
                    ? 'bg-amber-50 border-amber-200 text-amber-800'
                    : 'bg-rose-50 border-rose-200 text-rose-800'
                }`}
              >
                <div className="flex items-center gap-3 min-w-0">
                  {status === 'healthy' && <CheckCircle2 className="w-6 h-6 text-emerald-600 shrink-0" />}
                  {status === 'warning' && <AlertTriangle className="w-6 h-6 text-amber-600 shrink-0" />}
                  {status === 'corrupted' && <AlertCircle className="w-6 h-6 text-rose-600 shrink-0" />}
                  <div className="min-w-0">
                    <div className="font-bold text-sm">
                      {status === 'healthy' && '音訊狀態正常 / 修復完畢'}
                      {status === 'warning' && '檢測到非標準結構或品質瑕疵'}
                      {status === 'corrupted' && '音檔標頭或容器受損'}
                    </div>
                    <div className="text-xs opacity-90 truncate">格式: {detectedFormat}</div>
                  </div>
                </div>
                <span
                  className={`text-xs px-2.5 py-1 rounded-full font-bold uppercase tracking-wider shrink-0 ${
                    status === 'healthy'
                      ? 'bg-emerald-200/60 text-emerald-900'
                      : status === 'warning'
                      ? 'bg-amber-200/60 text-amber-900'
                      : 'bg-rose-200/60 text-rose-900'
                  }`}
                >
                  {status}
                </span>
              </div>

              {/* Audio Quality Stats Dashboard */}
              {stats && (
                <div className="p-4 bg-white border border-gray-200 rounded-xl shadow-sm">
                  <div className="text-xs font-bold text-gray-600 uppercase tracking-wider mb-3 flex items-center gap-1.5">
                    <Activity size={14} className="text-primary" />
                    音質統計指標
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
                    <div className="bg-gray-50 rounded-lg p-2.5 border border-gray-100">
                      <div className="text-[11px] text-gray-500">取樣率 / 聲道</div>
                      <div className="text-sm font-bold text-gray-800 font-mono mt-0.5">
                        {formatSampleRate(stats.sampleRate)} / {stats.numberOfChannels === 1 ? '單聲道' : stats.numberOfChannels === 2 ? '立體聲' : `${stats.numberOfChannels}ch`}
                      </div>
                    </div>
                    <div className="bg-gray-50 rounded-lg p-2.5 border border-gray-100">
                      <div className="text-[11px] text-gray-500">音訊時長</div>
                      <div className="text-sm font-bold text-gray-800 font-mono mt-0.5">
                        {formatRulerTime(stats.duration, 2)}
                      </div>
                    </div>
                    <div className="bg-gray-50 rounded-lg p-2.5 border border-gray-100">
                      <div className="text-[11px] text-gray-500">最大峰值</div>
                      <div className={`text-sm font-bold font-mono mt-0.5 ${stats.peakAmplitude >= 0.999 ? 'text-rose-600' : stats.peakAmplitude < 0.25 && stats.peakAmplitude > 0 ? 'text-amber-600' : 'text-gray-800'}`}>
                        {(stats.peakAmplitude * 100).toFixed(1)}% ({formatPeakDb(stats.peakAmplitude)})
                      </div>
                    </div>
                    <div className="bg-gray-50 rounded-lg p-2.5 border border-gray-100">
                      <div className="text-[11px] text-gray-500">DC 直流偏移</div>
                      <div className={`text-sm font-bold font-mono mt-0.5 ${Math.abs(stats.dcOffset) > 0.008 ? 'text-amber-600' : 'text-emerald-700'}`}>
                        {(stats.dcOffset * 100).toFixed(2)}%
                      </div>
                    </div>
                    <div className="bg-gray-50 rounded-lg p-2.5 border border-gray-100">
                      <div className="text-[11px] text-gray-500">削波採樣點</div>
                      <div className={`text-sm font-bold font-mono mt-0.5 ${stats.clippingCount > 10 || stats.clippingPercentage > 0.02 ? 'text-rose-600' : 'text-emerald-700'}`}>
                        {stats.clippingCount.toLocaleString()} ({stats.clippingPercentage.toFixed(3)}%)
                      </div>
                    </div>
                    <div className="bg-gray-50 rounded-lg p-2.5 border border-gray-100">
                      <div className="text-[11px] text-gray-500">開頭 / 結尾靜音</div>
                      <div className={`text-sm font-bold font-mono mt-0.5 ${stats.leadingSilenceSeconds > 3 || stats.trailingSilenceSeconds > 3 ? 'text-amber-600' : 'text-gray-800'}`}>
                        {stats.leadingSilenceSeconds.toFixed(2)}s / {stats.trailingSilenceSeconds.toFixed(2)}s
                      </div>
                    </div>
                  </div>
                </div>
              )}

              {/* Issues List */}
              <div className="flex flex-col gap-2">
                <div className="text-xs font-bold text-gray-500 uppercase tracking-wider">診斷項目詳情</div>
                {issues.length === 0 ? (
                  <div className="p-4 bg-gray-50 rounded-xl text-sm text-gray-600 flex items-center gap-2">
                    <CheckCircle2 size={16} className="text-emerald-500 shrink-0" />
                    未發現損壞問題，標頭結構與取樣品質皆符合規範。
                  </div>
                ) : (
                  issues.map((issue) => (
                    <div key={issue.id} className="p-3 bg-gray-50 border border-gray-200 rounded-xl flex items-start gap-3">
                      {issue.severity === 'error' ? (
                        <AlertCircle className="w-5 h-5 text-rose-500 flex-shrink-0 mt-0.5" />
                      ) : issue.severity === 'warning' ? (
                        <AlertTriangle className="w-5 h-5 text-amber-500 flex-shrink-0 mt-0.5" />
                      ) : (
                        <CheckCircle2 className="w-5 h-5 text-blue-500 flex-shrink-0 mt-0.5" />
                      )}
                      <div className="flex-1 min-w-0">
                        <div className="text-sm font-bold text-gray-800 flex flex-wrap items-center gap-2">
                          {issue.title}
                          {issue.canAutoFix && (
                            <span className="text-[10px] bg-primary/10 text-primary px-1.5 py-0.5 rounded font-medium">
                              支援自動修復
                            </span>
                          )}
                        </div>
                        <div className="text-xs text-gray-600 mt-0.5">{issue.description}</div>
                      </div>
                    </div>
                  ))
                )}
              </div>

              {/* Repair Options */}
              <div className="p-4 bg-gray-50/80 border border-gray-200 rounded-xl flex flex-col gap-3">
                <div className="text-xs font-bold text-gray-700 flex items-center gap-2">
                  <Wrench size={14} className="text-primary" />
                  自訂修復與優化選項
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                  {activeTab === 'upload' && (
                    <label className="flex items-center gap-2 cursor-pointer text-gray-700 hover:text-black">
                      <input
                        type="checkbox"
                        checked={fixBinary}
                        onChange={(e) => setFixBinary(e.target.checked)}
                        className="rounded text-primary focus:ring-primary"
                      />
                      <span>修復標頭與容器 (WAV/AMR/MP3)</span>
                    </label>
                  )}
                  <label className="flex items-center gap-2 cursor-pointer text-gray-700 hover:text-black">
                    <input
                      type="checkbox"
                      checked={removeDcOffset}
                      onChange={(e) => setRemoveDcOffset(e.target.checked)}
                      className="rounded text-primary focus:ring-primary"
                    />
                    <span>消除直流偏移 (DC Offset)</span>
                  </label>
                  <label className="flex items-center gap-2 cursor-pointer text-gray-700 hover:text-black">
                    <input
                      type="checkbox"
                      checked={fixClipping}
                      onChange={(e) => setFixClipping(e.target.checked)}
                      className="rounded text-primary focus:ring-primary"
                    />
                    <span>抑制削波失真 (Soft Limiter)</span>
                  </label>
                  <label className="flex items-center gap-2 cursor-pointer text-gray-700 hover:text-black">
                    <input
                      type="checkbox"
                      checked={normalizePeak}
                      onChange={(e) => setNormalizePeak(e.target.checked)}
                      className="rounded text-primary focus:ring-primary"
                    />
                    <span>響度正規化 (Peak Normalize 95%)</span>
                  </label>
                  <label className="flex items-center gap-2 cursor-pointer text-gray-700 hover:text-black">
                    <input
                      type="checkbox"
                      checked={trimSilence}
                      onChange={(e) => setTrimSilence(e.target.checked)}
                      className="rounded text-primary focus:ring-primary"
                    />
                    <span>自動裁切首尾多餘靜音</span>
                  </label>
                </div>

                <button
                  type="button"
                  className="btn btn-primary w-full mt-2 flex items-center justify-center gap-2 py-2.5 font-bold shadow-sm"
                  onClick={handleExecuteRepair}
                  disabled={repairing}
                >
                  {repairing ? (
                    <>
                      <div className="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin"></div>
                      <span>正在修復音檔數據...</span>
                    </>
                  ) : (
                    <>
                      <Sparkles size={16} /> 執行音檔一鍵修復
                    </>
                  )}
                </button>
              </div>

              {/* Repair Execution Logs */}
              {repairLogs.length > 0 && (
                <div className="p-3 bg-gray-900 text-gray-200 rounded-xl text-xs font-mono flex flex-col gap-1 max-h-36 overflow-y-auto">
                  <div className="text-gray-400 font-bold mb-1 flex items-center gap-1.5">
                    <Sparkles size={12} className="text-amber-400" /> 修復記錄歷程：
                  </div>
                  {repairLogs.map((log, idx) => (
                    <div key={idx} className="flex items-start gap-1.5">
                      <span className="text-primary font-bold">✓</span>
                      <span>{log}</span>
                    </div>
                  ))}
                </div>
              )}

              {/* Action Buttons when Repaired Buffer is available */}
              {repairedAudioBuffer && (
                <div className="flex flex-col sm:flex-row gap-3 pt-2">
                  <button
                    type="button"
                    className="btn btn-primary flex-1 flex items-center justify-center gap-2 py-2.5"
                    onClick={handleLoadIntoEditor}
                  >
                    <ArrowRightCircle size={18} /> 載入至主編輯器
                  </button>
                  <button
                    type="button"
                    className="btn btn-default flex-1 flex items-center justify-center gap-2 py-2.5"
                    onClick={handleDownloadRepairedWav}
                  >
                    <Download size={18} /> 下載修復後音檔 (WAV)
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
