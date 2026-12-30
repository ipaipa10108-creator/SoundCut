import { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import { useAudioStore } from './store/useAudioStore';
import MainEditor from './components/MainEditor';
import ClipsPanel from './components/ClipsPanel';
import Header from './components/Header';
import SettingsModal from './components/SettingsModal';
import ClipEditorModal from './components/ClipEditorModal';
import FileUploader from './components/FileUploader';
import AudioRepairModal from './components/AudioRepairModal';
import ExportModal from './components/ExportModal';
import { ToastContainer } from './components/ToastContainer';

function App() {
  const {
    mainTrack,
    modalTrack,
    isLoading,
    statusMessage,
    updateMainTrack,
    settings,
    setPlaybackSpeed,
    activePlaybackNodes,
    isPlayingMixed,
    toggleMainPlayback,
    undo,
    redo,
    showClipsModal,
    setShowClipsModal,
    exportRequest,
  } = useAudioStore();

  const [showSettings, setShowSettings] = useState(false);
  const [showRepairModal, setShowRepairModal] = useState(false);

  useEffect(() => {
    const handleGlobalKeydown = (e: KeyboardEvent) => {
      const key = e.key.toLowerCase();

      // Esc 關閉開啟中的最上層彈窗
      if (key === 'escape') {
        if (exportRequest || modalTrack.editingClipId) {
          // 由 ExportModal / ClipEditorModal 自行處理
          return;
        }
        if (showSettings) {
          e.preventDefault();
          setShowSettings(false);
        } else if (showRepairModal) {
          e.preventDefault();
          setShowRepairModal(false);
        } else if (showClipsModal) {
          e.preventDefault();
          setShowClipsModal(false);
        }
        return;
      }

      // 避免在表單元素中觸發
      const target = e.target as HTMLElement | null;
      const tagName = target?.tagName;
      if (
        tagName === 'INPUT' ||
        tagName === 'TEXTAREA' ||
        tagName === 'SELECT' ||
        target?.isContentEditable
      ) {
        return;
      }

      // 有任何 Modal 開啟時暫停非 Esc 快捷鍵
      if (
        showSettings ||
        showRepairModal ||
        showClipsModal ||
        Boolean(exportRequest) ||
        Boolean(modalTrack.editingClipId)
      ) {
        return;
      }

      const s = settings.shortcuts;
      const mod = e.ctrlKey || e.metaKey;

      // Undo / Redo (同時支援 Ctrl 與 Cmd)
      if (mod && key === 'z') {
        e.preventDefault();
        if (e.shiftKey) {
          redo();
        } else {
          undo();
        }
        return;
      }
      if (mod && key === 'y') {
        e.preventDefault();
        redo();
        return;
      }

      // 單鍵快捷鍵不攔截 Ctrl/Cmd/Alt 組合鍵（保留瀏覽器縮放/複製等行為）
      if (mod || e.altKey) return;

      // Play toggle (預設 Space)
      if (s.play && key === s.play.toLowerCase()) {
        e.preventDefault();
        toggleMainPlayback();
        return;
      }

      // Toggle Clips Panel (預設 'x')
      const toggleClipsKey = (s.toggleClips || 'x').toLowerCase();
      if (key === toggleClipsKey) {
        e.preventDefault();
        setShowClipsModal(!useAudioStore.getState().showClipsModal);
        return;
      }

      // Zoom shortcuts
      if (mainTrack.buffer) {
        const duration = mainTrack.buffer.duration;
        const zoomInKey = (s.zoomIn || '+').toLowerCase();
        const zoomOutKey = (s.zoomOut || '-').toLowerCase();
        const zoomResetKey = (s.zoomReset || '0').toLowerCase();

        const isZoomIn = key === zoomInKey || (zoomInKey === '+' && key === '=');
        const isZoomOut = key === zoomOutKey;
        const isZoomReset = key === zoomResetKey;

        if (isZoomReset) {
          e.preventDefault();
          updateMainTrack({ viewStartTime: 0, viewEndTime: duration });
          return;
        }

        if (isZoomIn || isZoomOut) {
          e.preventDefault();
          const viewStart = Number.isFinite(mainTrack.viewStartTime) ? mainTrack.viewStartTime : 0;
          const viewEnd =
            Number.isFinite(mainTrack.viewEndTime) && mainTrack.viewEndTime > viewStart
              ? mainTrack.viewEndTime
              : duration;
          const currentDuration = Math.max(0.01, viewEnd - viewStart);
          const minDuration = Math.min(0.01, duration);
          const nextDuration = isZoomIn
            ? Math.max(minDuration, currentDuration / 1.5)
            : Math.min(duration, currentDuration * 1.5);

          const hasSelection = mainTrack.selectionEnd - mainTrack.selectionStart > 0.001;
          const rawCenter = hasSelection
            ? (mainTrack.selectionStart + mainTrack.selectionEnd) / 2
            : (viewStart + viewEnd) / 2;
          const center = Math.max(0, Math.min(duration, rawCenter));

          let nextStart = center - nextDuration / 2;
          let nextEnd = center + nextDuration / 2;
          if (nextStart < 0) {
            nextStart = 0;
            nextEnd = Math.min(duration, nextDuration);
          }
          if (nextEnd > duration) {
            nextEnd = duration;
            nextStart = Math.max(0, duration - nextDuration);
          }

          updateMainTrack({ viewStartTime: nextStart, viewEndTime: nextEnd });
          return;
        }
      }

      // Arrow keys (Seek when paused)
      if (activePlaybackNodes.length === 0 && !isPlayingMixed && mainTrack.buffer) {
        if (key === 'arrowleft' || key === 'arrowright') {
          e.preventDefault();
          let seekTime = mainTrack.selectionStart;
          if (key === 'arrowleft') seekTime -= settings.seekStep;
          if (key === 'arrowright') seekTime += settings.seekStep;
          seekTime = Math.max(0, Math.min(seekTime, mainTrack.buffer.duration));

          updateMainTrack({
            selectionStart: seekTime,
            selectionEnd: seekTime,
          });
          return;
        }
      }

      // Speed shortcuts
      if (s.speed1 && key === s.speed1.toLowerCase()) {
        e.preventDefault();
        setPlaybackSpeed(1.0);
        return;
      }
      if (s.speed15 && key === s.speed15.toLowerCase()) {
        e.preventDefault();
        setPlaybackSpeed(1.5);
        return;
      }
      if (s.speed2 && key === s.speed2.toLowerCase()) {
        e.preventDefault();
        setPlaybackSpeed(2.0);
      }
    };

    window.addEventListener('keydown', handleGlobalKeydown);
    return () => window.removeEventListener('keydown', handleGlobalKeydown);
  }, [
    settings,
    activePlaybackNodes.length,
    isPlayingMixed,
    mainTrack.buffer,
    mainTrack.selectionStart,
    mainTrack.selectionEnd,
    mainTrack.viewStartTime,
    mainTrack.viewEndTime,
    modalTrack.editingClipId,
    exportRequest,
    showSettings,
    showRepairModal,
    showClipsModal,
    setShowClipsModal,
    setPlaybackSpeed,
    updateMainTrack,
    toggleMainPlayback,
    undo,
    redo,
  ]);

  return (
    <div className="min-h-screen relative safe-all">
      <div className="p-3 sm:p-4 md:p-6 lg:p-8">
        {/* Background/Base layout */}
        <div className="max-w-[1200px] mx-auto flex flex-col gap-6">
          {/* Editor Panel */}
          <div className="flex flex-col bg-white p-4 sm:p-6 md:p-8 rounded-2xl shadow-sm border border-gray-100 relative transition-all duration-300 ease-in-out w-full">
            <Header
              onOpenSettings={() => setShowSettings(true)}
              onOpenRepair={() => setShowRepairModal(true)}
            />

            <div className="mt-6 sm:mt-8">
              {!mainTrack.buffer && (
                <FileUploader onOpenRepairModal={() => setShowRepairModal(true)} />
              )}

              {isLoading && (
                <div className="flex flex-col items-center justify-center my-8">
                  <div className="w-10 h-10 border-4 border-gray-100 border-t-primary rounded-full animate-spin"></div>
                  <p className="mt-4 text-gray-500 italic text-center">{statusMessage}</p>
                </div>
              )}

              {!isLoading && statusMessage && (
                <p className="text-gray-500 italic text-center mt-4 min-h-[24px] text-sm sm:text-base">{statusMessage}</p>
              )}

              {/* Main Workspace */}
              {mainTrack.buffer && (
                <div className="mt-6 flex flex-col gap-8 animate-fade-in">
                  <MainEditor onOpenRepair={() => setShowRepairModal(true)} />
                </div>
              )}
            </div>
          </div>
        </div>
      </div>

      {showClipsModal && (
        <div
          className="fixed inset-0 bg-black/60 z-[900] flex items-center justify-center p-4 backdrop-blur-sm"
          onClick={() => setShowClipsModal(false)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="片段列表"
            className="bg-white rounded-xl shadow-2xl w-full max-w-xl h-[80vh] flex flex-col p-4 sm:p-6 animate-scale-in"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between pb-2 mb-2 border-b border-gray-100 shrink-0">
              <span className="text-xs font-semibold text-gray-400 tracking-wider uppercase">片段管理</span>
              <button
                type="button"
                onClick={() => setShowClipsModal(false)}
                aria-label="關閉片段列表"
                className="w-9 h-9 rounded-full flex items-center justify-center text-gray-500 hover:text-gray-800 hover:bg-gray-100 transition-colors"
              >
                <X size={20} />
              </button>
            </div>
            <div className="flex-1 min-h-0 flex flex-col">
              <ClipsPanel />
            </div>
          </div>
        </div>
      )}

      {showSettings && <SettingsModal onClose={() => setShowSettings(false)} />}
      {showRepairModal && <AudioRepairModal onClose={() => setShowRepairModal(false)} />}
      <ClipEditorModal />
      <ExportModal />
      <ToastContainer />
    </div>
  );
}

export default App;
