// ============================================================
// 全局状态 · Zustand store（精简版）
// 状态机：IDLE → COMPILING → READY → PLAYING → FINISHED
// 移除 v1 的 PAUSED 死状态（实际暂停由引擎层监听事件处理）
// ============================================================
import { create } from 'zustand';
import { compileSequence } from '@/core/compiler/compiler';
import {
  DEFAULT_PHASE_CONFIG,
  type ExcitementPoint,
  type Phase,
  type PhaseConfig,
  type TimelineItem,
  type UserPreferences,
} from '@/core/types';
import { ALL_ACTION_NAMES } from '@/lib/constants';
import { dbDelete, dbPut } from '@/storage/db';

// --- 状态机（移除 PAUSED 死状态） ---
export type AppState = 'IDLE' | 'COMPILING' | 'READY' | 'PLAYING' | 'FINISHED';

// --- 响指音频配置 ---
export type SnapSourceMode = 'default' | 'custom';

export interface SnapConfig {
  counts: Record<Phase, number>;
  sourceMode: SnapSourceMode;
  customFilename?: string; // 仅用于显示
}

// --- 各阶段休息范围（秒），key 为阶段名（warmup/core/sprint） ---
export type RestRanges = Record<string, { min: number; max: number }>;

// --- 默认响指各阶段次数 ---
export const DEFAULT_SNAP_COUNTS: Record<Phase, number> = {
  warmup: 0,
  core: 2,
  sprint_start: 1,
  sprint_accel: 1,
  sprint_peak: 1,
  climax: 2,
  afterglow: 1,
  cooldown: 0,
  landing: 0,
};

// --- 响指音量 / 配置的 localStorage 持久化（小数据，同 v1） ---
const SNAP_VOL_KEY = 'rmg-v2_snap_volume';
const SNAP_CFG_KEY = 'rmg-v2_snap_config';

function loadSnapVol(): number {
  try {
    const v = localStorage.getItem(SNAP_VOL_KEY);
    return v !== null ? Number(v) : 80;
  } catch {
    return 80;
  }
}

function loadSnapConfig(): SnapConfig {
  try {
    const raw = localStorage.getItem(SNAP_CFG_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<SnapConfig>;
      if (parsed && parsed.counts) {
        return {
          counts: { ...DEFAULT_SNAP_COUNTS, ...parsed.counts },
          sourceMode: parsed.sourceMode ?? 'default',
          customFilename: parsed.customFilename,
        };
      }
    }
  } catch {
    // 解析失败忽略
  }
  return { counts: { ...DEFAULT_SNAP_COUNTS }, sourceMode: 'default' };
}

function saveSnapConfig(cfg: SnapConfig): void {
  try {
    localStorage.setItem(SNAP_CFG_KEY, JSON.stringify(cfg));
  } catch {
    // 忽略配额异常
  }
}

// --- store 类型：状态字段 + actions ---
interface StoreState {
  appState: AppState;
  compiled: TimelineItem[] | null;
  totalDurationSec: number; // 用户层设定时长（秒）
  excitementPoints: ExcitementPoint[];
  selectedHistoryId: string | null;
  snapVolume: number;
  snapConfig: SnapConfig;
  snapCustomUploaded: boolean;
  restRanges: RestRanges;
  phaseConfig: PhaseConfig;
  enabledActions: Set<string>;

  compile: (durationSec: number, prefs: UserPreferences) => void;
  compilationDone: (timeline: TimelineItem[]) => void;
  startPlaying: () => void;
  pause: () => void;
  resume: () => void;
  stop: () => void;
  seek: (ms: number) => void;
  reset: () => void;
  setSnapVolume: (v: number) => void;
  setSnapConfig: (c: SnapConfig) => void;
  setSnapCustomUploaded: (b: boolean) => void;
  uploadSnapFileToStorage: (
    file: File,
  ) => Promise<{ filename: string; arrayBuffer: ArrayBuffer }>;
  resetSnapToDefault: () => Promise<void>;
  showHistoryDetail: (id: string) => void;
  setRestRanges: (r: RestRanges) => void;
  setPhaseConfig: (c: PhaseConfig) => void;
  setEnabledActions: (a: Set<string>) => void;
}

const DEFAULT_DURATION_SEC = 20 * 60;
const MAX_SNAP_BYTES = 5 * 1024 * 1024;
const SNAP_DB_KEY = 'snap-custom';

const initialSnapConfig = loadSnapConfig();

export const useAppStore = create<StoreState>()((set, get) => ({
  appState: 'IDLE',
  compiled: null,
  totalDurationSec: DEFAULT_DURATION_SEC,
  excitementPoints: [],
  selectedHistoryId: null,
  snapVolume: loadSnapVol(),
  snapConfig: initialSnapConfig,
  snapCustomUploaded: initialSnapConfig.sourceMode === 'custom',
  restRanges: {},
  phaseConfig: { enabled: new Set(DEFAULT_PHASE_CONFIG.enabled) },
  enabledActions: new Set<string>(ALL_ACTION_NAMES),

  // --- 编译：调用 compileSequence，失败则状态不变（交由调用方处理异常） ---
  compile: (durationSec, prefs) => {
    const { phaseConfig, enabledActions, restRanges } = get();
    const seq = compileSequence(
      durationSec * 1000,
      prefs,
      undefined,
      phaseConfig,
      enabledActions,
      undefined,
      undefined,
      restRanges,
    );
    set({
      appState: 'READY',
      compiled: seq.timeline,
      totalDurationSec: durationSec,
      excitementPoints: [],
    });
  },

  // --- 编译完成回调（也用于从历史加载 timeline） ---
  compilationDone: (timeline) =>
    set({ appState: 'READY', compiled: timeline, excitementPoints: [] }),

  // --- 开始播放（仅 READY 可进入） ---
  startPlaying: () =>
    set((s) => (s.appState === 'READY' ? { appState: 'PLAYING' } : {})),

  // --- 暂停 / 恢复：不进入 PAUSED 状态，实际暂停由引擎层监听事件处理 ---
  pause: () => {
    window.dispatchEvent(new CustomEvent('rhythm:pause'));
  },
  resume: () => {
    window.dispatchEvent(new CustomEvent('rhythm:resume'));
  },

  // --- 停止播放，进入终态 ---
  stop: () => set({ appState: 'FINISHED' }),

  // --- 跳转播放位置（由引擎层监听处理） ---
  seek: (ms) => {
    window.dispatchEvent(new CustomEvent('rhythm:seek', { detail: { ms } }));
  },

  // --- 重置回初始 ---
  reset: () =>
    set({
      appState: 'IDLE',
      compiled: null,
      totalDurationSec: DEFAULT_DURATION_SEC,
      excitementPoints: [],
      selectedHistoryId: null,
    }),

  // --- 响指音量 ---
  setSnapVolume: (v) => {
    try {
      localStorage.setItem(SNAP_VOL_KEY, String(v));
    } catch {
      // 忽略
    }
    set({ snapVolume: v });
  },

  // --- 响指配置 ---
  setSnapConfig: (c) => {
    saveSnapConfig(c);
    set({ snapConfig: c });
  },

  // --- 响指自定义上传标记 ---
  setSnapCustomUploaded: (b) => set({ snapCustomUploaded: b }),

  // --- 上传自定义响指音源到 IndexedDB（snapAudio store） ---
  uploadSnapFileToStorage: async (file) => {
    if (file.size > MAX_SNAP_BYTES) {
      throw new Error('文件过大，请限制 5MB 以内');
    }
    if (!file.type.startsWith('audio/')) {
      throw new Error('请上传音频文件');
    }
    const arrayBuffer = await file.arrayBuffer();
    await dbPut('snapAudio', {
      id: SNAP_DB_KEY,
      data: arrayBuffer,
      filename: file.name,
      size: file.size,
    });
    set((s) => ({
      snapCustomUploaded: true,
      snapConfig: { ...s.snapConfig, sourceMode: 'custom', customFilename: file.name },
    }));
    return { filename: file.name, arrayBuffer };
  },

  // --- 恢复默认响指音源 ---
  resetSnapToDefault: async () => {
    await dbDelete('snapAudio', SNAP_DB_KEY);
    set((s) => ({
      snapCustomUploaded: false,
      snapConfig: { ...s.snapConfig, sourceMode: 'default', customFilename: undefined },
    }));
  },

  // --- 选中历史详情（不切换 appState，由 UI 层决定展示方式） ---
  showHistoryDetail: (id) => set({ selectedHistoryId: id }),

  // --- 休息范围 / 阶段开关 / 动作开关 ---
  setRestRanges: (r) => set({ restRanges: r }),
  setPhaseConfig: (c) => set({ phaseConfig: c }),
  setEnabledActions: (a) => set({ enabledActions: a }),
}));
