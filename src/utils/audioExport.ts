import type { PlacedClip } from '../types/audio';

// lamejs は index.html で <script src="/lame.min.js"> として読み込まれ、window.lamejs として利用可能
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const getLamejs = () => (window as any).lamejs;

function softLimitSample(sample: number): number {
  const abs = Math.abs(sample);
  const knee = 0.85;
  if (abs <= knee) return sample;
  const headroom = 1 - knee;
  const limited = knee + headroom * Math.tanh((abs - knee) / headroom);
  return sample < 0 ? -limited : limited;
}

function getValidatedMp3EncoderCtor() {
  const lamejs = getLamejs();
  if (!lamejs || typeof lamejs.Mp3Encoder !== 'function') {
    throw new Error('MP3 編碼器 (lamejs) 尚未載入，請重新整理頁面後再試，或改用 WAV 格式匯出。');
  }
  return lamejs.Mp3Encoder;
}

function floatToInt16Channel(channelData: Float32Array): Int16Array {
  const int16Data = new Int16Array(channelData.length);
  for (let j = 0; j < channelData.length; j++) {
    const s = Math.max(-1, Math.min(1, channelData[j]));
    int16Data[j] = s < 0 ? Math.round(s * 32768) : Math.round(s * 32767);
  }
  return int16Data;
}

export interface MixTracksOptions {
  mixerVolume?: number;
  mixerMuted?: boolean;
  softLimit?: boolean;
}

export function mixTracks(
  audioContext: AudioContext,
  mainBuffer: AudioBuffer,
  placedClips: PlacedClip[],
  options?: MixTracksOptions
): AudioBuffer {
  const sampleRate = mainBuffer.sampleRate;
  const numChannels = mainBuffer.numberOfChannels;
  const mixerVolume = options?.mixerVolume ?? 1.0;
  const mixerMuted = options?.mixerMuted ?? false;
  const softLimit = options?.softLimit ?? false;

  let totalDuration = mainBuffer.duration;
  if (!mixerMuted) {
    placedClips.forEach((pClip) => {
      totalDuration = Math.max(totalDuration, Math.max(0, pClip.startTime) + pClip.buffer.duration);
    });
  }

  const totalLength = Math.max(1, Math.ceil(totalDuration * sampleRate));
  const mixedBuffer = audioContext.createBuffer(numChannels, totalLength, sampleRate);

  // 1. 放入主音軌
  for (let i = 0; i < numChannels; i++) {
    mixedBuffer.getChannelData(i).set(mainBuffer.getChannelData(i));
  }

  // 2. 混入其他片段（支援靜音、音量控制與不同取樣率線性插值重採樣）
  if (!mixerMuted && mixerVolume !== 0) {
    for (const pClip of placedClips) {
      const rawStartOffset = Math.round(pClip.startTime * sampleRate);
      const clipBuffer = pClip.buffer;
      const clipChannels = clipBuffer.numberOfChannels;
      const clipSampleRate = clipBuffer.sampleRate;
      const ratio = clipSampleRate / sampleRate;
      const resampledLength =
        clipSampleRate === sampleRate
          ? clipBuffer.length
          : Math.ceil(clipBuffer.length / ratio);

      const startJ = Math.max(0, -rawStartOffset);
      const endJ = Math.min(resampledLength, totalLength - rawStartOffset);
      if (endJ <= startJ) continue;

      for (let i = 0; i < numChannels; i++) {
        const mixedData = mixedBuffer.getChannelData(i);
        const clipData = clipBuffer.getChannelData(Math.min(i, clipChannels - 1));

        if (clipSampleRate === sampleRate) {
          for (let j = startJ; j < endJ; j++) {
            mixedData[rawStartOffset + j] += clipData[j] * mixerVolume;
          }
        } else {
          for (let j = startJ; j < endJ; j++) {
            const srcPos = j * ratio;
            const srcIdx = Math.floor(srcPos);
            const frac = srcPos - srcIdx;
            const s0 = clipData[srcIdx] ?? 0;
            const s1 = srcIdx + 1 < clipData.length ? clipData[srcIdx + 1] : s0;
            mixedData[rawStartOffset + j] += (s0 + (s1 - s0) * frac) * mixerVolume;
          }
        }
      }
    }
  }

  // 3. 避免爆音 (軟限幅或硬限幅)
  for (let i = 0; i < numChannels; i++) {
    const data = mixedBuffer.getChannelData(i);
    if (softLimit) {
      for (let j = 0; j < data.length; j++) {
        data[j] = softLimitSample(data[j]);
      }
    } else {
      for (let j = 0; j < data.length; j++) {
        data[j] = Math.max(-1, Math.min(1, data[j]));
      }
    }
  }

  return mixedBuffer;
}

export function bufferToWav(buffer: AudioBuffer): Blob {
  const numOfChan = buffer.numberOfChannels;
  const length = buffer.length * numOfChan * 2 + 44;
  const abuffer = new ArrayBuffer(length);
  const view = new DataView(abuffer);
  let pos = 0;

  const setUint16 = (data: number) => {
    view.setUint16(pos, data, true);
    pos += 2;
  };
  const setUint32 = (data: number) => {
    view.setUint32(pos, data, true);
    pos += 4;
  };

  setUint32(0x46464952); // "RIFF"
  setUint32(length - 8); // file length - 8
  setUint32(0x45564157); // "WAVE"
  setUint32(0x20746d66); // "fmt " chunk
  setUint32(16); // length = 16
  setUint16(1); // PCM (uncompressed)
  setUint16(numOfChan);
  setUint32(buffer.sampleRate);
  setUint32(buffer.sampleRate * 2 * numOfChan); // avg. bytes/sec
  setUint16(numOfChan * 2); // block-align
  setUint16(16); // 16-bit
  setUint32(0x61746164); // "data" - chunk
  setUint32(length - pos - 4); // chunk length

  const channels = Array.from({ length: buffer.numberOfChannels }, (_, i) => buffer.getChannelData(i));
  for (let offset = 0; offset < buffer.length; offset++) {
    for (let i = 0; i < numOfChan; i++) {
      const sample = Math.max(-1, Math.min(1, channels[i][offset]));
      view.setInt16(pos, sample < 0 ? sample * 32768 : sample * 32767, true);
      pos += 2;
    }
  }

  return new Blob([view], { type: 'audio/wav' });
}

export function bufferToMp3(buffer: AudioBuffer, kbps = 128): Blob {
  const Mp3Encoder = getValidatedMp3EncoderCtor();
  const numChannels = Math.min(2, Math.max(1, buffer.numberOfChannels));
  const sampleRate = buffer.sampleRate;

  const mp3encoder = new Mp3Encoder(numChannels, sampleRate, kbps);
  const samples: Int16Array[] = [];

  for (let i = 0; i < numChannels; i++) {
    samples.push(floatToInt16Channel(buffer.getChannelData(i)));
  }

  const mp3Data: BlobPart[] = [];
  const sampleBlockSize = 1152; // multiple of 576
  const left = samples[0];
  const right = numChannels > 1 ? samples[1] : left;

  for (let i = 0; i < left.length; i += sampleBlockSize) {
    const leftChunk = left.subarray(i, i + sampleBlockSize);
    const rightChunk = right.subarray(i, i + sampleBlockSize);

    const mp3buf =
      numChannels > 1
        ? mp3encoder.encodeBuffer(leftChunk, rightChunk)
        : mp3encoder.encodeBuffer(leftChunk);
    if (mp3buf.length > 0) {
      mp3Data.push(new Uint8Array(mp3buf));
    }
  }

  const mp3buf = mp3encoder.flush();
  if (mp3buf.length > 0) {
    mp3Data.push(new Uint8Array(mp3buf));
  }

  return new Blob(mp3Data, { type: 'audio/mp3' });
}

/**
 * 非同步分批編碼 MP3，避免大檔案凍結 UI 並即時回報進度百分比
 */
export async function bufferToMp3Async(
  buffer: AudioBuffer,
  kbps = 128,
  onProgress?: (percent: number) => void
): Promise<Blob> {
  const Mp3Encoder = getValidatedMp3EncoderCtor();
  const numChannels = Math.min(2, Math.max(1, buffer.numberOfChannels));
  const sampleRate = buffer.sampleRate;

  const mp3encoder = new Mp3Encoder(numChannels, sampleRate, kbps);
  const samples: Int16Array[] = [];

  for (let i = 0; i < numChannels; i++) {
    samples.push(floatToInt16Channel(buffer.getChannelData(i)));
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  }

  const mp3Data: BlobPart[] = [];
  const sampleBlockSize = 1152;
  const left = samples[0];
  const right = numChannels > 1 ? samples[1] : left;
  const totalSamples = left.length;
  const yieldEveryBlocks = 32;
  let blockCount = 0;

  onProgress?.(0);

  for (let i = 0; i < totalSamples; i += sampleBlockSize) {
    const leftChunk = left.subarray(i, i + sampleBlockSize);
    const rightChunk = right.subarray(i, i + sampleBlockSize);

    const mp3buf =
      numChannels > 1
        ? mp3encoder.encodeBuffer(leftChunk, rightChunk)
        : mp3encoder.encodeBuffer(leftChunk);
    if (mp3buf.length > 0) {
      mp3Data.push(new Uint8Array(mp3buf));
    }

    blockCount++;
    if (blockCount % yieldEveryBlocks === 0) {
      const percent = totalSamples > 0 ? Math.min(99, Math.round((i / totalSamples) * 100)) : 99;
      onProgress?.(percent);
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    }
  }

  const mp3buf = mp3encoder.flush();
  if (mp3buf.length > 0) {
    mp3Data.push(new Uint8Array(mp3buf));
  }

  onProgress?.(100);
  return new Blob(mp3Data, { type: 'audio/mp3' });
}
