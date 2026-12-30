import { useEffect, useMemo, useRef, useState } from 'react';
import { RotateCcw, Sliders, Check, Sparkles } from 'lucide-react';
import { useAudioStore } from '../store/useAudioStore';
import {
  EQ_PRESETS,
  applyEqToAudioBuffer,
  computeEqFrequencyResponse,
} from '../utils/audioEqualizer';
import type { EqSettings } from '../types/audio';

const MIN_FREQ = 20;
const MAX_FREQ = 20000;
const MIN_DB = -15;
const MAX_DB = 15;
const HP_MIN = 20;
const HP_MAX = 2000;
const LP_MIN = 1000;
const LP_MAX = 20000;

const FREQ_TICKS: Array<{ hz: number; label: string }> = [
  { hz: 20, label: '20' },
  { hz: 50, label: '50' },
  { hz: 100, label: '100' },
  { hz: 250, label: '250' },
  { hz: 500, label: '500' },
  { hz: 1000, label: '1k' },
  { hz: 2000, label: '2k' },
  { hz: 4000, label: '4k' },
  { hz: 8000, label: '8k' },
  { hz: 16000, label: '16k' },
  { hz: 20000, label: '20k' },
];

const DB_TICKS = [15, 10, 5, 0, -5, -10, -15];
const PRESET_KEYS = ['flat', 'vocal', 'bass', 'dehiss', 'speech', 'warm'] as const;

function hzToLogPos(hz: number, minHz: number, maxHz: number): number {
  const clamped = Math.max(minHz, Math.min(maxHz, hz));
  return Math.log(clamped / minHz) / Math.log(maxHz / minHz);
}

function logPosToHz(pos: number, minHz: number, maxHz: number): number {
  const clamped = Math.max(0, Math.min(1, pos));
  return minHz * Math.pow(maxHz / minHz, clamped);
}

function formatHz(hz: number): string {
  if (hz >= 1000) {
    const khz = hz / 1000;
    return `${khz >= 10 ? Math.round(khz) : khz.toFixed(1)} kHz`;
  }
  return `${Math.round(hz)} Hz`;
}

function formatDb(gain: number): string {
  if (Math.abs(gain) < 0.05) return '0.0 dB';
  return `${gain > 0 ? '+' : ''}${gain.toFixed(1)} dB`;
}

export default function EqualizerPanel() {
  const {
    eqSettings,
    updateEqSettings,
    resetEqSettings,
    mainTrack,
    audioContext,
    pushHistory,
    updateMainTrack,
    addToast,
    setLoading,
  } = useAudioStore();

  const canvasContainerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [isApplying, setIsApplying] = useState(false);

  const isSelectionActive =
    mainTrack.buffer !== null && mainTrack.selectionEnd - mainTrack.selectionStart > 0.001;

  const activePresetInfo = EQ_PRESETS[eqSettings.preset];

  const sampleRate = mainTrack.buffer?.sampleRate ?? audioContext?.sampleRate ?? 48000;

  // Precompute log-spaced frequencies for response curve
  const freqSamples = useMemo(() => {
    const count = 240;
    const arr = new Float32Array(count);
    for (let i = 0; i < count; i++) {
      arr[i] = logPosToHz(i / (count - 1), MIN_FREQ, MAX_FREQ);
    }
    return arr;
  }, []);

  // Draw frequency response curve on HiDPI canvas
  useEffect(() => {
    const container = canvasContainerRef.current;
    const canvas = canvasRef.current;
    if (!container || !canvas) return;

    const drawCurve = (cssWidth: number, cssHeight: number) => {
      if (cssWidth <= 0 || cssHeight <= 0) return;
      const dpr = Math.max(1, window.devicePixelRatio || 1);
      const targetW = Math.round(cssWidth * dpr);
      const targetH = Math.round(cssHeight * dpr);
      if (canvas.width !== targetW) canvas.width = targetW;
      if (canvas.height !== targetH) canvas.height = targetH;

      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, cssWidth, cssHeight);

      const padLeft = 34;
      const padRight = 14;
      const padTop = 10;
      const padBottom = 22;
      const plotW = Math.max(10, cssWidth - padLeft - padRight);
      const plotH = Math.max(10, cssHeight - padTop - padBottom);

      const xForFreq = (hz: number) => padLeft + hzToLogPos(hz, MIN_FREQ, MAX_FREQ) * plotW;
      const yForDb = (db: number) => {
        const clamped = Math.max(MIN_DB, Math.min(MAX_DB, db));
        return padTop + ((MAX_DB - clamped) / (MAX_DB - MIN_DB)) * plotH;
      };

      // Background
      ctx.fillStyle = '#f8fafc';
      ctx.fillRect(padLeft, padTop, plotW, plotH);

      // Horizontal dB grid lines
      ctx.font = '10px system-ui, -apple-system, sans-serif';
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';

      DB_TICKS.forEach((db) => {
        const y = Math.round(yForDb(db)) + 0.5;
        ctx.beginPath();
        ctx.strokeStyle = db === 0 ? '#94a3b8' : '#e2e8f0';
        ctx.lineWidth = db === 0 ? 1.25 : 1;
        ctx.moveTo(padLeft, y);
        ctx.lineTo(padLeft + plotW, y);
        ctx.stroke();

        ctx.fillStyle = db === 0 ? '#475569' : '#94a3b8';
        ctx.fillText(db > 0 ? `+${db}` : `${db}`, padLeft - 6, y);
      });

      // Vertical frequency grid lines
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      FREQ_TICKS.forEach((tick) => {
        const x = Math.round(xForFreq(tick.hz)) + 0.5;
        ctx.beginPath();
        ctx.strokeStyle = '#e2e8f0';
        ctx.lineWidth = 1;
        ctx.moveTo(x, padTop);
        ctx.lineTo(x, padTop + plotH);
        ctx.stroke();

        if (plotW > 300 || [20, 100, 500, 1000, 4000, 16000].includes(tick.hz)) {
          ctx.fillStyle = '#64748b';
          ctx.fillText(tick.label, x, padTop + plotH + 5);
        }
      });

      // Preview curve (even if bypass, draw subtle dashed shape so user sees configured EQ)
      const previewEq: EqSettings = { ...eqSettings, enabled: true };
      const previewDb = computeEqFrequencyResponse(previewEq, freqSamples, sampleRate);
      const zeroY = yForDb(0);

      ctx.save();
      ctx.beginPath();
      ctx.rect(padLeft, padTop, plotW, plotH);
      ctx.clip();

      if (eqSettings.enabled) {
        // Fill area between curve and 0 dB
        ctx.beginPath();
        ctx.moveTo(xForFreq(freqSamples[0]), zeroY);
        for (let i = 0; i < freqSamples.length; i++) {
          ctx.lineTo(xForFreq(freqSamples[i]), yForDb(previewDb[i]));
        }
        ctx.lineTo(xForFreq(freqSamples[freqSamples.length - 1]), zeroY);
        ctx.closePath();

        const grad = ctx.createLinearGradient(0, padTop, 0, padTop + plotH);
        grad.addColorStop(0, 'rgba(26, 115, 232, 0.28)');
        grad.addColorStop(0.5, 'rgba(26, 115, 232, 0.08)');
        grad.addColorStop(1, 'rgba(26, 115, 232, 0.22)');
        ctx.fillStyle = grad;
        ctx.fill();

        // Active response line
        ctx.beginPath();
        for (let i = 0; i < freqSamples.length; i++) {
          const x = xForFreq(freqSamples[i]);
          const y = yForDb(previewDb[i]);
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.strokeStyle = '#1a73e8';
        ctx.lineWidth = 2.5;
        ctx.lineJoin = 'round';
        ctx.stroke();

        // Band marker dots
        eqSettings.bands.forEach((band) => {
          const bandX = xForFreq(band.frequency);
          const singleBandResp = computeEqFrequencyResponse(previewEq, new Float32Array([band.frequency]), sampleRate);
          const bandY = yForDb(singleBandResp[0]);
          ctx.beginPath();
          ctx.arc(bandX, bandY, 4, 0, Math.PI * 2);
          ctx.fillStyle = '#ffffff';
          ctx.fill();
          ctx.lineWidth = 2;
          ctx.strokeStyle = '#1a73e8';
          ctx.stroke();
        });
      } else {
        // Dashed preview of configured curve
        ctx.setLineDash([4, 4]);
        ctx.beginPath();
        for (let i = 0; i < freqSamples.length; i++) {
          const x = xForFreq(freqSamples[i]);
          const y = yForDb(previewDb[i]);
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.strokeStyle = 'rgba(100, 116, 139, 0.55)';
        ctx.lineWidth = 1.75;
        ctx.stroke();
        ctx.setLineDash([]);
      }

      // Highlight High-Pass / Low-Pass cutoff vertical markers when active
      if (eqSettings.highPassHz > HP_MIN) {
        const hpX = xForFreq(eqSettings.highPassHz);
        ctx.beginPath();
        ctx.setLineDash([3, 3]);
        ctx.strokeStyle = eqSettings.enabled ? '#f97316' : 'rgba(249, 115, 22, 0.45)';
        ctx.lineWidth = 1.25;
        ctx.moveTo(hpX, padTop);
        ctx.lineTo(hpX, padTop + plotH);
        ctx.stroke();
        ctx.setLineDash([]);
      }

      if (eqSettings.lowPassHz < LP_MAX) {
        const lpX = xForFreq(eqSettings.lowPassHz);
        ctx.beginPath();
        ctx.setLineDash([3, 3]);
        ctx.strokeStyle = eqSettings.enabled ? '#10b981' : 'rgba(16, 185, 129, 0.45)';
        ctx.lineWidth = 1.25;
        ctx.moveTo(lpX, padTop);
        ctx.lineTo(lpX, padTop + plotH);
        ctx.stroke();
        ctx.setLineDash([]);
      }

      ctx.restore();

      // Plot frame border
      ctx.strokeStyle = '#cbd5e1';
      ctx.lineWidth = 1;
      ctx.strokeRect(padLeft + 0.5, padTop + 0.5, plotW - 1, plotH - 1);
    };

    const rect = container.getBoundingClientRect();
    drawCurve(rect.width, rect.height);

    const observer = new ResizeObserver((entries) => {
      for (const entry of entries) {
        drawCurve(entry.contentRect.width, entry.contentRect.height);
      }
    });
    observer.observe(container);

    return () => observer.disconnect();
  }, [eqSettings, freqSamples, sampleRate]);

  const handlePresetClick = (presetKey: string) => {
    const preset = EQ_PRESETS[presetKey];
    if (!preset) return;
    const updatedBands = eqSettings.bands.map((band, idx) => ({
      ...band,
      gain: preset.gains[idx] ?? 0,
    }));
    updateEqSettings({
      enabled: presetKey === 'flat' ? eqSettings.enabled : true,
      preset: presetKey,
      bands: updatedBands,
      highPassHz: preset.highPassHz,
      lowPassHz: preset.lowPassHz,
    });
  };

  const handleBandGainChange = (bandId: string, gain: number) => {
    const updatedBands = eqSettings.bands.map((band) =>
      band.id === bandId ? { ...band, gain } : band
    );
    updateEqSettings({ preset: 'custom', bands: updatedBands });
  };

  const handleHighPassChange = (sliderPos: number) => {
    const rawHz = logPosToHz(sliderPos, HP_MIN, HP_MAX);
    const hz = rawHz <= HP_MIN + 1 ? HP_MIN : Math.round(rawHz);
    updateEqSettings({ preset: 'custom', highPassHz: hz });
  };

  const handleLowPassChange = (sliderPos: number) => {
    const rawHz = logPosToHz(sliderPos, LP_MIN, LP_MAX);
    const hz = rawHz >= LP_MAX - 50 ? LP_MAX : Math.round(rawHz);
    updateEqSettings({ preset: 'custom', lowPassHz: hz });
  };

  const handleApplyEq = async (scope: 'selection' | 'full') => {
    if (!audioContext || !mainTrack.buffer || isApplying) return;
    if (scope === 'selection' && !isSelectionActive) {
      addToast('warning', '請先選取有效範圍。');
      return;
    }

    setIsApplying(true);
    const label = scope === 'selection' ? '選取範圍' : '整個音軌';
    setLoading(true, `正在將 EQ 套用至${label}...`);

    try {
      const targetBuffer = mainTrack.buffer;
      pushHistory(targetBuffer);

      const range =
        scope === 'selection'
          ? { start: mainTrack.selectionStart, end: mainTrack.selectionEnd }
          : undefined;

      const newBuffer = await applyEqToAudioBuffer(
        audioContext,
        targetBuffer,
        { ...eqSettings, enabled: true },
        range
      );

      updateMainTrack({
        buffer: newBuffer,
        selectionStart: Math.min(mainTrack.selectionStart, newBuffer.duration),
        selectionEnd: Math.min(mainTrack.selectionEnd, newBuffer.duration),
        viewStartTime: Math.min(mainTrack.viewStartTime, newBuffer.duration),
        viewEndTime: Math.min(mainTrack.viewEndTime, newBuffer.duration),
      });

      const wasLiveEnabled = eqSettings.enabled;
      if (wasLiveEnabled) {
        updateEqSettings({ enabled: false });
      }

      setLoading(false, `已將 EQ 套用至${label}！`);
      addToast(
        'success',
        wasLiveEnabled
          ? `已永久套用 EQ 至${label}（已自動關閉即時試聽以避免重複套用）。`
          : `已永久套用 EQ 至${label}！`
      );
    } catch (error) {
      console.error(error);
      setLoading(false, '套用 EQ 失敗。');
      addToast('error', error instanceof Error ? `套用 EQ 失敗：${error.message}` : '套用 EQ 時發生錯誤。');
    } finally {
      setIsApplying(false);
    }
  };

  return (
    <div className="bg-white border border-gray-200 rounded-xl shadow-sm p-4 sm:p-5 space-y-4 animate-fade-in">
      {/* Top Bar: Title + Live Preview Toggle + Reset */}
      <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-gray-100">
        <div className="flex items-center gap-2.5">
          <div className="w-8 h-8 rounded-lg bg-primary-light text-primary flex items-center justify-center">
            <Sliders size={18} />
          </div>
          <div>
            <h3 className="font-bold text-sm text-gray-800 flex items-center gap-2">
              音頻段調整（5 段等化器 + 濾波器）
              {eqSettings.enabled && (
                <span className="inline-flex items-center gap-1 text-[11px] font-medium px-2 py-0.5 rounded-full bg-secondary-light text-secondary-dark">
                  <span className="w-1.5 h-1.5 rounded-full bg-secondary animate-pulse" />
                  即時試聽中
                </span>
              )}
            </h3>
            <p className="text-xs text-gray-500">
              {eqSettings.enabled
                ? '播放時即時經由 Biquad 濾波鏈輸出（變更後重新播放立即生效）'
                : '開啟「即時試聽」即可無損試聽 EQ 效果，滿意後再永久套用'}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <button
            type="button"
            onClick={() => updateEqSettings({ enabled: !eqSettings.enabled })}
            className={`btn !py-1.5 !px-3 text-xs sm:text-sm ${
              eqSettings.enabled
                ? 'bg-secondary text-white border-transparent hover:bg-secondary-dark'
                : 'btn-default'
            }`}
            aria-pressed={eqSettings.enabled}
          >
            <span
              className={`w-2.5 h-2.5 rounded-full ${
                eqSettings.enabled ? 'bg-white' : 'bg-gray-300'
              }`}
            />
            即時試聽 {eqSettings.enabled ? '開啟' : '關閉'}
          </button>

          <button
            type="button"
            className="btn btn-default !py-1.5 !px-3 text-xs sm:text-sm"
            onClick={resetEqSettings}
            title="將所有頻段與濾波器重設回預設值"
          >
            <RotateCcw size={14} /> 重設 EQ
          </button>
        </div>
      </div>

      {/* Presets */}
      <div className="space-y-2">
        <div className="flex flex-wrap gap-1.5">
          {PRESET_KEYS.map((key) => {
            const preset = EQ_PRESETS[key];
            if (!preset) return null;
            const isActive = eqSettings.preset === key;
            return (
              <button
                key={key}
                type="button"
                onClick={() => handlePresetClick(key)}
                className={`px-3 py-1.5 rounded-lg text-xs font-medium border transition-colors ${
                  isActive
                    ? 'bg-primary text-white border-primary shadow-sm'
                    : 'bg-gray-50 text-gray-700 border-gray-200 hover:bg-gray-100'
                }`}
              >
                {preset.name}
              </button>
            );
          })}
          {eqSettings.preset === 'custom' && (
            <span className="px-3 py-1.5 rounded-lg text-xs font-medium border bg-amber-50 text-amber-700 border-amber-200 inline-flex items-center gap-1">
              <Sparkles size={12} /> 自訂設定
            </span>
          )}
        </div>
        <p className="text-xs text-gray-500 min-h-[16px]">
          {activePresetInfo
            ? `預設說明：${activePresetInfo.description}`
            : '目前為自訂 EQ 曲線，可雙擊任一頻段標籤快速歸零。'}
        </p>
      </div>

      {/* Live Frequency Response Canvas */}
      <div
        ref={canvasContainerRef}
        className="w-full h-36 sm:h-44 rounded-lg border border-gray-200 bg-slate-50 overflow-hidden relative"
      >
        <canvas ref={canvasRef} className="block w-full h-full" />
        {!eqSettings.enabled && (
          <div className="absolute top-2 right-3 text-[10px] font-medium px-2 py-0.5 rounded bg-gray-200/80 text-gray-600 pointer-events-none">
            虛線為預覽曲線（未啟用）
          </div>
        )}
      </div>

      {/* Sliders Area: 5-Band EQ + HP/LP Filters */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-stretch">
        {/* 5-Band Graphic EQ */}
        <div className="lg:col-span-8 bg-gray-50 rounded-xl border border-gray-100 p-3 sm:p-4">
          <div className="text-xs font-semibold text-gray-600 mb-3 flex items-center justify-between">
            <span>5 段圖形等化器（-12 dB ～ +12 dB）</span>
            <span className="text-[11px] font-normal text-gray-400">雙擊頻段可歸零</span>
          </div>
          <div className="grid grid-cols-5 gap-1 sm:gap-3 items-end">
            {eqSettings.bands.map((band) => (
              <div
                key={band.id}
                className="flex flex-col items-center gap-2 select-none"
                onDoubleClick={() => handleBandGainChange(band.id, 0)}
              >
                <span
                  className={`text-[11px] sm:text-xs font-mono font-semibold tabular-nums ${
                    Math.abs(band.gain) < 0.05
                      ? 'text-gray-400'
                      : band.gain > 0
                        ? 'text-primary'
                        : 'text-orange-600'
                  }`}
                >
                  {formatDb(band.gain)}
                </span>
                <div className="h-[148px] flex items-center justify-center w-full">
                  <input
                    type="range"
                    min={-12}
                    max={12}
                    step={0.5}
                    value={band.gain}
                    onChange={(e) => handleBandGainChange(band.id, parseFloat(e.target.value))}
                    className="eq-slider-vertical"
                    aria-label={`${band.label} 增益`}
                  />
                </div>
                <button
                  type="button"
                  onClick={() => handleBandGainChange(band.id, 0)}
                  className="text-[11px] sm:text-xs font-semibold text-gray-700 hover:text-primary px-1.5 py-0.5 rounded hover:bg-white transition-colors"
                  title={`點擊重設 ${band.label} 至 0 dB`}
                >
                  {band.label}
                </button>
              </div>
            ))}
          </div>
        </div>

        {/* High-Pass & Low-Pass Filters */}
        <div className="lg:col-span-4 bg-gray-50 rounded-xl border border-gray-100 p-3 sm:p-4 flex flex-col justify-between gap-4">
          <div className="space-y-4">
            <div className="text-xs font-semibold text-gray-600">高低通濾波器</div>

            {/* High-Pass Filter */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-xs">
                <label htmlFor="eq-hp-slider" className="font-medium text-gray-700 flex items-center gap-1.5">
                  <span className="w-2 h-2 rounded-full bg-orange-500" />
                  高通 (High-Pass)
                </label>
                <span className="font-mono text-xs font-semibold text-gray-700">
                  {eqSettings.highPassHz <= HP_MIN ? '關閉' : formatHz(eqSettings.highPassHz)}
                </span>
              </div>
              <input
                id="eq-hp-slider"
                type="range"
                min={0}
                max={1}
                step={0.005}
                value={hzToLogPos(eqSettings.highPassHz, HP_MIN, HP_MAX)}
                onChange={(e) => handleHighPassChange(parseFloat(e.target.value))}
                className="w-full"
              />
              <div className="flex justify-between text-[10px] text-gray-400 font-mono">
                <span>關閉 (20Hz)</span>
                <span>2kHz</span>
              </div>
              <p className="text-[11px] text-gray-400">濾除低頻轟鳴、風切聲與麥克風碰觸聲</p>
            </div>

            {/* Low-Pass Filter */}
            <div className="space-y-1.5 pt-2 border-t border-gray-200/70">
              <div className="flex items-center justify-between text-xs">
                <label htmlFor="eq-lp-slider" className="font-medium text-gray-700 flex items-center gap-1.5">
                  <span className="w-2 h-2 rounded-full bg-emerald-500" />
                  低通 (Low-Pass)
                </label>
                <span className="font-mono text-xs font-semibold text-gray-700">
                  {eqSettings.lowPassHz >= LP_MAX ? '關閉' : formatHz(eqSettings.lowPassHz)}
                </span>
              </div>
              <input
                id="eq-lp-slider"
                type="range"
                min={0}
                max={1}
                step={0.005}
                value={hzToLogPos(eqSettings.lowPassHz, LP_MIN, LP_MAX)}
                onChange={(e) => handleLowPassChange(parseFloat(e.target.value))}
                className="w-full"
              />
              <div className="flex justify-between text-[10px] text-gray-400 font-mono">
                <span>1kHz</span>
                <span>關閉 (20kHz)</span>
              </div>
              <p className="text-[11px] text-gray-400">柔和高頻嘶聲與尖銳電流底噪</p>
            </div>
          </div>

          {/* Permanent Apply Actions */}
          <div className="flex flex-col sm:flex-row lg:flex-col gap-2 pt-3 border-t border-gray-200/70">
            <button
              type="button"
              className="btn btn-primary !py-2 text-xs sm:text-sm w-full"
              disabled={!isSelectionActive || !audioContext || isApplying}
              onClick={() => handleApplyEq('selection')}
            >
              <Check size={15} />
              套用至選區
            </button>
            <button
              type="button"
              className="btn btn-secondary !py-2 text-xs sm:text-sm w-full"
              disabled={!mainTrack.buffer || !audioContext || isApplying}
              onClick={() => handleApplyEq('full')}
            >
              <Check size={15} />
              套用至整軌
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
