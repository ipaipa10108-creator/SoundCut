import type { Segment } from '../types/audio';
import { computeBiquadCoefficients, type BiquadCoefficients } from './audioEqualizer';

const clamp = (value: number, min: number, max: number): number =>
  Math.max(min, Math.min(max, value));

function getClampedRange(
  buffer: AudioBuffer,
  startTime: number,
  endTime: number
): { startSample: number; endSample: number } {
  const sampleRate = buffer.sampleRate;
  const rawStart = Math.round(Math.min(startTime, endTime) * sampleRate);
  const rawEnd = Math.round(Math.max(startTime, endTime) * sampleRate);
  return {
    startSample: clamp(rawStart, 0, buffer.length),
    endSample: clamp(rawEnd, 0, buffer.length),
  };
}

function cloneBuffer(audioContext: AudioContext, buffer: AudioBuffer): AudioBuffer {
  const newBuffer = audioContext.createBuffer(
    buffer.numberOfChannels,
    buffer.length,
    buffer.sampleRate
  );
  for (let i = 0; i < buffer.numberOfChannels; i++) {
    newBuffer.getChannelData(i).set(buffer.getChannelData(i));
  }
  return newBuffer;
}

function yieldToMainThread(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function applyBiquadFilter(input: Float32Array, coeffs: BiquadCoefficients): Float32Array {
  const output = new Float32Array(input.length);
  let z1 = 0;
  let z2 = 0;

  for (let i = 0; i < input.length; i++) {
    const x = input[i];
    const y = coeffs.b0 * x + z1;
    z1 = coeffs.b1 * x - coeffs.a1 * y + z2;
    z2 = coeffs.b2 * x - coeffs.a2 * y;
    output[i] = y;
  }

  return output;
}

/**
 * 根據給定的開始與結束時間切分 AudioBuffer
 */
export function sliceAudioBuffer(
  audioContext: AudioContext,
  buffer: AudioBuffer,
  startTime: number,
  endTime: number
): AudioBuffer {
  const sampleRate = buffer.sampleRate;
  const startOffset = clamp(Math.round(startTime * sampleRate), 0, buffer.length);
  const endOffset = clamp(Math.round(endTime * sampleRate), 0, buffer.length);
  const frameCount = endOffset - startOffset;

  if (frameCount <= 0) throw new Error('無效時間範圍');

  const newBuffer = audioContext.createBuffer(buffer.numberOfChannels, frameCount, sampleRate);
  for (let i = 0; i < buffer.numberOfChannels; i++) {
    newBuffer.getChannelData(i).set(buffer.getChannelData(i).subarray(startOffset, endOffset));
  }
  return newBuffer;
}

/**
 * 增強或減弱選取區段的音量
 */
export async function amplifyBufferRegion(
  audioContext: AudioContext,
  buffer: AudioBuffer,
  selectionStart: number,
  selectionEnd: number,
  gain: number,
  options?: { softLimit?: boolean }
): Promise<AudioBuffer> {
  const newBuffer = cloneBuffer(audioContext, buffer);
  const { startSample, endSample } = getClampedRange(buffer, selectionStart, selectionEnd);
  const softLimit = options?.softLimit === true;

  for (let i = 0; i < newBuffer.numberOfChannels; i++) {
    const channelData = newBuffer.getChannelData(i);
    for (let j = startSample; j < endSample; j++) {
      const scaled = channelData[j] * gain;
      channelData[j] = softLimit
        ? Math.tanh(scaled)
        : Math.max(-1, Math.min(1, scaled));
    }
  }
  return newBuffer;
}

/**
 * 剪除選取區段 (移除選區，並將前後段相接)
 * 會回傳新的 AudioBuffer，如果剪除後長度小於 0 會拋錯。
 */
export async function cutoutBufferRegion(
  audioContext: AudioContext,
  buffer: AudioBuffer,
  selectionStart: number,
  selectionEnd: number
): Promise<AudioBuffer> {
  const sampleRate = buffer.sampleRate;
  const numChannels = buffer.numberOfChannels;
  const { startSample, endSample } = getClampedRange(buffer, selectionStart, selectionEnd);

  const removedLength = endSample - startSample;
  if (removedLength <= 0) {
    throw new Error('無效時間範圍');
  }

  const newLength = buffer.length - removedLength;
  if (newLength <= 0) {
    throw new Error('剪除後沒有剩餘音訊。');
  }

  const newBuffer = audioContext.createBuffer(numChannels, newLength, sampleRate);
  for (let i = 0; i < numChannels; i++) {
    const oldData = buffer.getChannelData(i);
    const newData = newBuffer.getChannelData(i);
    newData.set(oldData.subarray(0, startSample), 0);
    newData.set(oldData.subarray(endSample), startSample);
  }
  return newBuffer;
}

/**
 * 對選取區段套用等功率平滑淡入或淡出
 */
export async function fadeAudioRegion(
  audioContext: AudioContext,
  buffer: AudioBuffer,
  selectionStart: number,
  selectionEnd: number,
  type: 'in' | 'out'
): Promise<AudioBuffer> {
  const newBuffer = cloneBuffer(audioContext, buffer);
  const { startSample, endSample } = getClampedRange(buffer, selectionStart, selectionEnd);
  const regionLength = endSample - startSample;
  if (regionLength <= 0) {
    return newBuffer;
  }

  const denom = Math.max(1, regionLength - 1);
  for (let i = 0; i < newBuffer.numberOfChannels; i++) {
    const channelData = newBuffer.getChannelData(i);
    for (let j = startSample; j < endSample; j++) {
      const progress = (j - startSample) / denom;
      const gain =
        type === 'in'
          ? Math.sin(progress * Math.PI * 0.5)
          : Math.cos(progress * Math.PI * 0.5);
      channelData[j] *= gain;
    }
  }
  return newBuffer;
}

/**
 * 將選取區段設為靜音
 */
export async function silenceAudioRegion(
  audioContext: AudioContext,
  buffer: AudioBuffer,
  selectionStart: number,
  selectionEnd: number
): Promise<AudioBuffer> {
  const newBuffer = cloneBuffer(audioContext, buffer);
  const { startSample, endSample } = getClampedRange(buffer, selectionStart, selectionEnd);
  if (endSample <= startSample) {
    return newBuffer;
  }

  for (let i = 0; i < newBuffer.numberOfChannels; i++) {
    newBuffer.getChannelData(i).fill(0, startSample, endSample);
  }
  return newBuffer;
}

/**
 * 反轉選取區段的波形
 */
export async function reverseAudioRegion(
  audioContext: AudioContext,
  buffer: AudioBuffer,
  selectionStart: number,
  selectionEnd: number
): Promise<AudioBuffer> {
  const newBuffer = cloneBuffer(audioContext, buffer);
  const { startSample, endSample } = getClampedRange(buffer, selectionStart, selectionEnd);
  if (endSample - startSample <= 1) {
    return newBuffer;
  }

  for (let i = 0; i < newBuffer.numberOfChannels; i++) {
    const channelData = newBuffer.getChannelData(i);
    let left = startSample;
    let right = endSample - 1;
    while (left < right) {
      const tmp = channelData[left];
      channelData[left] = channelData[right];
      channelData[right] = tmp;
      left++;
      right--;
    }
  }
  return newBuffer;
}

/**
 * 正規化選取區段的最大峰值至 targetPeak（預設 0.95），保持多聲道比例
 */
export async function normalizeAudioRegion(
  audioContext: AudioContext,
  buffer: AudioBuffer,
  selectionStart: number,
  selectionEnd: number,
  targetPeak = 0.95
): Promise<AudioBuffer> {
  const newBuffer = cloneBuffer(audioContext, buffer);
  const { startSample, endSample } = getClampedRange(buffer, selectionStart, selectionEnd);
  if (endSample <= startSample) {
    return newBuffer;
  }

  let maxPeak = 0;
  for (let i = 0; i < newBuffer.numberOfChannels; i++) {
    const channelData = newBuffer.getChannelData(i);
    for (let j = startSample; j < endSample; j++) {
      const abs = Math.abs(channelData[j]);
      if (abs > maxPeak) maxPeak = abs;
    }
  }

  if (maxPeak < 1e-6) {
    return newBuffer;
  }

  const safeTarget = clamp(targetPeak, 0.01, 1.0);
  const scale = safeTarget / maxPeak;

  for (let i = 0; i < newBuffer.numberOfChannels; i++) {
    const channelData = newBuffer.getChannelData(i);
    for (let j = startSample; j < endSample; j++) {
      channelData[j] = clamp(channelData[j] * scale, -1, 1);
    }
  }
  return newBuffer;
}

/**
 * 內部使用的分段收集函式：嚴格回傳長度 >= minDurSeconds 的連續區段
 */
async function collectSegments(
  totalLength: number,
  chunkSize: number,
  sampleRate: number,
  minDurSeconds: number,
  matchesChunk: (startIdx: number, endIdx: number) => boolean
): Promise<Segment[]> {
  const segments: Segment[] = [];
  if (totalLength <= 0 || chunkSize <= 0) return segments;

  let inSegment = false;
  let segmentStartIdx = 0;
  let chunkCount = 0;

  for (let i = 0; i < totalLength; i += chunkSize) {
    const endIdx = Math.min(totalLength, i + chunkSize);
    const matched = matchesChunk(i, endIdx);

    if (matched && !inSegment) {
      inSegment = true;
      segmentStartIdx = i;
    } else if (!matched && inSegment) {
      inSegment = false;
      const start = segmentStartIdx / sampleRate;
      const end = i / sampleRate;
      if (end - start >= minDurSeconds) {
        segments.push({ start, end });
      }
    }

    chunkCount++;
    if (chunkCount % 400 === 0) {
      await yieldToMainThread();
    }
  }

  if (inSegment) {
    const start = segmentStartIdx / sampleRate;
    const end = totalLength / sampleRate;
    if (end - start >= minDurSeconds) {
      segments.push({ start, end });
    }
  }

  return segments;
}

/**
 * 依音量尋找大聲或靜音段落（合併所有聲道計算平均 RMS）
 */
export async function findSegmentsByVolume(
  buffer: AudioBuffer,
  threshold: number,
  minDur: number = 0.2,
  mode: 'loud' | 'silent' = 'loud'
): Promise<Segment[]> {
  const numChannels = buffer.numberOfChannels;
  const sampleRate = buffer.sampleRate;
  const chunkSize = Math.max(1, Math.floor(sampleRate * 0.05));
  const channels = Array.from({ length: numChannels }, (_, c) => buffer.getChannelData(c));
  const safeMinDur = Math.max(0, minDur);

  return collectSegments(buffer.length, chunkSize, sampleRate, safeMinDur, (start, end) => {
    let sumSq = 0;
    const count = end - start;
    for (let c = 0; c < numChannels; c++) {
      const data = channels[c];
      for (let j = start; j < end; j++) {
        const s = data[j];
        sumSq += s * s;
      }
    }
    const rms = Math.sqrt(sumSq / (count * numChannels));
    return mode === 'silent' ? rms <= threshold : rms > threshold;
  });
}

/**
 * 依頻帶能量（雙二階濾波後 RMS）尋找段落，支援 low / mid / high / custom
 */
export async function findSegmentsByFrequency(
  buffer: AudioBuffer,
  thresholdValue: number,
  band: 'low' | 'mid' | 'high' | 'custom',
  minDur: number = 0.2,
  customRange?: { minHz: number; maxHz: number }
): Promise<Segment[]> {
  const numChannels = buffer.numberOfChannels;
  const sampleRate = buffer.sampleRate;
  const nyquist = sampleRate / 2;
  const length = buffer.length;
  if (length === 0 || numChannels === 0) return [];

  // 1. 混成單聲道
  const mono = new Float32Array(length);
  const channels = Array.from({ length: numChannels }, (_, c) => buffer.getChannelData(c));
  const invChannels = 1 / numChannels;
  for (let i = 0; i < length; i++) {
    let sum = 0;
    for (let c = 0; c < numChannels; c++) {
      sum += channels[c][i];
    }
    mono[i] = sum * invChannels;
  }

  await yieldToMainThread();

  // 2. 建立對應頻帶的 4 階 (雙串聯 biquad) 濾波器
  const maxSafeFreq = Math.max(20, nyquist * 0.95);
  let filtered: Float32Array = mono;

  if (band === 'low') {
    const cutoff = clamp(300, 20, maxSafeFreq);
    const lp = computeBiquadCoefficients('lowpass', cutoff, sampleRate, 0.707);
    filtered = applyBiquadFilter(filtered, lp);
    await yieldToMainThread();
    filtered = applyBiquadFilter(filtered, lp);
  } else if (band === 'mid') {
    const lowCut = clamp(300, 20, maxSafeFreq * 0.8);
    const highCut = clamp(3000, lowCut + 10, maxSafeFreq);
    const hp = computeBiquadCoefficients('highpass', lowCut, sampleRate, 0.707);
    const lp = computeBiquadCoefficients('lowpass', highCut, sampleRate, 0.707);
    filtered = applyBiquadFilter(filtered, hp);
    await yieldToMainThread();
    filtered = applyBiquadFilter(filtered, hp);
    await yieldToMainThread();
    filtered = applyBiquadFilter(filtered, lp);
    await yieldToMainThread();
    filtered = applyBiquadFilter(filtered, lp);
  } else if (band === 'high') {
    const cutoff = clamp(3000, 20, nyquist * 0.9);
    if (3000 >= nyquist) {
      return [];
    }
    const hp = computeBiquadCoefficients('highpass', cutoff, sampleRate, 0.707);
    filtered = applyBiquadFilter(filtered, hp);
    await yieldToMainThread();
    filtered = applyBiquadFilter(filtered, hp);
  } else {
    const rawMin = customRange?.minHz ?? 300;
    const rawMax = customRange?.maxHz ?? 3000;
    if (rawMin >= nyquist || rawMax <= 0 || rawMax <= rawMin) {
      return [];
    }
    const minHz = clamp(rawMin, 20, maxSafeFreq);
    const maxHz = clamp(rawMax, minHz + 1, maxSafeFreq);

    if (minHz > 20) {
      const hp = computeBiquadCoefficients('highpass', minHz, sampleRate, 0.707);
      filtered = applyBiquadFilter(filtered, hp);
      await yieldToMainThread();
      filtered = applyBiquadFilter(filtered, hp);
    }
    if (rawMax < nyquist * 0.98) {
      const lp = computeBiquadCoefficients('lowpass', maxHz, sampleRate, 0.707);
      await yieldToMainThread();
      filtered = applyBiquadFilter(filtered, lp);
      await yieldToMainThread();
      filtered = applyBiquadFilter(filtered, lp);
    }
  }

  await yieldToMainThread();

  // 3. 計算每個 50ms chunk 的目標頻帶 RMS 能量
  const chunkSize = Math.max(1, Math.floor(sampleRate * 0.05));
  const safeThreshold = Math.max(0.002, thresholdValue);
  const safeMinDur = Math.max(0, minDur);

  return collectSegments(length, chunkSize, sampleRate, safeMinDur, (start, end) => {
    let sumSq = 0;
    for (let j = start; j < end; j++) {
      const s = filtered[j];
      sumSq += s * s;
    }
    const bandRms = Math.sqrt(sumSq / (end - start));
    return bandRms > safeThreshold;
  });
}

/**
 * 估算給定時間點附近的音訊基頻 (Hz)
 * 先檢查 RMS 靜音門檻 (< 0.008 回傳 null)，再以正規化自相關估算 50Hz–4000Hz 基頻，必要時 fallback 至過零率
 */
export function estimateFrequencyAtTime(buffer: AudioBuffer, timeSeconds: number): number | null {
  if (buffer.length < 2 || buffer.numberOfChannels === 0) return null;

  const sampleRate = buffer.sampleRate;
  const numChannels = buffer.numberOfChannels;
  const windowSize = Math.min(4096, Math.max(2048, Math.round(sampleRate * 0.05)));
  const centerSample = clamp(Math.round(timeSeconds * sampleRate), 0, buffer.length);
  const startSample = clamp(centerSample - Math.floor(windowSize / 2), 0, Math.max(0, buffer.length - windowSize));
  const endSample = Math.min(buffer.length, startSample + windowSize);
  const len = endSample - startSample;
  if (len < 16) return null;

  // 合併多聲道並計算平均 (去直流)
  const chunk = new Float32Array(len);
  const channels = Array.from({ length: numChannels }, (_, c) => buffer.getChannelData(c));
  const invChannels = 1 / numChannels;
  let mean = 0;
  for (let i = 0; i < len; i++) {
    let sum = 0;
    for (let c = 0; c < numChannels; c++) {
      sum += channels[c][startSample + i];
    }
    const val = sum * invChannels;
    chunk[i] = val;
    mean += val;
  }
  mean /= len;

  // 去直流並計算 RMS
  let energy = 0;
  for (let i = 0; i < len; i++) {
    const v = chunk[i] - mean;
    chunk[i] = v;
    energy += v * v;
  }

  const rms = Math.sqrt(energy / len);
  if (rms < 0.008 || energy < 1e-10) {
    return null;
  }

  // 自相關估算基頻 (50Hz - 4000Hz)
  const minLag = Math.max(2, Math.floor(sampleRate / 4000));
  const maxLag = Math.min(Math.floor(len / 2), Math.ceil(sampleRate / 50));

  if (maxLag > minLag + 2) {
    const corr = new Float32Array(maxLag + 1);
    let passedZero = false;
    let maxCorr = 0;

    for (let lag = minLag; lag <= maxLag; lag++) {
      let sum = 0;
      const limit = len - lag;
      for (let i = 0; i < limit; i++) {
        sum += chunk[i] * chunk[i + lag];
      }
      const norm = sum / energy;
      corr[lag] = norm;

      if (!passedZero) {
        if (norm < 0) passedZero = true;
      } else if (norm > maxCorr) {
        maxCorr = norm;
      }
    }

    if (passedZero && maxCorr >= 0.4) {
      // 取第一個超過 0.85 * maxCorr 的局部峰值，減少倍週期誤判
      const peakThreshold = maxCorr * 0.85;
      let bestLag = -1;
      for (let lag = minLag + 1; lag < maxLag; lag++) {
        const c = corr[lag];
        if (c >= peakThreshold && c >= corr[lag - 1] && c >= corr[lag + 1]) {
          bestLag = lag;
          break;
        }
      }

      if (bestLag > 0) {
        // 拋物線內插提升次取樣解析度
        const prev = corr[bestLag - 1];
        const curr = corr[bestLag];
        const next = corr[bestLag + 1];
        const denom = prev - 2 * curr + next;
        const delta = Math.abs(denom) > 1e-9 ? 0.5 * (prev - next) / denom : 0;
        const refinedLag = bestLag + clamp(delta, -0.5, 0.5);
        const freq = sampleRate / refinedLag;
        if (freq >= 50 && freq <= 4000) {
          return Math.round(freq);
        }
      }
    }
  }

  // Fallback: 過零率估算
  let crossings = 0;
  for (let i = 1; i < len; i++) {
    if ((chunk[i] > 0 && chunk[i - 1] <= 0) || (chunk[i] < 0 && chunk[i - 1] >= 0)) {
      crossings++;
    }
  }

  const windowDuration = len / sampleRate;
  if (windowDuration <= 0 || crossings === 0) return null;

  const frequency = crossings / 2 / windowDuration;
  return Math.round(frequency);
}
