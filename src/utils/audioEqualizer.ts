import type { EqBand, EqSettings } from '../types/audio';

const clamp = (value: number, min: number, max: number): number =>
  Math.max(min, Math.min(max, value));

export const DEFAULT_EQ_SETTINGS: EqSettings = {
  enabled: false,
  preset: 'flat',
  highPassHz: 20,
  lowPassHz: 20000,
  bands: [
    { id: 'b60', label: '60Hz', frequency: 60, type: 'lowshelf', gain: 0, q: 0.7 },
    { id: 'b250', label: '250Hz', frequency: 250, type: 'peaking', gain: 0, q: 1.0 },
    { id: 'b1k', label: '1kHz', frequency: 1000, type: 'peaking', gain: 0, q: 1.0 },
    { id: 'b4k', label: '4kHz', frequency: 4000, type: 'peaking', gain: 0, q: 1.0 },
    { id: 'b12k', label: '12kHz', frequency: 12000, type: 'highshelf', gain: 0, q: 0.7 },
  ],
};

export const EQ_PRESETS: Record<
  string,
  { name: string; description: string; gains: number[]; highPassHz: number; lowPassHz: number }
> = {
  flat: {
    name: '平坦預設',
    description: '維持原始音色，不做任何頻率增益調整',
    gains: [0, 0, 0, 0, 0],
    highPassHz: 20,
    lowPassHz: 20000,
  },
  vocal: {
    name: '人聲清晰',
    description: '適度高通去除低頻轟鳴、壓低 250Hz 混濁感並提升 1k/4k 人聲清晰度',
    gains: [-2, -3, 3, 4, 1],
    highPassHz: 80,
    lowPassHz: 20000,
  },
  bass: {
    name: '低音強化',
    description: '提升 60Hz 與 250Hz 低頻厚度與存在感',
    gains: [6, 3, 0, -1, 0],
    highPassHz: 20,
    lowPassHz: 20000,
  },
  dehiss: {
    name: '高頻降噪',
    description: '以 6.5kHz 低通與壓低 12kHz 有效降低嘶聲與高頻底噪',
    gains: [0, 0, 0, -2, -8],
    highPassHz: 20,
    lowPassHz: 6500,
  },
  speech: {
    name: '語音 / AMR 強化',
    description: '收斂通話頻寬 (120Hz–8kHz) 並突出 1k/4k 語音辨識關鍵頻段',
    gains: [-4, -1, 4, 5, -3],
    highPassHz: 120,
    lowPassHz: 8000,
  },
  warm: {
    name: '溫暖音色',
    description: '提升 60/250Hz 低中頻圓潤度，柔和壓低 4k/12k 尖銳高頻',
    gains: [3, 2.5, 0, -2, -4],
    highPassHz: 20,
    lowPassHz: 16000,
  },
};

export interface BiquadCoefficients {
  b0: number;
  b1: number;
  b2: number;
  a1: number;
  a2: number;
}

/**
 * 依據 RBJ Audio EQ Cookbook 計算正規化雙二階濾波器係數
 */
export function computeBiquadCoefficients(
  type: BiquadFilterType,
  frequency: number,
  sampleRate: number,
  q: number,
  gainDb: number = 0
): BiquadCoefficients {
  const safeFs = Math.max(1000, sampleRate);
  const safeFreq = clamp(frequency, 1, safeFs * 0.499);
  const safeQ = Math.max(0.001, q);

  const w0 = (2 * Math.PI * safeFreq) / safeFs;
  const cosw0 = Math.cos(w0);
  const sinw0 = Math.sin(w0);
  const alpha = sinw0 / (2 * safeQ);
  const A = Math.pow(10, gainDb / 40);

  let b0 = 1;
  let b1 = 0;
  let b2 = 0;
  let a0 = 1;
  let a1 = 0;
  let a2 = 0;

  switch (type) {
    case 'lowpass':
      b0 = (1 - cosw0) / 2;
      b1 = 1 - cosw0;
      b2 = (1 - cosw0) / 2;
      a0 = 1 + alpha;
      a1 = -2 * cosw0;
      a2 = 1 - alpha;
      break;
    case 'highpass':
      b0 = (1 + cosw0) / 2;
      b1 = -(1 + cosw0);
      b2 = (1 + cosw0) / 2;
      a0 = 1 + alpha;
      a1 = -2 * cosw0;
      a2 = 1 - alpha;
      break;
    case 'bandpass':
      b0 = alpha;
      b1 = 0;
      b2 = -alpha;
      a0 = 1 + alpha;
      a1 = -2 * cosw0;
      a2 = 1 - alpha;
      break;
    case 'notch':
      b0 = 1;
      b1 = -2 * cosw0;
      b2 = 1;
      a0 = 1 + alpha;
      a1 = -2 * cosw0;
      a2 = 1 - alpha;
      break;
    case 'allpass':
      b0 = 1 - alpha;
      b1 = -2 * cosw0;
      b2 = 1 + alpha;
      a0 = 1 + alpha;
      a1 = -2 * cosw0;
      a2 = 1 - alpha;
      break;
    case 'peaking':
      b0 = 1 + alpha * A;
      b1 = -2 * cosw0;
      b2 = 1 - alpha * A;
      a0 = 1 + alpha / A;
      a1 = -2 * cosw0;
      a2 = 1 - alpha / A;
      break;
    case 'lowshelf': {
      const twoSqrtAAlpha = 2 * Math.sqrt(A) * alpha;
      b0 = A * (A + 1 - (A - 1) * cosw0 + twoSqrtAAlpha);
      b1 = 2 * A * (A - 1 - (A + 1) * cosw0);
      b2 = A * (A + 1 - (A - 1) * cosw0 - twoSqrtAAlpha);
      a0 = A + 1 + (A - 1) * cosw0 + twoSqrtAAlpha;
      a1 = -2 * (A - 1 + (A + 1) * cosw0);
      a2 = A + 1 + (A - 1) * cosw0 - twoSqrtAAlpha;
      break;
    }
    case 'highshelf': {
      const twoSqrtAAlpha = 2 * Math.sqrt(A) * alpha;
      b0 = A * (A + 1 + (A - 1) * cosw0 + twoSqrtAAlpha);
      b1 = -2 * A * (A - 1 + (A + 1) * cosw0);
      b2 = A * (A + 1 + (A - 1) * cosw0 - twoSqrtAAlpha);
      a0 = A + 1 - (A - 1) * cosw0 + twoSqrtAAlpha;
      a1 = 2 * (A - 1 - (A + 1) * cosw0);
      a2 = A + 1 - (A - 1) * cosw0 - twoSqrtAAlpha;
      break;
    }
  }

  const invA0 = Math.abs(a0) > 1e-12 ? 1 / a0 : 1;
  return {
    b0: b0 * invA0,
    b1: b1 * invA0,
    b2: b2 * invA0,
    a1: a1 * invA0,
    a2: a2 * invA0,
  };
}

/**
 * 依序串聯 HighPass -> 多段 EQ -> LowPass 的 Web Audio 濾波鏈
 */
export function createEqFilterChain(
  context: BaseAudioContext,
  eq: EqSettings
): { input: AudioNode; output: AudioNode; filters: BiquadFilterNode[] } {
  const filters: BiquadFilterNode[] = [];
  const nyquist = context.sampleRate / 2;
  const maxSafeFreq = Math.max(20, nyquist * 0.99);

  if (eq.enabled) {
    // 1. HighPass (<= 20Hz 視為 bypass)
    const highPassHz = clamp(eq.highPassHz, 20, 2000);
    if (highPassHz > 20 && highPassHz < maxSafeFreq) {
      const hp = context.createBiquadFilter();
      hp.type = 'highpass';
      hp.frequency.value = highPassHz;
      hp.Q.value = 0.707;
      filters.push(hp);
    }

    // 2. EQ Bands
    const bands: EqBand[] = eq.bands ?? [];
    for (const band of bands) {
      const filter = context.createBiquadFilter();
      filter.type = band.type;
      filter.frequency.value = clamp(band.frequency, 20, maxSafeFreq);
      filter.Q.value = Math.max(0.001, band.q);
      filter.gain.value = clamp(band.gain, -24, 24);
      filters.push(filter);
    }

    // 3. LowPass (>= 20000Hz 視為 bypass)
    const lowPassHz = clamp(eq.lowPassHz, 1000, 20000);
    if (lowPassHz < 20000 && lowPassHz < maxSafeFreq) {
      const lp = context.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = lowPassHz;
      lp.Q.value = 0.707;
      filters.push(lp);
    }
  }

  if (filters.length === 0) {
    const passThrough = context.createGain();
    passThrough.gain.value = 1;
    return { input: passThrough, output: passThrough, filters };
  }

  for (let i = 0; i < filters.length - 1; i++) {
    filters[i].connect(filters[i + 1]);
  }

  return {
    input: filters[0],
    output: filters[filters.length - 1],
    filters,
  };
}

/**
 * 複製一份 AudioBuffer
 */
function cloneAudioBuffer(audioContext: AudioContext, source: AudioBuffer): AudioBuffer {
  const copy = audioContext.createBuffer(
    source.numberOfChannels,
    source.length,
    source.sampleRate
  );
  for (let c = 0; c < source.numberOfChannels; c++) {
    copy.getChannelData(c).set(source.getChannelData(c));
  }
  return copy;
}

/**
 * 使用 OfflineAudioContext 離線套用 EQ，支援選區 5ms 線性 crossfade 與峰值防削波保護
 */
export async function applyEqToAudioBuffer(
  audioContext: AudioContext,
  buffer: AudioBuffer,
  eq: EqSettings,
  range?: { start: number; end: number }
): Promise<AudioBuffer> {
  if (!eq.enabled || buffer.length === 0) {
    return cloneAudioBuffer(audioContext, buffer);
  }

  const sampleRate = buffer.sampleRate;
  const numChannels = buffer.numberOfChannels;
  const hasValidRange =
    range !== undefined &&
    Number.isFinite(range.start) &&
    Number.isFinite(range.end) &&
    range.end > range.start;

  let startSample = 0;
  let endSample = buffer.length;

  if (hasValidRange && range) {
    startSample = clamp(Math.round(range.start * sampleRate), 0, buffer.length);
    endSample = clamp(Math.round(range.end * sampleRate), 0, buffer.length);
    if (endSample <= startSample) {
      return cloneAudioBuffer(audioContext, buffer);
    }
  }

  // 針對選區處理時，額外預熱最多 100ms 讓濾波器狀態穩定，避免開頭瞬態爆音
  const warmupSamples = hasValidRange ? Math.min(startSample, Math.round(sampleRate * 0.1)) : 0;
  const renderStart = startSample - warmupSamples;
  const renderLength = endSample - renderStart;

  const offlineCtx = new OfflineAudioContext(numChannels, renderLength, sampleRate);
  const srcBuffer = offlineCtx.createBuffer(numChannels, renderLength, sampleRate);
  for (let c = 0; c < numChannels; c++) {
    srcBuffer.getChannelData(c).set(buffer.getChannelData(c).subarray(renderStart, endSample));
  }

  const source = offlineCtx.createBufferSource();
  source.buffer = srcBuffer;

  const chain = createEqFilterChain(offlineCtx, eq);
  source.connect(chain.input);
  chain.output.connect(offlineCtx.destination);
  source.start(0);

  const rendered = await offlineCtx.startRendering();
  const result = audioContext.createBuffer(numChannels, buffer.length, sampleRate);

  if (!hasValidRange) {
    for (let c = 0; c < numChannels; c++) {
      result.getChannelData(c).set(rendered.getChannelData(c));
    }
  } else {
    const regionLength = endSample - startSample;
    const fadeSamples = Math.min(
      Math.round(sampleRate * 0.005), // 5ms
      Math.floor(regionLength / 2)
    );

    for (let c = 0; c < numChannels; c++) {
      const orig = buffer.getChannelData(c);
      const out = result.getChannelData(c);
      const proc = rendered.getChannelData(c);

      out.set(orig);

      for (let i = startSample; i < endSample; i++) {
        const procIndex = i - renderStart;
        let wet = 1;
        if (fadeSamples > 0) {
          const distFromStart = i - startSample;
          const distFromEnd = endSample - 1 - i;
          if (distFromStart < fadeSamples) {
            wet = (distFromStart + 1) / (fadeSamples + 1);
          } else if (distFromEnd < fadeSamples) {
            wet = Math.min(wet, (distFromEnd + 1) / (fadeSamples + 1));
          }
        }
        out[i] = orig[i] * (1 - wet) + proc[procIndex] * wet;
      }
    }
  }

  // 安全峰值保護：超過 0.99 時全聲道等比縮放防削波
  let maxPeak = 0;
  for (let c = 0; c < numChannels; c++) {
    const data = result.getChannelData(c);
    for (let i = 0; i < data.length; i++) {
      const abs = Math.abs(data[i]);
      if (abs > maxPeak) maxPeak = abs;
    }
  }

  if (maxPeak > 0.99) {
    const scale = 0.99 / maxPeak;
    for (let c = 0; c < numChannels; c++) {
      const data = result.getChannelData(c);
      for (let i = 0; i < data.length; i++) {
        data[i] *= scale;
      }
    }
  }

  return result;
}

/**
 * 以純數學 RBJ Biquad 係數計算合成振幅頻率響應 (dB)，無需建立 AudioContext
 */
export function computeEqFrequencyResponse(
  eq: EqSettings,
  frequencies: Float32Array,
  sampleRate = 48000
): Float32Array {
  const responseDb = new Float32Array(frequencies.length);
  if (!eq.enabled || frequencies.length === 0) {
    return responseDb;
  }

  const coeffList: BiquadCoefficients[] = [];
  const nyquist = sampleRate / 2;
  const maxSafeFreq = Math.max(20, nyquist * 0.99);

  // HighPass
  const highPassHz = clamp(eq.highPassHz, 20, 2000);
  if (highPassHz > 20 && highPassHz < maxSafeFreq) {
    coeffList.push(computeBiquadCoefficients('highpass', highPassHz, sampleRate, 0.707, 0));
  }

  // Bands
  for (const band of eq.bands ?? []) {
    if (Math.abs(band.gain) < 1e-6 && (band.type === 'peaking' || band.type === 'lowshelf' || band.type === 'highshelf')) {
      continue;
    }
    coeffList.push(
      computeBiquadCoefficients(
        band.type,
        clamp(band.frequency, 20, maxSafeFreq),
        sampleRate,
        Math.max(0.001, band.q),
        clamp(band.gain, -24, 24)
      )
    );
  }

  // LowPass
  const lowPassHz = clamp(eq.lowPassHz, 1000, 20000);
  if (lowPassHz < 20000 && lowPassHz < maxSafeFreq) {
    coeffList.push(computeBiquadCoefficients('lowpass', lowPassHz, sampleRate, 0.707, 0));
  }

  if (coeffList.length === 0) {
    return responseDb;
  }

  for (let i = 0; i < frequencies.length; i++) {
    const freq = frequencies[i];
    if (!Number.isFinite(freq) || freq <= 0) {
      responseDb[i] = 0;
      continue;
    }

    const w = (2 * Math.PI * clamp(freq, 1, nyquist * 0.999)) / sampleRate;
    const cw = Math.cos(w);
    const sw = Math.sin(w);
    const c2w = Math.cos(2 * w);
    const s2w = Math.sin(2 * w);

    let totalMagSq = 1;
    for (let k = 0; k < coeffList.length; k++) {
      const c = coeffList[k];
      const numRe = c.b0 + c.b1 * cw + c.b2 * c2w;
      const numIm = -(c.b1 * sw + c.b2 * s2w);
      const denRe = 1 + c.a1 * cw + c.a2 * c2w;
      const denIm = -(c.a1 * sw + c.a2 * s2w);

      const numSq = numRe * numRe + numIm * numIm;
      const denSq = Math.max(1e-24, denRe * denRe + denIm * denIm);
      totalMagSq *= numSq / denSq;
    }

    responseDb[i] = 10 * Math.log10(Math.max(1e-12, totalMagSq));
  }

  return responseDb;
}
