export interface AudioClip {
  id: number;
  name: string;
  buffer: AudioBuffer;
}

export interface PlacedClip {
  id: number;
  sourceClipId: number;
  buffer: AudioBuffer;
  startTime: number;
}

export interface TrackState {
  buffer: AudioBuffer | null;
  viewStartTime: number;
  viewEndTime: number;
  selectionStart: number;
  selectionEnd: number;
  isDragging: boolean;
  dragStartSeconds: number;
  sourceNode: AudioBufferSourceNode | null;
  playbackStartTime: number;
  playbackOffset: number;
}

export interface EqBand {
  id: string;
  label: string;
  frequency: number;
  type: BiquadFilterType;
  gain: number;
  q: number;
}

export interface EqSettings {
  enabled: boolean;
  preset: string;
  bands: EqBand[];
  highPassHz: number;
  lowPassHz: number;
}

export type TrackHeightMode = 'compact' | 'normal' | 'tall';

export interface ToastMessage {
  id: number;
  type: 'info' | 'success' | 'warning' | 'error';
  message: string;
}

export interface ExportRequest {
  mode: 'main' | 'selection' | 'mixed' | 'clip';
  clipId?: number;
  suggestedName?: string;
}

export interface Settings {
  shortcuts: {
    play: string;
    preview: string;
    extract: string;
    keep: string;
    amplify: string;
    cutout: string;
    speed1: string;
    speed15: string;
    speed2: string;
    toggleClips: string;
    zoomIn: string;
    zoomOut: string;
    zoomReset: string;
  };
  seekStep: number;
  mobileModalMode: boolean;
  showHoverHz: boolean;
}

export interface Segment {
  start: number;
  end: number;
}
