import { create } from 'zustand';
import type {
  AudioClip,
  PlacedClip,
  TrackState,
  Settings,
  Segment,
  EqSettings,
  TrackHeightMode,
  ToastMessage,
  ExportRequest,
} from '../types/audio';
import { DEFAULT_EQ_SETTINGS, createEqFilterChain } from '../utils/audioEqualizer';

const SETTINGS_STORAGE_KEY = 'soundCutSettings';
const TOAST_AUTO_DISMISS_MS = 3500;
const MAX_TOASTS = 5;

const defaultTrackState: TrackState = {
  buffer: null,
  viewStartTime: 0,
  viewEndTime: 0,
  selectionStart: 0,
  selectionEnd: 0,
  isDragging: false,
  dragStartSeconds: 0,
  sourceNode: null,
  playbackStartTime: 0,
  playbackOffset: 0,
};

export const DEFAULT_SETTINGS: Settings = {
  shortcuts: {
    play: ' ',
    preview: 'p',
    extract: 't',
    keep: 's',
    amplify: 'a',
    cutout: 'c',
    speed1: '1',
    speed15: '2',
    speed2: '3',
    toggleClips: 'x',
    zoomIn: '+',
    zoomOut: '-',
    zoomReset: '0',
  },
  seekStep: 1.0,
  mobileModalMode: false,
  showHoverHz: false,
};

const cloneEqSettings = (eq: EqSettings): EqSettings => ({
  ...eq,
  bands: eq.bands.map((band) => ({ ...band })),
});

const clampNumber = (value: number, min: number, max: number, fallback: number): number => {
  if (!Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, value));
};

const disconnectNodes = (nodes: AudioNode[]): void => {
  nodes.forEach((node) => {
    try {
      node.disconnect();
    } catch {
      // Ignore already disconnected nodes
    }
  });
};

const stopAndDisconnectSources = (nodes: AudioBufferSourceNode[]): void => {
  nodes.forEach((node) => {
    try {
      node.stop();
    } catch {
      // Ignore nodes that have not started or already stopped
    }
    try {
      node.disconnect();
    } catch {
      // Ignore already disconnected nodes
    }
  });
};

let nextToastId = 1;
const toastTimers = new Map<number, ReturnType<typeof setTimeout>>();

export function loadSettings(): Settings {
  const base: Settings = {
    ...DEFAULT_SETTINGS,
    shortcuts: { ...DEFAULT_SETTINGS.shortcuts },
  };

  if (typeof window === 'undefined' || !window.localStorage) {
    return base;
  }

  try {
    const raw = window.localStorage.getItem(SETTINGS_STORAGE_KEY);
    if (!raw) return base;

    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return base;
    }

    const record = parsed as Record<string, unknown>;
    const rawShortcuts =
      record.shortcuts && typeof record.shortcuts === 'object' && !Array.isArray(record.shortcuts)
        ? (record.shortcuts as Record<string, unknown>)
        : {};

    const mergedShortcuts: Settings['shortcuts'] = { ...DEFAULT_SETTINGS.shortcuts };
    (Object.keys(DEFAULT_SETTINGS.shortcuts) as Array<keyof Settings['shortcuts']>).forEach((key) => {
      const value = rawShortcuts[key];
      if (typeof value === 'string' && value.length > 0) {
        mergedShortcuts[key] = value;
      }
    });

    const seekStep =
      typeof record.seekStep === 'number' && Number.isFinite(record.seekStep) && record.seekStep > 0
        ? record.seekStep
        : DEFAULT_SETTINGS.seekStep;

    return {
      shortcuts: mergedShortcuts,
      seekStep,
      mobileModalMode:
        typeof record.mobileModalMode === 'boolean'
          ? record.mobileModalMode
          : DEFAULT_SETTINGS.mobileModalMode,
      showHoverHz:
        typeof record.showHoverHz === 'boolean'
          ? record.showHoverHz
          : DEFAULT_SETTINGS.showHoverHz,
    };
  } catch {
    return base;
  }
}

type SettingsUpdate = Partial<Omit<Settings, 'shortcuts'>> & {
  shortcuts?: Partial<Settings['shortcuts']>;
};

interface AudioStore {
  // Global & AudioContext
  audioContext: AudioContext | null;
  initAudioContext: () => void;
  originalFileName: string;
  setOriginalFileName: (name: string) => void;

  // App States
  isLoading: boolean;
  statusMessage: string;
  setLoading: (isLoading: boolean, message?: string) => void;

  // Main Track
  mainTrack: TrackState;
  updateMainTrack: (updates: Partial<TrackState>) => void;

  // Secondary Track (Mixer)
  placedClips: PlacedClip[];
  setPlacedClips: (clips: PlacedClip[] | ((prev: PlacedClip[]) => PlacedClip[])) => void;
  mixerVolume: number;
  setMixerVolume: (v: number) => void;
  mixerMuted: boolean;
  setMixerMuted: (muted: boolean) => void;

  // Clips Panel
  clips: AudioClip[];
  setClips: (clips: AudioClip[] | ((prev: AudioClip[]) => AudioClip[])) => void;
  activeInsertClipId: number | null;
  setActiveInsertClipId: (id: number | null) => void;

  // Modal Editor Track
  modalTrack: TrackState & { editingClipId: number | null };
  updateModalTrack: (updates: Partial<TrackState & { editingClipId: number | null }>) => void;

  // View & Display Controls
  verticalZoom: number;
  setVerticalZoom: (z: number) => void;
  trackHeight: TrackHeightMode;
  setTrackHeight: (h: TrackHeightMode) => void;
  loopPlayback: boolean;
  setLoopPlayback: (loop: boolean) => void;

  // Equalizer
  eqSettings: EqSettings;
  updateEqSettings: (updates: Partial<EqSettings>) => void;
  resetEqSettings: () => void;
  activeEqNodes: AudioNode[];

  // Toasts
  toasts: ToastMessage[];
  addToast: (type: ToastMessage['type'], message: string) => void;
  removeToast: (id: number) => void;

  // Export Modal Request
  exportRequest: ExportRequest | null;
  openExportModal: (req: ExportRequest) => void;
  closeExportModal: () => void;

  // Extension Features
  globalHoverTime: number | null;
  setGlobalHoverTime: (time: number | null) => void;
  globalHoverHz: number | null;
  setGlobalHoverHz: (hz: number | null) => void;
  showClipsModal: boolean;
  setShowClipsModal: (show: boolean) => void;
  showMixerOnMain: boolean;
  setShowMixerOnMain: (show: boolean) => void;
  showAllSearchTargets: boolean;
  setShowAllSearchTargets: (show: boolean) => void;

  // History for Undo/Redo
  mainTrackHistory: AudioBuffer[];
  mainTrackRedoHistory: AudioBuffer[];
  pushHistory: (buffer: AudioBuffer) => void;
  undo: () => void;
  redo: () => void;

  // Search & Segments
  foundSegments: Segment[];
  currentSegmentIndex: number;
  setSegmentsState: (segments: Segment[], index: number) => void;

  // Playback Control
  activePlaybackNodes: AudioBufferSourceNode[];
  setActivePlaybackNodes: (nodes: AudioBufferSourceNode[]) => void;
  currentPlaybackSpeed: number;
  setPlaybackSpeed: (speed: number) => void;
  speedLastUpdate: number;
  speedAccumulatedTime: number;
  setSpeedTracking: (lastUpdate: number, accTime: number) => void;
  isPlayingMixed: boolean;
  setIsPlayingMixed: (isMixed: boolean) => void;

  // Settings
  settings: Settings;
  updateSettings: (newSettings: SettingsUpdate) => void;

  // Functions
  resetApp: () => void;
  toggleMainPlayback: () => void;
}

export const useAudioStore = create<AudioStore>((set, get) => ({
  audioContext: null,
  initAudioContext: () => {
    if (!get().audioContext) {
      try {
        const AudioContextCtor =
          window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (!AudioContextCtor) {
          throw new Error('Web Audio API unavailable');
        }
        const ctx = new AudioContextCtor();
        set({ audioContext: ctx });

        const resumeContext = () => {
          if (ctx.state === 'suspended') {
            ctx.resume().catch(() => {});
          }
          document.body.removeEventListener('click', resumeContext);
          document.body.removeEventListener('touchstart', resumeContext);
        };
        document.body.addEventListener('click', resumeContext);
        document.body.addEventListener('touchstart', resumeContext, { passive: true });
      } catch {
        const message = '您的瀏覽器不支援 Web Audio API。';
        get().addToast('error', message);
      }
    }
  },
  originalFileName: '',
  setOriginalFileName: (name) => set({ originalFileName: name }),

  isLoading: false,
  statusMessage: '',
  setLoading: (isLoading, message = '') => set({ isLoading, statusMessage: message }),

  mainTrack: { ...defaultTrackState },
  updateMainTrack: (updates) =>
    set((state) => ({ mainTrack: { ...state.mainTrack, ...updates } })),

  placedClips: [],
  setPlacedClips: (clips) =>
    set((state) => ({
      placedClips: typeof clips === 'function' ? clips(state.placedClips) : clips,
    })),
  mixerVolume: 1.0,
  setMixerVolume: (v) => set({ mixerVolume: clampNumber(v, 0, 2.0, 1.0) }),
  mixerMuted: false,
  setMixerMuted: (muted) => set({ mixerMuted: muted }),

  clips: [],
  setClips: (clips) =>
    set((state) => ({
      clips: typeof clips === 'function' ? clips(state.clips) : clips,
    })),
  activeInsertClipId: null,
  setActiveInsertClipId: (id) => set({ activeInsertClipId: id }),

  modalTrack: { ...defaultTrackState, editingClipId: null },
  updateModalTrack: (updates) =>
    set((state) => ({ modalTrack: { ...state.modalTrack, ...updates } })),

  verticalZoom: 1.0,
  setVerticalZoom: (z) => set({ verticalZoom: clampNumber(z, 0.5, 8.0, 1.0) }),
  trackHeight: 'normal',
  setTrackHeight: (h) => set({ trackHeight: h }),
  loopPlayback: false,
  setLoopPlayback: (loop) => set({ loopPlayback: loop }),

  eqSettings: cloneEqSettings(DEFAULT_EQ_SETTINGS),
  updateEqSettings: (updates) =>
    set((state) => ({
      eqSettings: {
        ...state.eqSettings,
        ...updates,
        bands: updates.bands
          ? updates.bands.map((band) => ({ ...band }))
          : state.eqSettings.bands,
      },
    })),
  resetEqSettings: () => set({ eqSettings: cloneEqSettings(DEFAULT_EQ_SETTINGS) }),
  activeEqNodes: [],

  toasts: [],
  addToast: (type, message) => {
    const id = nextToastId++;
    const newToast: ToastMessage = { id, type, message };

    set((state) => {
      const next = [...state.toasts, newToast];
      if (next.length > MAX_TOASTS) {
        const dropped = next.splice(0, next.length - MAX_TOASTS);
        dropped.forEach((t) => {
          const timer = toastTimers.get(t.id);
          if (timer) {
            clearTimeout(timer);
            toastTimers.delete(t.id);
          }
        });
      }
      return { toasts: next };
    });

    const timer = setTimeout(() => {
      toastTimers.delete(id);
      get().removeToast(id);
    }, TOAST_AUTO_DISMISS_MS);
    toastTimers.set(id, timer);
  },
  removeToast: (id) => {
    const timer = toastTimers.get(id);
    if (timer) {
      clearTimeout(timer);
      toastTimers.delete(id);
    }
    set((state) => ({
      toasts: state.toasts.filter((toast) => toast.id !== id),
    }));
  },

  exportRequest: null,
  openExportModal: (req) => set({ exportRequest: req }),
  closeExportModal: () => set({ exportRequest: null }),

  foundSegments: [],
  currentSegmentIndex: -1,
  setSegmentsState: (segments, index) => set({ foundSegments: segments, currentSegmentIndex: index }),

  // Extension features implementations
  globalHoverTime: null,
  setGlobalHoverTime: (time) => set({ globalHoverTime: time }),
  globalHoverHz: null,
  setGlobalHoverHz: (hz) => set({ globalHoverHz: hz }),
  showClipsModal: false,
  setShowClipsModal: (show) => set({ showClipsModal: show }),
  showMixerOnMain: false,
  setShowMixerOnMain: (show) => set({ showMixerOnMain: show }),
  showAllSearchTargets: false,
  setShowAllSearchTargets: (show) => set({ showAllSearchTargets: show }),

  mainTrackHistory: [],
  mainTrackRedoHistory: [],
  pushHistory: (buffer) =>
    set((state) => {
      // Keep max 10 steps to prevent OOM
      const newHistory = [...state.mainTrackHistory, buffer].slice(-10);
      return { mainTrackHistory: newHistory, mainTrackRedoHistory: [] };
    }),
  undo: () =>
    set((state) => {
      if (state.mainTrackHistory.length === 0 || !state.mainTrack.buffer) return state;
      const prevBuffer = state.mainTrackHistory[state.mainTrackHistory.length - 1];
      const newHistory = state.mainTrackHistory.slice(0, -1);
      const newRedo = [state.mainTrack.buffer, ...state.mainTrackRedoHistory];
      return {
        mainTrackHistory: newHistory,
        mainTrackRedoHistory: newRedo,
        mainTrack: {
          ...state.mainTrack,
          buffer: prevBuffer,
          selectionStart: 0,
          selectionEnd: prevBuffer.duration,
          viewStartTime: 0,
          viewEndTime: prevBuffer.duration,
        },
      };
    }),
  redo: () =>
    set((state) => {
      if (state.mainTrackRedoHistory.length === 0 || !state.mainTrack.buffer) return state;
      const nextBuffer = state.mainTrackRedoHistory[0];
      const newRedo = state.mainTrackRedoHistory.slice(1);
      const newHistory = [...state.mainTrackHistory, state.mainTrack.buffer];
      return {
        mainTrackHistory: newHistory,
        mainTrackRedoHistory: newRedo,
        mainTrack: {
          ...state.mainTrack,
          buffer: nextBuffer,
          selectionStart: 0,
          selectionEnd: nextBuffer.duration,
          viewStartTime: 0,
          viewEndTime: nextBuffer.duration,
        },
      };
    }),

  activePlaybackNodes: [],
  setActivePlaybackNodes: (nodes) => set({ activePlaybackNodes: nodes }),
  currentPlaybackSpeed: 1.0,
  setPlaybackSpeed: (speed) => {
    const safeSpeed = clampNumber(speed, 0.25, 4.0, 1.0);
    const state = get();
    const {
      audioContext,
      activePlaybackNodes,
      currentPlaybackSpeed,
      speedLastUpdate,
      speedAccumulatedTime,
    } = state;

    if (audioContext && activePlaybackNodes.length > 0) {
      const now = audioContext.currentTime;
      const accumulated = speedAccumulatedTime + (now - speedLastUpdate) * currentPlaybackSpeed;
      activePlaybackNodes.forEach((node) => {
        try {
          node.playbackRate.value = safeSpeed;
        } catch {
          // Ignore ended or disconnected nodes
        }
      });
      set({
        currentPlaybackSpeed: safeSpeed,
        speedLastUpdate: now,
        speedAccumulatedTime: accumulated,
      });
    } else {
      set({ currentPlaybackSpeed: safeSpeed });
    }
  },
  speedLastUpdate: 0,
  speedAccumulatedTime: 0,
  setSpeedTracking: (lastUpdate, accTime) =>
    set({ speedLastUpdate: lastUpdate, speedAccumulatedTime: accTime }),
  isPlayingMixed: false,
  setIsPlayingMixed: (isMixed) => set({ isPlayingMixed: isMixed }),

  settings: loadSettings(),
  updateSettings: (newSettings) =>
    set((state) => {
      const updated: Settings = {
        ...state.settings,
        ...newSettings,
        shortcuts: {
          ...state.settings.shortcuts,
          ...(newSettings.shortcuts ?? {}),
        },
      };
      try {
        localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(updated));
      } catch {
        // Ignore storage errors (private browsing / quota exceeded)
      }
      return { settings: updated };
    }),

  resetApp: () => {
    const state = get();
    stopAndDisconnectSources(state.activePlaybackNodes);
    disconnectNodes(state.activeEqNodes);
    set({
      mainTrack: { ...defaultTrackState },
      modalTrack: { ...defaultTrackState, editingClipId: null },
      clips: [],
      placedClips: [],
      activeInsertClipId: null,
      foundSegments: [],
      currentSegmentIndex: -1,
      isPlayingMixed: false,
      activePlaybackNodes: [],
      activeEqNodes: [],
      mainTrackHistory: [],
      mainTrackRedoHistory: [],
      exportRequest: null,
    });
  },

  toggleMainPlayback: () => {
    const state = get();
    const ctx = state.audioContext;
    const buffer = state.mainTrack.buffer;
    if (!ctx || !buffer) return;

    if (state.mainTrack.sourceNode || state.activePlaybackNodes.length > 0) {
      stopAndDisconnectSources(state.activePlaybackNodes);
      disconnectNodes(state.activeEqNodes);
      set({ activePlaybackNodes: [], activeEqNodes: [], isPlayingMixed: false });
      state.updateMainTrack({ sourceNode: null });
      return;
    }

    if (ctx.state === 'suspended') {
      ctx.resume().catch(() => {});
    }

    const totalDuration = buffer.duration;
    let selStart = clampNumber(state.mainTrack.selectionStart, 0, totalDuration, 0);
    let selEnd = clampNumber(state.mainTrack.selectionEnd, 0, totalDuration, totalDuration);
    if (selEnd < selStart) {
      [selStart, selEnd] = [selEnd, selStart];
    }

    let duration = selEnd - selStart;
    const useLoop = state.loopPlayback;

    if (useLoop) {
      if (duration <= 0.001) {
        selStart = 0;
        selEnd = totalDuration;
        duration = totalDuration;
      }
    } else if (duration <= 0.001) {
      duration = totalDuration - selStart;
    }

    if (duration <= 0) return;

    const sourceNode = ctx.createBufferSource();
    sourceNode.buffer = buffer;

    let eqNodes: AudioNode[] = [];
    try {
      if (state.eqSettings.enabled) {
        const eqChain = createEqFilterChain(ctx, state.eqSettings);
        sourceNode.connect(eqChain.input);
        eqChain.output.connect(ctx.destination);
        eqNodes = Array.from(new Set<AudioNode>([eqChain.input, eqChain.output, ...eqChain.filters]));
      } else {
        sourceNode.connect(ctx.destination);
      }

      // Manage ended state carefully
      sourceNode.onended = () => {
        const curState = get();
        if (curState.mainTrack.sourceNode === sourceNode) {
          disconnectNodes(eqNodes);
          try {
            sourceNode.disconnect();
          } catch {
            // Ignore already disconnected node
          }
          set({ activePlaybackNodes: [], activeEqNodes: [], isPlayingMixed: false });
          curState.updateMainTrack({ sourceNode: null });
        }
      };

      const startTime = ctx.currentTime;
      sourceNode.playbackRate.value = state.currentPlaybackSpeed;

      state.updateMainTrack({
        sourceNode,
        playbackStartTime: startTime,
        playbackOffset: selStart,
      });
      set({
        activePlaybackNodes: [sourceNode],
        activeEqNodes: eqNodes,
        isPlayingMixed: false,
      });
      state.setSpeedTracking(startTime, 0);

      if (useLoop) {
        sourceNode.loop = true;
        sourceNode.loopStart = selStart;
        sourceNode.loopEnd = selEnd;
        sourceNode.start(0, selStart);
      } else {
        sourceNode.start(0, selStart, duration);
      }
    } catch (error) {
      disconnectNodes(eqNodes);
      try {
        sourceNode.disconnect();
      } catch {
        // Ignore already disconnected node
      }
      set({ activePlaybackNodes: [], activeEqNodes: [], isPlayingMixed: false });
      state.updateMainTrack({ sourceNode: null });
      state.addToast('error', error instanceof Error ? `播放失敗：${error.message}` : '音訊播放失敗。');
    }
  },
}));
