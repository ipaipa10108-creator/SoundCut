import { useEffect, useState } from 'react';
import { DEFAULT_SETTINGS, useAudioStore } from '../store/useAudioStore';
import { X, Save, RotateCcw } from 'lucide-react';

export default function SettingsModal({ onClose }: { onClose: () => void }) {
  const { settings, updateSettings, addToast } = useAudioStore();
  const [localSettings, setLocalSettings] = useState(() => ({
    ...settings,
    shortcuts: { ...settings.shortcuts },
  }));

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onClose]);

  const handleChange = (key: keyof typeof settings.shortcuts, value: string) => {
    const nextKey = value.length > 0 ? value.slice(-1).toLowerCase() : '';
    setLocalSettings((prev) => ({
      ...prev,
      shortcuts: { ...prev.shortcuts, [key]: nextKey },
    }));
  };

  const handleSave = () => {
    updateSettings(localSettings);
    addToast('success', '設定已儲存！');
    onClose();
  };

  const handleReset = () => {
    if (confirm('確定要恢復預設值嗎？')) {
      const resetSettings = {
        ...DEFAULT_SETTINGS,
        shortcuts: { ...DEFAULT_SETTINGS.shortcuts },
      };
      setLocalSettings(resetSettings);
      updateSettings(resetSettings);
      addToast('info', '已恢復預設設定。');
    }
  };

  const isPlaySpace = localSettings.shortcuts.play === ' ';

  return (
    <div
      className="fixed inset-0 bg-black/60 z-[1001] flex items-center justify-center p-4 backdrop-blur-sm transition-opacity"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="settings-modal-title"
        className="bg-white rounded-xl shadow-2xl w-full max-w-2xl p-6 relative flex flex-col max-h-[90vh] animate-scale-in"
        onClick={(e) => e.stopPropagation()}
      >
        <button
          type="button"
          onClick={onClose}
          aria-label="關閉設定"
          className="absolute top-4 right-4 w-9 h-9 rounded-full flex items-center justify-center text-gray-400 hover:text-gray-800 hover:bg-gray-100 transition-colors"
        >
          <X size={22} />
        </button>
        <h3 id="settings-modal-title" className="text-xl font-bold mb-4 border-b pb-4 text-gray-800 pr-10">
          設定
        </h3>

        <div className="overflow-y-auto pr-2 scrollbar-thin flex flex-col gap-6">
          <div>
            <h4 className="font-semibold text-gray-700 mb-4 border-l-4 border-primary pl-3">快捷鍵設定</h4>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <div className="flex items-center justify-between gap-2 mb-1">
                  <label htmlFor="shortcut-play" className="text-sm text-gray-500">
                    播放 / 暫停 (預設: 空白鍵)
                  </label>
                  {isPlaySpace ? (
                    <span className="text-[11px] font-mono font-semibold bg-primary/10 text-primary px-2 py-0.5 rounded-full">
                      Space
                    </span>
                  ) : (
                    <button
                      type="button"
                      className="text-[11px] text-primary hover:underline"
                      onClick={() => handleChange('play', ' ')}
                    >
                      設為空白鍵
                    </button>
                  )}
                </div>
                <input
                  id="shortcut-play"
                  type="text"
                  className="input w-full font-mono"
                  placeholder="Space"
                  value={isPlaySpace ? '' : localSettings.shortcuts.play}
                  onChange={(e) => handleChange('play', e.target.value)}
                />
                {isPlaySpace && (
                  <p className="text-[11px] text-gray-400 mt-1">目前鍵位為空白鍵（Space），直接輸入其他字元即可替換。</p>
                )}
              </div>
              <div>
                <label htmlFor="shortcut-toggleClips" className="text-sm text-gray-500 mb-1 block">
                  開啟/關閉片段列表
                </label>
                <input
                  id="shortcut-toggleClips"
                  type="text"
                  className="input w-full font-mono"
                  value={localSettings.shortcuts.toggleClips}
                  onChange={(e) => handleChange('toggleClips', e.target.value)}
                />
              </div>
              <div>
                <label htmlFor="shortcut-preview" className="text-sm text-gray-500 mb-1 block">
                  預覽混音 / 暫停
                </label>
                <input
                  id="shortcut-preview"
                  type="text"
                  className="input w-full font-mono"
                  value={localSettings.shortcuts.preview}
                  onChange={(e) => handleChange('preview', e.target.value)}
                />
              </div>
              <div>
                <label htmlFor="shortcut-extract" className="text-sm text-gray-500 mb-1 block">
                  提取成新片段
                </label>
                <input
                  id="shortcut-extract"
                  type="text"
                  className="input w-full font-mono"
                  value={localSettings.shortcuts.extract}
                  onChange={(e) => handleChange('extract', e.target.value)}
                />
              </div>
              <div>
                <label htmlFor="shortcut-keep" className="text-sm text-gray-500 mb-1 block">
                  保留選區 (捨棄其他)
                </label>
                <input
                  id="shortcut-keep"
                  type="text"
                  className="input w-full font-mono"
                  value={localSettings.shortcuts.keep}
                  onChange={(e) => handleChange('keep', e.target.value)}
                />
              </div>
              <div>
                <label htmlFor="shortcut-amplify" className="text-sm text-gray-500 mb-1 block">
                  增強選區音量
                </label>
                <input
                  id="shortcut-amplify"
                  type="text"
                  className="input w-full font-mono"
                  value={localSettings.shortcuts.amplify}
                  onChange={(e) => handleChange('amplify', e.target.value)}
                />
              </div>
              <div>
                <label htmlFor="shortcut-cutout" className="text-sm text-gray-500 mb-1 block">
                  剪除選區
                </label>
                <input
                  id="shortcut-cutout"
                  type="text"
                  className="input w-full font-mono"
                  value={localSettings.shortcuts.cutout}
                  onChange={(e) => handleChange('cutout', e.target.value)}
                />
              </div>
            </div>
          </div>

          <div>
            <h4 className="font-semibold text-gray-700 mb-4 border-l-4 border-primary pl-3">音軌縮放快捷鍵</h4>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <label className="flex items-center justify-between bg-gray-50 p-3 rounded-lg border gap-2">
                <span className="text-sm text-gray-700">放大 (預設 + / =)</span>
                <input
                  type="text"
                  className="w-16 text-center border rounded px-2 py-1 font-mono bg-white"
                  value={localSettings.shortcuts.zoomIn}
                  onChange={(e) => handleChange('zoomIn', e.target.value)}
                />
              </label>
              <label className="flex items-center justify-between bg-gray-50 p-3 rounded-lg border gap-2">
                <span className="text-sm text-gray-700">縮小 (預設 -)</span>
                <input
                  type="text"
                  className="w-16 text-center border rounded px-2 py-1 font-mono bg-white"
                  value={localSettings.shortcuts.zoomOut}
                  onChange={(e) => handleChange('zoomOut', e.target.value)}
                />
              </label>
              <label className="flex items-center justify-between bg-gray-50 p-3 rounded-lg border gap-2">
                <span className="text-sm text-gray-700">重設檢視 (預設 0)</span>
                <input
                  type="text"
                  className="w-16 text-center border rounded px-2 py-1 font-mono bg-white"
                  value={localSettings.shortcuts.zoomReset}
                  onChange={(e) => handleChange('zoomReset', e.target.value)}
                />
              </label>
            </div>
          </div>

          <div>
            <h4 className="font-semibold text-gray-700 mb-4 border-l-4 border-primary pl-3">播放速度 (數字鍵)</h4>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <label className="flex items-center justify-between bg-gray-50 p-3 rounded-lg border">
                <span>1.0x</span>
                <input
                  type="text"
                  className="w-16 text-center border rounded px-2 py-1 font-mono bg-white"
                  value={localSettings.shortcuts.speed1}
                  onChange={(e) => handleChange('speed1', e.target.value)}
                />
              </label>
              <label className="flex items-center justify-between bg-gray-50 p-3 rounded-lg border">
                <span>1.5x</span>
                <input
                  type="text"
                  className="w-16 text-center border rounded px-2 py-1 font-mono bg-white"
                  value={localSettings.shortcuts.speed15}
                  onChange={(e) => handleChange('speed15', e.target.value)}
                />
              </label>
              <label className="flex items-center justify-between bg-gray-50 p-3 rounded-lg border">
                <span>2.0x</span>
                <input
                  type="text"
                  className="w-16 text-center border rounded px-2 py-1 font-mono bg-white"
                  value={localSettings.shortcuts.speed2}
                  onChange={(e) => handleChange('speed2', e.target.value)}
                />
              </label>
            </div>
          </div>

          <div className="mb-2">
            <h3 className="font-semibold text-gray-700 mb-3 border-b pb-2">介面與操作行為</h3>

            <div className="flex items-center justify-between gap-4 bg-gray-50 p-4 rounded-xl border border-gray-100 mb-4">
              <div>
                <p className="font-medium text-gray-700">行動裝置 Modal 模式</p>
                <p className="text-sm text-gray-500">啟用後，選取片段才會跳出操作選單，智慧尋找也會以彈出視窗呈現，適合手機小螢幕操作。</p>
              </div>
              <label className="relative inline-flex items-center cursor-pointer shrink-0">
                <input
                  type="checkbox"
                  className="sr-only peer"
                  checked={localSettings.mobileModalMode}
                  onChange={(e) => setLocalSettings((prev) => ({ ...prev, mobileModalMode: e.target.checked }))}
                />
                <div className="w-11 h-6 bg-gray-200 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-primary"></div>
              </label>
            </div>

            <div className="flex items-center justify-between gap-4 bg-gray-50 p-4 rounded-xl border border-gray-100 mb-4">
              <div>
                <p className="font-medium text-gray-700">游標懸停時顯示頻率 (Hz)</p>
                <p className="text-sm text-gray-500">啟用後，在波形上滑動時，時間下方會顯示對應的頻率數值，直觀得知聲音變化。</p>
              </div>
              <label className="relative inline-flex items-center cursor-pointer shrink-0">
                <input
                  type="checkbox"
                  className="sr-only peer"
                  checked={localSettings.showHoverHz}
                  onChange={(e) => setLocalSettings((prev) => ({ ...prev, showHoverHz: e.target.checked }))}
                />
                <div className="w-11 h-6 bg-gray-200 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-primary"></div>
              </label>
            </div>

            <div className="bg-gray-50 p-4 rounded-xl border border-gray-100">
              <label htmlFor="setting-seekStep" className="text-sm font-medium text-gray-700 mb-1 block">
                方向鍵移動微調步進 (秒)
              </label>
              <input
                id="setting-seekStep"
                type="number"
                className="input w-32"
                step={0.1}
                min={0.1}
                value={localSettings.seekStep}
                onChange={(e) =>
                  setLocalSettings((prev) => ({
                    ...prev,
                    seekStep: Math.max(0.1, parseFloat(e.target.value) || DEFAULT_SETTINGS.seekStep),
                  }))
                }
              />
            </div>
          </div>
        </div>

        <div className="flex justify-end gap-3 mt-6 pt-4 border-t">
          <button type="button" className="btn btn-warning" onClick={handleReset}>
            <RotateCcw size={18} /> 恢復預設
          </button>
          <button type="button" className="btn btn-primary px-6" onClick={handleSave}>
            <Save size={18} /> 儲存設定
          </button>
        </div>
      </div>
    </div>
  );
}
