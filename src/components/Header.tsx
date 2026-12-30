import { useRef } from 'react';
import { Settings, Layers, ShieldCheck, FolderOpen, FileAudio, Clock, Activity, Volume2 } from 'lucide-react';
import { useAudioStore } from '../store/useAudioStore';
import { autoDecodeWithRepair } from '../utils/audioDiagnostics';
import { formatRulerTime } from '../utils/waveformDraw';

interface HeaderProps {
  onOpenSettings: () => void;
  onOpenRepair: () => void;
}

function formatSampleRate(sampleRate: number): string {
  const khz = sampleRate / 1000;
  const formatted = Number.isInteger(khz) ? String(khz) : String(parseFloat(khz.toFixed(2)));
  return `${formatted} kHz`;
}

function formatChannels(channels: number): string {
  if (channels === 1) return '單聲道';
  if (channels === 2) return '立體聲';
  return `${channels} 聲道`;
}

export default function Header({ onOpenSettings, onOpenRepair }: HeaderProps) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const {
    mainTrack,
    originalFileName,
    clips,
    isLoading,
    setShowClipsModal,
    initAudioContext,
    resetApp,
    setOriginalFileName,
    setLoading,
    updateMainTrack,
    addToast,
  } = useAudioStore();

  const handleOpenNewFile = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;

    initAudioContext();
    const ctx = useAudioStore.getState().audioContext;
    if (!ctx) {
      addToast('error', '無法初始化音訊引擎，請確認瀏覽器支援 Web Audio API。');
      return;
    }

    if (ctx.state === 'suspended') {
      await ctx.resume().catch(() => {});
    }

    resetApp();
    setOriginalFileName(file.name);
    setLoading(true, `正在讀取檔案 (${file.name})...`);

    if (file.size > 300 * 1024 * 1024) {
      addToast('warning', '警告：檔案超過 300MB，瀏覽器記憶體可能不足。');
    }

    try {
      const arrayBuffer = await file.arrayBuffer();
      setLoading(true, '正在分析並解碼音訊...');

      const { audioBuffer, report } = await autoDecodeWithRepair(arrayBuffer, file.name, ctx);

      updateMainTrack({
        buffer: audioBuffer,
        viewStartTime: 0,
        viewEndTime: audioBuffer.duration,
        selectionStart: 0,
        selectionEnd: audioBuffer.duration,
      });

      const hasRepairs = report.repairLogs.length > 0;
      const successMsg = hasRepairs
        ? `已載入「${file.name}」（${report.repairLogs.join('；')}）`
        : `已載入「${file.name}」！`;

      setLoading(false, successMsg);
      addToast('success', successMsg);
    } catch (error: unknown) {
      const detail = error instanceof Error ? error.message : '';
      const errMsg = `錯誤：無法解碼此檔案。${detail}`;
      setLoading(false, errMsg);
      addToast('error', errMsg);
      console.error('解碼錯誤:', error);
    }
  };

  const buffer = mainTrack.buffer;

  return (
    <header className="flex flex-col gap-3">
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div className="min-w-0">
          <h1 className="text-2xl sm:text-3xl font-bold text-primary flex items-center gap-3 justify-center md:justify-start">
            <div className="w-10 h-10 bg-primary/10 rounded-full flex items-center justify-center text-primary shrink-0">
              <svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <circle cx="6" cy="6" r="3"></circle>
                <circle cx="6" cy="18" r="3"></circle>
                <line x1="20" y1="4" x2="8.12" y2="15.88"></line>
                <line x1="14.47" y1="14.48" x2="20" y2="20"></line>
                <line x1="8.12" y1="8.12" x2="12" y2="12"></line>
              </svg>
            </div>
            SoundCut
          </h1>
          <p className="text-gray-500 text-sm sm:text-base mt-1.5 text-center md:text-left">
            分析、編輯、剪輯、修復、匯出，您的專業音訊處理中心。
          </p>
        </div>

        <div className="flex flex-wrap justify-center md:justify-end items-center gap-2 shrink-0">
          <input
            type="file"
            ref={fileInputRef}
            onChange={handleOpenNewFile}
            accept="audio/*,video/mp4,audio/flac,audio/m4a,audio/aac,.amr,.arm"
            className="hidden"
          />
          <button
            type="button"
            className="btn btn-default text-sm px-3 py-2 flex items-center gap-1.5 hover:border-primary/40 hover:text-primary transition-colors"
            onClick={() => fileInputRef.current?.click()}
            disabled={isLoading}
            title="開啟新的音訊檔案並取代目前工作區"
          >
            <FolderOpen className="w-4 h-4 text-primary" />
            <span>開啟新檔</span>
          </button>

          <button
            type="button"
            className="btn btn-default text-sm px-3 py-2 flex items-center gap-1.5 hover:border-primary/40 hover:text-primary transition-colors"
            onClick={onOpenRepair}
            title="音檔檢查與修復工具 (支援 .arm/.amr/WAV/MP3 診斷與修復)"
          >
            <ShieldCheck className="w-4 h-4 text-emerald-600" />
            <span>檢查修復</span>
          </button>

          <button
            type="button"
            className="btn btn-default text-sm px-3 py-2 flex items-center gap-1.5"
            onClick={() => setShowClipsModal(true)}
            title="開啟片段列表"
          >
            <Layers className="w-4 h-4" />
            <span>片段列表</span>
            {clips.length > 0 && (
              <span className="bg-primary/10 text-primary px-1.5 py-0.5 rounded-full text-xs font-bold font-mono leading-none">
                {clips.length}
              </span>
            )}
          </button>

          <button
            type="button"
            className="btn btn-default w-10 h-10 flex items-center justify-center p-0 rounded-full hover:bg-gray-100"
            onClick={onOpenSettings}
            title="設定"
            aria-label="設定"
          >
            <Settings className="w-5 h-5 text-gray-600" />
          </button>
        </div>
      </div>

      {buffer && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-3.5 py-2 rounded-xl bg-gray-50 border border-gray-200/80 text-xs sm:text-sm text-gray-700 min-w-0">
          <div className="flex items-center gap-1.5 min-w-0 max-w-full flex-1 basis-40">
            <FileAudio className="w-4 h-4 text-primary shrink-0" />
            <span className="font-semibold text-gray-800 truncate" title={originalFileName || '未命名音訊'}>
              {originalFileName || '未命名音訊'}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-gray-600 shrink-0">
            <span className="inline-flex items-center gap-1 font-mono bg-white border border-gray-200 px-2 py-0.5 rounded-md">
              <Clock className="w-3.5 h-3.5 text-gray-400" />
              {formatRulerTime(buffer.duration, 1)}
            </span>
            <span className="inline-flex items-center gap-1 font-mono bg-white border border-gray-200 px-2 py-0.5 rounded-md">
              <Activity className="w-3.5 h-3.5 text-gray-400" />
              {formatSampleRate(buffer.sampleRate)}
            </span>
            <span className="inline-flex items-center gap-1 bg-white border border-gray-200 px-2 py-0.5 rounded-md">
              <Volume2 className="w-3.5 h-3.5 text-gray-400" />
              {formatChannels(buffer.numberOfChannels)}
            </span>
          </div>
        </div>
      )}
    </header>
  );
}
