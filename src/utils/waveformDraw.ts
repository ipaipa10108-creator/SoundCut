import type { PlacedClip } from '../types/audio';

export interface DrawWaveformOptions {
  canvas: HTMLCanvasElement;
  buffer: AudioBuffer;
  viewStartTime: number;
  viewEndTime: number;
  isMain?: boolean;
  rulerHeight?: number;
  verticalZoom?: number;
  accentColor?: string;
}

export interface DrawSecondaryWaveformOptions {
  verticalZoom?: number;
  selectedClipId?: number | null;
}

interface CanvasLogicalSize {
  width: number;
  height: number;
  backingW: number;
  backingH: number;
}

// Track logical sizes when clientWidth/clientHeight are unavailable (e.g. detached canvases)
// so repeated calls never double-multiply by devicePixelRatio.
const canvasLogicalSizeCache = new WeakMap<HTMLCanvasElement, CanvasLogicalSize>();

function prepareHiDpiCanvas(canvas: HTMLCanvasElement): {
  ctx: CanvasRenderingContext2D;
  width: number;
  height: number;
} | null {
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  const dpr = Math.max(1, typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1);

  let cssWidth = canvas.clientWidth;
  let cssHeight = canvas.clientHeight;

  if (cssWidth <= 0 || cssHeight <= 0) {
    const cached = canvasLogicalSizeCache.get(canvas);
    if (
      cached &&
      canvas.width === cached.backingW &&
      canvas.height === cached.backingH
    ) {
      cssWidth = cached.width;
      cssHeight = cached.height;
    } else {
      cssWidth = canvas.width;
      cssHeight = canvas.height;
    }
  }

  if (cssWidth <= 0 || cssHeight <= 0) return null;

  const targetWidth = Math.round(cssWidth * dpr);
  const targetHeight = Math.round(cssHeight * dpr);

  if (canvas.width !== targetWidth) canvas.width = targetWidth;
  if (canvas.height !== targetHeight) canvas.height = targetHeight;

  canvasLogicalSizeCache.set(canvas, {
    width: cssWidth,
    height: cssHeight,
    backingW: targetWidth,
    backingH: targetHeight,
  });

  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { ctx, width: cssWidth, height: cssHeight };
}

function clampUnit(value: number): number {
  if (value > 1) return 1;
  if (value < -1) return -1;
  return value;
}

function getAllChannels(buffer: AudioBuffer): Float32Array[] {
  const channels: Float32Array[] = [];
  for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
    channels.push(buffer.getChannelData(ch));
  }
  return channels;
}

function getInterpolatedSample(channel: Float32Array, samplePos: number): number {
  const maxIndex = channel.length - 1;
  if (maxIndex < 0) return 0;
  if (samplePos <= 0) return channel[0];
  if (samplePos >= maxIndex) return channel[maxIndex];
  const idx0 = Math.floor(samplePos);
  const frac = samplePos - idx0;
  return channel[idx0] * (1 - frac) + channel[idx0 + 1] * frac;
}

export function getTickInterval(duration: number): number {
  if (duration > 600) return 60;
  if (duration > 300) return 30;
  if (duration > 120) return 10;
  if (duration > 60) return 5;
  if (duration > 20) return 2;
  if (duration > 10) return 1;
  if (duration > 4) return 0.5;
  if (duration > 1.5) return 0.2;
  if (duration > 0.75) return 0.1;
  if (duration > 0.3) return 0.05;
  if (duration > 0.12) return 0.02;
  return 0.01;
}

export function formatRulerTime(seconds: number, precision?: number): string {
  const decimals =
    precision !== undefined
      ? Math.max(0, Math.min(4, Math.round(precision)))
      : 1;
  const zeroSec = decimals > 0 ? `00.${'0'.repeat(decimals)}` : '00';

  if (Number.isNaN(seconds) || !Number.isFinite(seconds) || seconds < 0) {
    return `00:${zeroSec}`;
  }

  const factor = Math.pow(10, decimals);
  const rounded = Math.round(seconds * factor) / factor;
  const m = Math.floor(rounded / 60);
  const s = rounded - m * 60;
  const padLen = decimals > 0 ? 3 + decimals : 2;
  return `${String(m).padStart(2, '0')}:${s.toFixed(decimals).padStart(padLen, '0')}`;
}

interface DrawEnvelopeParams {
  ctx: CanvasRenderingContext2D;
  channels: Float32Array[];
  totalSamples: number;
  sampleRate: number;
  viewStartTime: number;
  viewDuration: number;
  clipStartTime: number;
  pixelStart: number;
  pixelEnd: number;
  cssWidth: number;
  topY: number;
  height: number;
  verticalZoom: number;
  color: string;
  lineWidth?: number;
  drawSampleDots?: boolean;
}

function drawChannelEnvelope({
  ctx,
  channels,
  totalSamples,
  sampleRate,
  viewStartTime,
  viewDuration,
  clipStartTime,
  pixelStart,
  pixelEnd,
  cssWidth,
  topY,
  height,
  verticalZoom,
  color,
  lineWidth = 1,
  drawSampleDots = false,
}: DrawEnvelopeParams): void {
  if (channels.length === 0 || totalSamples <= 0 || viewDuration <= 0 || cssWidth <= 0) {
    return;
  }

  const amp = height / 2;
  const centerY = topY + amp;
  const zoom = Number.isFinite(verticalZoom) && verticalZoom > 0 ? verticalZoom : 1;
  const samplesPerPixel = (viewDuration * sampleRate) / cssWidth;

  const clampedStart = Math.max(0, Math.floor(pixelStart));
  const clampedEnd = Math.min(Math.ceil(cssWidth), Math.ceil(pixelEnd));
  if (clampedEnd <= clampedStart) return;

  ctx.save();
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = lineWidth;

  if (samplesPerPixel >= 1) {
    ctx.beginPath();
    for (let x = clampedStart; x < clampedEnd; x++) {
      const sampleStart =
        (viewStartTime + (x / cssWidth) * viewDuration - clipStartTime) * sampleRate;
      const sampleEnd =
        (viewStartTime + ((x + 1) / cssWidth) * viewDuration - clipStartTime) * sampleRate;

      if (sampleEnd <= 0 || sampleStart >= totalSamples) continue;

      const iStart = Math.max(0, Math.floor(sampleStart));
      const iEnd = Math.min(totalSamples, Math.max(iStart + 1, Math.ceil(sampleEnd)));
      if (iStart >= iEnd) continue;

      let min = Infinity;
      let max = -Infinity;

      for (let ch = 0; ch < channels.length; ch++) {
        const data = channels[ch];
        for (let i = iStart; i < iEnd; i++) {
          const sample = data[i];
          if (sample < min) min = sample;
          if (sample > max) max = sample;
        }
      }

      if (min === Infinity || max === -Infinity) continue;

      const zoomedMin = clampUnit(min * zoom);
      const zoomedMax = clampUnit(max * zoom);
      const yMax = centerY - zoomedMax * amp;
      const yMin = centerY - zoomedMin * amp;
      const px = x + 0.5;

      ctx.moveTo(px, yMax);
      ctx.lineTo(px, Math.abs(yMin - yMax) < 0.75 ? yMax + 0.75 : yMin);
    }
    ctx.stroke();
  } else {
    // Deep zoom (< 1 sample per pixel): draw linearly interpolated waveform per channel
    // so multi-channel content is preserved and curves remain smooth.
    const pixelsPerSample = 1 / samplesPerPixel;
    const chCount = channels.length;
    const baseAlpha = ctx.globalAlpha;

    for (let ch = 0; ch < chCount; ch++) {
      const data = channels[ch];
      if (chCount > 1) {
        ctx.globalAlpha = baseAlpha * (ch === 0 ? 0.9 : 0.6);
      }

      ctx.beginPath();
      let started = false;
      for (let x = clampedStart; x <= clampedEnd; x++) {
        const samplePos =
          (viewStartTime + (x / cssWidth) * viewDuration - clipStartTime) * sampleRate;

        if (samplePos < 0 || samplePos > totalSamples - 1) {
          started = false;
          continue;
        }

        const sample = totalSamples === 1 ? data[0] : getInterpolatedSample(data, samplePos);
        const y = centerY - clampUnit(sample * zoom) * amp;

        if (!started) {
          ctx.moveTo(x, y);
          started = true;
        } else {
          ctx.lineTo(x, y);
        }
      }
      ctx.stroke();

      // At extreme zoom, mark individual discrete sample points.
      if (drawSampleDots && pixelsPerSample >= 6) {
        const firstSamplePos =
          (viewStartTime + (clampedStart / cssWidth) * viewDuration - clipStartTime) * sampleRate;
        const lastSamplePos =
          (viewStartTime + (clampedEnd / cssWidth) * viewDuration - clipStartTime) * sampleRate;
        const sStart = Math.max(0, Math.floor(firstSamplePos));
        const sEnd = Math.min(totalSamples - 1, Math.ceil(lastSamplePos));
        const radius = pixelsPerSample >= 16 ? 3 : 2;

        ctx.beginPath();
        for (let i = sStart; i <= sEnd; i++) {
          const timeAtSample = clipStartTime + i / sampleRate;
          const sx = ((timeAtSample - viewStartTime) / viewDuration) * cssWidth;
          const sy = centerY - clampUnit(data[i] * zoom) * amp;
          ctx.moveTo(sx + radius, sy);
          ctx.arc(sx, sy, radius, 0, Math.PI * 2);
        }
        ctx.fill();
      }
    }

    ctx.globalAlpha = baseAlpha;
  }

  ctx.restore();
}

function drawRoundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number
): void {
  const r = Math.max(0, Math.min(radius, width / 2, height / 2));
  ctx.beginPath();
  if (typeof ctx.roundRect === 'function') {
    ctx.roundRect(x, y, width, height, r);
    return;
  }
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + width - r, y);
  ctx.quadraticCurveTo(x + width, y, x + width, y + r);
  ctx.lineTo(x + width, y + height - r);
  ctx.quadraticCurveTo(x + width, y + height, x + width - r, y + height);
  ctx.lineTo(x + r, y + height);
  ctx.quadraticCurveTo(x, y + height, x, y + height - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

export function drawWaveform({
  canvas,
  buffer,
  viewStartTime,
  viewEndTime,
  isMain = false,
  rulerHeight = 20,
  verticalZoom = 1,
  accentColor = '#1a73e8',
}: DrawWaveformOptions): void {
  const prepared = prepareHiDpiCanvas(canvas);
  if (!prepared) return;

  const { ctx, width: cssWidth, height: cssHeight } = prepared;
  const actualRulerHeight = isMain ? rulerHeight : 0;
  const waveformHeight = Math.max(0, cssHeight - actualRulerHeight);
  const viewDuration = viewEndTime - viewStartTime;

  ctx.clearRect(0, 0, cssWidth, cssHeight);
  if (viewDuration <= 0 || waveformHeight <= 0) return;

  // Ruler and vertical grid lines for main track
  if (isMain) {
    const tickInterval = getTickInterval(viewDuration);
    const precision = tickInterval < 0.01 ? 3 : tickInterval < 0.1 ? 2 : 1;
    const minLabelSpacing = precision >= 2 ? 56 : 48;
    const firstIndex = Math.ceil(viewStartTime / tickInterval);
    const lastIndex = Math.floor(viewEndTime / tickInterval);

    ctx.strokeStyle = '#e5e7eb';
    ctx.lineWidth = 1;
    ctx.fillStyle = '#6b7280';
    ctx.font = '10px system-ui, -apple-system, sans-serif';
    ctx.textBaseline = 'bottom';

    ctx.beginPath();
    let lastLabelX = -Infinity;
    for (let i = firstIndex; i <= lastIndex; i++) {
      const t = i * tickInterval;
      if (t < viewStartTime || t > viewEndTime) continue;
      const x = ((t - viewStartTime) / viewDuration) * cssWidth;
      const alignedX = Math.round(x) + 0.5;
      ctx.moveTo(alignedX, 0);
      ctx.lineTo(alignedX, cssHeight);

      if (x - lastLabelX >= minLabelSpacing) {
        ctx.fillText(formatRulerTime(t, precision), x + 3, actualRulerHeight - 5);
        lastLabelX = x;
      }
    }

    const rulerY = Math.round(actualRulerHeight) + 0.5;
    ctx.moveTo(0, rulerY);
    ctx.lineTo(cssWidth, rulerY);
    ctx.stroke();
  }

  // Center zero-crossing reference line
  const centerY = Math.round(actualRulerHeight + waveformHeight / 2) + 0.5;
  ctx.strokeStyle = 'rgba(148, 163, 184, 0.4)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(0, centerY);
  ctx.lineTo(cssWidth, centerY);
  ctx.stroke();

  const channels = getAllChannels(buffer);
  drawChannelEnvelope({
    ctx,
    channels,
    totalSamples: buffer.length,
    sampleRate: buffer.sampleRate,
    viewStartTime,
    viewDuration,
    clipStartTime: 0,
    pixelStart: 0,
    pixelEnd: cssWidth,
    cssWidth,
    topY: actualRulerHeight,
    height: waveformHeight,
    verticalZoom,
    color: accentColor,
    lineWidth: 1.15,
    drawSampleDots: true,
  });
}

export function drawSecondaryWaveform(
  canvas: HTMLCanvasElement,
  placedClips: PlacedClip[],
  viewStartTime: number,
  viewEndTime: number,
  options?: DrawSecondaryWaveformOptions
): void {
  const prepared = prepareHiDpiCanvas(canvas);
  if (!prepared) return;

  const { ctx, width: cssWidth, height: cssHeight } = prepared;
  const viewDuration = viewEndTime - viewStartTime;
  const verticalZoom = options?.verticalZoom ?? 1;
  const selectedClipId = options?.selectedClipId ?? null;

  ctx.clearRect(0, 0, cssWidth, cssHeight);
  if (viewDuration <= 0) return;

  // Center reference line
  const centerY = Math.round(cssHeight / 2) + 0.5;
  ctx.strokeStyle = 'rgba(148, 163, 184, 0.45)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(0, centerY);
  ctx.lineTo(cssWidth, centerY);
  ctx.stroke();

  const boxTop = 3;
  const boxHeight = Math.max(6, cssHeight - 6);

  placedClips.forEach((pClip) => {
    const clipStart = pClip.startTime;
    const clipEnd = pClip.startTime + pClip.buffer.duration;
    if (clipEnd <= viewStartTime || clipStart >= viewEndTime || pClip.buffer.length === 0) {
      return;
    }

    const startX = ((clipStart - viewStartTime) / viewDuration) * cssWidth;
    const endX = ((clipEnd - viewStartTime) / viewDuration) * cssWidth;
    const visibleStartX = Math.max(0, startX);
    const visibleEndX = Math.min(cssWidth, endX);
    const rectWidth = Math.max(2, visibleEndX - visibleStartX);

    const hue = ((pClip.id % 360) + 360) % 360;
    const isSelected = selectedClipId !== null && pClip.id === selectedClipId;
    const waveColor = `hsl(${hue}, 65%, ${isSelected ? 40 : 48}%)`;

    // Clip background & border
    ctx.save();
    drawRoundedRectPath(ctx, visibleStartX, boxTop, rectWidth, boxHeight, 5);
    ctx.fillStyle = isSelected
      ? `hsla(${hue}, 75%, 52%, 0.22)`
      : `hsla(${hue}, 65%, 52%, 0.11)`;
    ctx.fill();

    // Clip waveform strictly inside the clip container
    ctx.save();
    ctx.clip();
    const channels = getAllChannels(pClip.buffer);
    drawChannelEnvelope({
      ctx,
      channels,
      totalSamples: pClip.buffer.length,
      sampleRate: pClip.buffer.sampleRate,
      viewStartTime,
      viewDuration,
      clipStartTime: clipStart,
      pixelStart: visibleStartX,
      pixelEnd: visibleEndX,
      cssWidth,
      topY: boxTop + 2,
      height: Math.max(2, boxHeight - 4),
      verticalZoom,
      color: waveColor,
      lineWidth: 1.1,
      drawSampleDots: false,
    });
    ctx.restore();

    // Border drawn on top so edges stay crisp
    drawRoundedRectPath(
      ctx,
      visibleStartX + 0.5,
      boxTop + 0.5,
      Math.max(1, rectWidth - 1),
      Math.max(1, boxHeight - 1),
      5
    );
    ctx.strokeStyle = isSelected
      ? `hsla(${hue}, 82%, 38%, 0.95)`
      : `hsla(${hue}, 65%, 42%, 0.5)`;
    ctx.lineWidth = isSelected ? 2 : 1;
    ctx.stroke();

    if (isSelected) {
      drawRoundedRectPath(ctx, visibleStartX, boxTop, rectWidth, boxHeight, 5);
      ctx.strokeStyle = `hsla(${hue}, 90%, 45%, 0.35)`;
      ctx.lineWidth = 4;
      ctx.stroke();
    }

    ctx.restore();
  });
}

export function drawMinimapWaveform(
  canvas: HTMLCanvasElement,
  buffer: AudioBuffer,
  color = '#1a73e8'
): void {
  const prepared = prepareHiDpiCanvas(canvas);
  if (!prepared) return;

  const { ctx, width: cssWidth, height: cssHeight } = prepared;
  ctx.clearRect(0, 0, cssWidth, cssHeight);

  if (buffer.length === 0 || buffer.duration <= 0) return;

  const centerY = Math.round(cssHeight / 2) + 0.5;
  ctx.strokeStyle = 'rgba(148, 163, 184, 0.35)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(0, centerY);
  ctx.lineTo(cssWidth, centerY);
  ctx.stroke();

  const channels = getAllChannels(buffer);
  const padY = Math.min(2, cssHeight * 0.08);
  drawChannelEnvelope({
    ctx,
    channels,
    totalSamples: buffer.length,
    sampleRate: buffer.sampleRate,
    viewStartTime: 0,
    viewDuration: buffer.duration,
    clipStartTime: 0,
    pixelStart: 0,
    pixelEnd: cssWidth,
    cssWidth,
    topY: padY,
    height: Math.max(2, cssHeight - padY * 2),
    verticalZoom: 1,
    color,
    lineWidth: 1,
    drawSampleDots: false,
  });
}
