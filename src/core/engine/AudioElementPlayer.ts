// ============================================================
// AudioElementPlayer —— 基于 <audio> 元素的播放器(iOS 息屏可靠)
//
// 配合 OfflineRenderer 预渲染:timeline → AudioBuffer → WAV Blob
// → <audio> 元素。iOS 上 <audio> 息屏不会暂停(不同于 AudioContext),
// 配合 MediaSession API 实现锁屏控制,这是纯 Web 唯一 100% 可靠路径。
//
// 接口尽量与 PlaybackEngine 兼容,便于 PlayerPage 复用 UI。
// ============================================================
import type { TimelineItem, Phase } from '@/core/types';
import { BPM_BOOST_DURATION, BPM_BOOST_AMOUNT } from '@/core/compiler/rules';
import { renderTimelineToBuffer } from '@/core/engine/OfflineRenderer';
import { audioBufferToWav } from '@/core/audio/wav';
import type { EngineDisplayState, EngineUpdateCallback } from '@/core/engine/PlaybackEngine';

export type { EngineDisplayState, EngineUpdateCallback };

export interface LoadOptions {
  timeline: TimelineItem[];
  snapCounts: Record<Phase, number>;
  snapVolume: number; // 0-1,渲染时固化到响指轨
  customSnapArrayBuffer?: ArrayBuffer;
  snapSeed?: number;
}

export class AudioElementPlayer {
  // ---- 公开状态(React 只读) ----
  isRunning = false;
  isPaused = false;
  totalElapsedMs = 0;

  private audio: HTMLAudioElement;
  private timeline: TimelineItem[] = [];
  private totalMs = 0;
  private blobUrl: string | null = null;

  private beatTimes: number[] = [];      // 预计算节拍绝对毫秒时刻
  private lastBeatIdx = -1;
  private rafId: number | null = null;

  private onUpdate: EngineUpdateCallback | null = null;
  private onFinished: (() => void) | null = null;
  private onBeatCallback?: () => void;

  constructor() {
    this.audio = new Audio();
    this.audio.preload = 'auto';
    this.audio.crossOrigin = 'anonymous';
    // iOS:即使锁屏也继续播放(配合 MediaSession)
    this.audio.setAttribute('playsinline', '');
    // 挂到 DOM(隐藏):iOS 某些版本要求 audio 在 DOM 才能播放/锁屏控制
    this.audio.style.display = 'none';
    if (typeof document !== 'undefined') document.body.appendChild(this.audio);
  }

  setOnUpdate(cb: EngineUpdateCallback): void { this.onUpdate = cb; }
  setOnFinished(cb: () => void): void { this.onFinished = cb; }
  setOnBeat(cb: () => void): void { this.onBeatCallback = cb; }

  /** 渲染 timeline → WAV → 装载到 audio 元素(不播放,播放需用户手势调 play()) */
  async load(opts: LoadOptions): Promise<void> {
    const { timeline, snapCounts, snapVolume, customSnapArrayBuffer, snapSeed } = opts;
    this.timeline = timeline;
    this.totalMs = computeTotalMs(timeline);
    this.beatTimes = computeBeatTimes(timeline);
    this.lastBeatIdx = -1;

    const buffer = await renderTimelineToBuffer({
      timeline, snapCounts, snapVolume, customSnapArrayBuffer, snapSeed,
    });
    const wavBlob = audioBufferToWav(buffer);
    if (this.blobUrl) URL.revokeObjectURL(this.blobUrl);
    this.blobUrl = URL.createObjectURL(wavBlob);
    this.audio.src = this.blobUrl;
  }

  /** 开始/继续播放。iOS 必须在用户手势调用栈内调用。 */
  async play(): Promise<void> {
    if (!this.audio.src) return;
    this.isRunning = true;
    this.isPaused = false;
    try {
      await this.audio.play();
    } catch (e) {
      console.warn('[AudioElementPlayer] play() 被阻止(需用户手势)', e);
      this.isRunning = false;
      throw e;
    }
    this.startRafLoop();
    this.setupMediaSession();
    this.updateMediaSessionState();
  }

  pause(): void {
    if (!this.isRunning) return;
    this.isPaused = true;
    this.audio.pause();
    this.stopRafLoop();
    this.updateMediaSessionState();
    this.emitUpdate();
  }

  /** toggle 辅助 */
  togglePause(): void {
    if (this.isPaused) void this.play();
    else this.pause();
  }

  resume(): void { void this.play(); }

  seek(targetMs: number): void {
    const sec = Math.max(0, Math.min(targetMs / 1000, this.totalMs / 1000 - 0.05));
    this.audio.currentTime = sec;
    // 重置节拍脉冲索引:跳到不大于 sec 的最近节拍
    this.lastBeatIdx = -1;
    for (let i = 0; i < this.beatTimes.length; i++) {
      if (this.beatTimes[i] < targetMs) this.lastBeatIdx = i;
      else break;
    }
    this.emitUpdate();
    this.updateMediaSessionPosition();
  }

  stop(): void {
    this.isRunning = false;
    this.isPaused = false;
    this.audio.pause();
    this.audio.currentTime = 0;
    this.stopRafLoop();
    this.updateMediaSessionState();
  }

  destroy(): void {
    this.stop();
    this.teardownMediaSession();
    if (this.blobUrl) { URL.revokeObjectURL(this.blobUrl); this.blobUrl = null; }
    this.audio.removeAttribute('src');
    this.audio.load();
    try { this.audio.remove(); } catch { /* 忽略 */ }
  }

  get elapsed(): number {
    return this.audio.currentTime * 1000;
  }

  /** 设置整体音量 0-1(预渲染后响指音量已固化,此值影响整体) */
  setSnapVolume(v: number): void {
    this.audio.volume = Math.max(0, Math.min(1, v));
  }

  /** 总时长(秒),供 MediaSession positionState */
  getTotalDurationSec(): number { return this.totalMs / 1000; }

  // ================================================================
  // rAF 循环:驱动 onUpdate + 节拍脉冲(比 timeupdate 更流畅)
  // ================================================================
  private startRafLoop(): void {
    if (this.rafId !== null) return;
    const loop = () => {
      if (!this.isRunning || this.isPaused) return;
      this.totalElapsedMs = this.elapsed;
      // 节拍脉冲:检查是否跨过新节拍
      const curMs = this.totalElapsedMs;
      for (let i = this.lastBeatIdx + 1; i < this.beatTimes.length; i++) {
        if (this.beatTimes[i] <= curMs) {
          this.lastBeatIdx = i;
          this.onBeatCallback?.();
        } else break;
      }
      this.emitUpdateFromTime(curMs);
      this.rafId = requestAnimationFrame(loop);
    };
    this.rafId = requestAnimationFrame(loop);
  }

  private stopRafLoop(): void {
    if (this.rafId !== null) { cancelAnimationFrame(this.rafId); this.rafId = null; }
  }

  /** 按时间查 timeline 得当前 action/phase/remaining,推送显示状态 */
  private emitUpdateFromTime(curMs: number): void {
    let accMs = 0;
    let actionName = '';
    let phase: Phase = 'warmup';
    let remaining = 0;
    for (const item of this.timeline) {
      if (item.type === 'end') break;
      if (item.type === 'action' || item.type === 'rest') {
        const end = accMs + item.duration;
        if (curMs >= accMs && curMs < end) {
          actionName = item.type === 'action' ? item.name : '休息中';
          phase = item.phase;
          remaining = end - curMs;
          break;
        }
        accMs = end;
      }
    }
    this.onUpdate?.({
      actionName: actionName || '准备中',
      actionRemainingMs: remaining,
      totalElapsedMs: curMs,
      phase,
      isPaused: this.isPaused,
    });
    // 播放结束检测
    if (curMs >= this.totalMs && this.isRunning) {
      this.isRunning = false;
      this.stopRafLoop();
      this.updateMediaSessionState();
      this.onFinished?.();
    }
  }

  private emitUpdate(): void {
    this.emitUpdateFromTime(this.elapsed);
  }

  // ================================================================
  // MediaSession(iOS 锁屏控制)
  // ================================================================
  private setupMediaSession(): void {
    if (!('mediaSession' in navigator)) return;
    navigator.mediaSession.metadata = new MediaMetadata({
      title: '节奏按摩引导器',
      artist: 'Rhythm Guide',
      album: '节奏按摩',
      artwork: [
        { src: `${import.meta.env.BASE_URL}favicon.svg`, sizes: 'any', type: 'image/svg+xml' },
      ],
    });
    navigator.mediaSession.setActionHandler('play', () => { void this.play(); });
    navigator.mediaSession.setActionHandler('pause', () => this.pause());
    navigator.mediaSession.setActionHandler('stop', () => this.stop());
    navigator.mediaSession.setActionHandler('seekto', (d) => {
      if (d.seekTime != null) this.seek(d.seekTime * 1000);
    });
    navigator.mediaSession.setActionHandler('seekbackward', () => {
      this.seek(Math.max(0, this.elapsed - 10000));
    });
    navigator.mediaSession.setActionHandler('seekforward', () => {
      this.seek(this.elapsed + 10000);
    });
    this.updateMediaSessionPosition();
  }

  private updateMediaSessionState(): void {
    if (!('mediaSession' in navigator)) return;
    if (!this.isRunning) navigator.mediaSession.playbackState = 'none';
    else navigator.mediaSession.playbackState = this.isPaused ? 'paused' : 'playing';
  }

  private updateMediaSessionPosition(): void {
    if (!('mediaSession' in navigator)) return;
    const totalSec = this.getTotalDurationSec();
    if (totalSec <= 0) return;
    try {
      navigator.mediaSession.setPositionState({
        duration: totalSec,
        position: Math.min(this.elapsed / 1000, totalSec),
        playbackRate: 1,
      });
    } catch { /* 忽略 */ }
  }

  private teardownMediaSession(): void {
    if (!('mediaSession' in navigator)) return;
    navigator.mediaSession.playbackState = 'none';
    navigator.mediaSession.metadata = null;
  }
}

// ============================================================
// 工具:总时长 + 预计算节拍时刻
// ============================================================

function computeTotalMs(timeline: TimelineItem[]): number {
  let t = 0;
  for (const item of timeline) {
    if (item.type === 'end') break;
    if (item.type === 'action' || item.type === 'rest') t += item.duration;
  }
  return t;
}

/** 遍历 timeline 的 action,按 BPM 计算所有节拍绝对毫秒时刻(含 boost 提速) */
function computeBeatTimes(timeline: TimelineItem[]): number[] {
  const times: number[] = [];
  let accMs = 0;
  for (const item of timeline) {
    if (item.type === 'end') break;
    if (item.type === 'action') {
      const startMs = accMs;
      const endMs = accMs + item.duration;
      const intervalMs = 60000 / item.bpm;
      const boostStart = endMs - BPM_BOOST_DURATION;
      for (let t = startMs; t < endMs; t += intervalMs) {
        times.push(t);
        if (t >= boostStart) t += 60000 / (item.bpm + BPM_BOOST_AMOUNT) - intervalMs;
      }
    }
    if (item.type === 'action' || item.type === 'rest') accMs += item.duration;
  }
  return times;
}
