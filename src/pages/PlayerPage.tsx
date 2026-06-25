// ============================================================
// PlayerPage —— 播放器页(梦幻粉浅色主题 · iOS 息屏可靠播放)
//
// 双模式:
// - 预渲染模式(≤30min):OfflineAudioContext 渲染整条 timeline
//   → WAV → <audio> 元素。iOS 息屏 100% 可靠,配合 MediaSession
//   锁屏控制。需用户手势触发 play()。
// - 实时模式(>30min):回退 PlaybackEngine + AudioContext 调度
//   (息屏可能被系统中断,仅作超长时长的兜底)。
//
// 已移除:主观高潮/余韵功能(与预渲染方案冲突,12h 不可渲染)。
// 保留:兴奋打点(独立 AudioContext,前台交互)、左滑手势、
// 空格暂停、进度条触摸 seek、阶段色块、节拍脉冲。
// ============================================================
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import {
  Pause, Play, Square, Zap, ChevronLeft, MoveHorizontal, Loader2,
} from 'lucide-react';
import { Button } from '@/ui/button';
import { useAppStore } from '@/state/store';
import { PlaybackEngine, type EngineDisplayState } from '@/core/engine/PlaybackEngine';
import { AudioElementPlayer } from '@/core/engine/AudioElementPlayer';
import { computePhaseSegments, type PhaseSegment } from '@/core/scheduler/segments';
import { PHASE_LABELS, PHASE_COLORS, formatMs } from '@/lib/constants';
import { saveProgress, clearProgress } from '@/storage/progress';
import { audioEngine } from '@/core/audio/engine';
import { useWakeLock } from '@/core/hooks/useWakeLock';
import { dbGet } from '@/storage/db';
import type { ExcitementPoint, TimelineItem } from '@/core/types';

// 预渲染上限:iOS 内存安全(30min × 44100 × 2ch × 2B ≈ 317MB)
const PRERENDER_LIMIT_MS = 30 * 60 * 1000;
const ONBOARDING_KEY = 'rhythm_player_onboarded_v5'; // v5:行为变更(移除右滑)
const SNAP_DB_KEY = 'snap-custom';

// ---- 触感反馈(桌面端静默降级) ----
function triggerHaptic(pattern: number | number[]): void {
  if (typeof navigator !== 'undefined' && 'vibrate' in navigator) {
    try { navigator.vibrate(pattern); } catch { /* 忽略 */ }
  }
}
function hasCompletedOnboarding(): boolean {
  try { return localStorage.getItem(ONBOARDING_KEY) === '1'; } catch { return false; }
}
function markOnboardingComplete(): void {
  try { localStorage.setItem(ONBOARDING_KEY, '1'); } catch { /* 忽略 */ }
}

// ============================================================
// ProgressBar —— 阶段色块 + 播放头 + 触摸拖拽 seek
// ============================================================
interface ProgressBarProps {
  segments: PhaseSegment[];
  elapsedMs: number;
  totalMs: number;
  onSeek: (ms: number) => void;
}

function ProgressBar({ segments, elapsedMs, totalMs, onSeek }: ProgressBarProps) {
  const trackRef = useRef<HTMLDivElement>(null);
  const draggingRef = useRef(false);

  const seekFromClientX = useCallback(
    (clientX: number) => {
      const el = trackRef.current;
      if (!el || totalMs <= 0) return;
      const rect = el.getBoundingClientRect();
      const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
      onSeek(ratio * totalMs);
    },
    [totalMs, onSeek],
  );

  const handlePointerDown = useCallback((e: ReactPointerEvent) => {
    draggingRef.current = true;
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* 忽略 */ }
    seekFromClientX(e.clientX);
  }, [seekFromClientX]);

  const handlePointerMove = useCallback((e: ReactPointerEvent) => {
    if (!draggingRef.current) return;
    seekFromClientX(e.clientX);
  }, [seekFromClientX]);

  const handlePointerUp = useCallback((e: ReactPointerEvent) => {
    if (!draggingRef.current) return;
    draggingRef.current = false;
    try { e.currentTarget.releasePointerCapture(e.pointerId); } catch { /* 忽略 */ }
  }, []);

  const progress = totalMs > 0 ? Math.max(0, Math.min(1, elapsedMs / totalMs)) : 0;

  return (
    <div className="w-full select-none">
      <div
        ref={trackRef}
        className="relative flex h-11 w-full cursor-pointer touch-none items-center"
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
      >
        <div className="relative h-3 w-full overflow-hidden rounded-full bg-hover">
          {segments.map((seg, i) => {
            const left = totalMs > 0 ? (seg.startMs / totalMs) * 100 : 0;
            const width = totalMs > 0 ? ((seg.endMs - seg.startMs) / totalMs) * 100 : 0;
            const color = PHASE_COLORS[seg.phase] ?? seg.color;
            return (
              <div
                key={`${seg.phase}-${i}`}
                className="absolute top-0 h-full"
                style={{ left: `${left}%`, width: `${width}%`, backgroundColor: color }}
              />
            );
          })}
        </div>
        <div
          className="pointer-events-none absolute top-1/2 h-5 w-5 rounded-full border-2 border-accent bg-white shadow-soft"
          style={{ left: `${progress * 100}%`, transform: 'translate(-50%, -50%)' }}
        />
      </div>
      <div className="mt-1 flex justify-between text-xs text-text-muted">
        <span>{formatMs(elapsedMs)}</span>
        <span>{formatMs(totalMs)}</span>
      </div>
    </div>
  );
}

// ============================================================
// Timer —— SVG 环形倒计时 + 节拍脉冲缩放
// ============================================================
interface TimerProps {
  remainingMs: number;
  totalMs: number;
  beatPulse: number;
}

function Timer({ remainingMs, totalMs, beatPulse }: TimerProps) {
  const size = 192;
  const stroke = 10;
  const r = (size - stroke) / 2;
  const circ = 2 * Math.PI * r;
  const frac = totalMs > 0 ? Math.max(0, Math.min(1, remainingMs / totalMs)) : 0;
  const dashOffset = circ * (1 - frac);
  const scale = 1 + Math.max(0, Math.min(1, beatPulse)) * 0.08;

  return (
    <div
      className="relative flex items-center justify-center"
      style={{ width: size, height: size, transform: `scale(${scale})` }}
    >
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} className="-rotate-90">
        <defs>
          <linearGradient id="timer-grad" x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stopColor="#ff8fab" />
            <stop offset="100%" stopColor="#c77dff" />
          </linearGradient>
        </defs>
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="#fff0f3" strokeWidth={stroke} />
        <circle
          cx={size / 2} cy={size / 2} r={r} fill="none"
          stroke="url(#timer-grad)" strokeWidth={stroke} strokeLinecap="round"
          strokeDasharray={circ} strokeDashoffset={dashOffset}
        />
      </svg>
      <div className="absolute flex flex-col items-center">
        <span className="text-4xl font-semibold text-text">{formatMs(remainingMs)}</span>
        <span className="mt-1 text-xs text-text-muted">剩余</span>
      </div>
    </div>
  );
}

// ============================================================
// PlayerPage —— 主组件
// ============================================================
export function PlayerPage() {
  const compiled = useAppStore((s) => s.compiled);
  const reset = useAppStore((s) => s.reset);
  const stop = useAppStore((s) => s.stop);
  const snapVolume = useAppStore((s) => s.snapVolume);
  const snapConfig = useAppStore((s) => s.snapConfig);

  // 引擎:预渲染用 AudioElementPlayer,超长回退 PlaybackEngine
  const engineRef = useRef<PlaybackEngine | AudioElementPlayer | null>(null);
  const compiledRef = useRef(compiled);
  compiledRef.current = compiled;
  const snapConfigRef = useRef(snapConfig);
  snapConfigRef.current = snapConfig;
  const snapVolumeRef = useRef(snapVolume);
  snapVolumeRef.current = snapVolume;

  useWakeLock(true);

  // 模式判断(≤30min 预渲染,否则实时回退)
  const totalMs = useMemo(() => {
    if (!compiled) return 0;
    let t = 0;
    for (const item of compiled) {
      if (item.type === 'end') break;
      if (item.type === 'action' || item.type === 'rest') t += item.duration;
    }
    return t;
  }, [compiled]);
  const mode: 'prerender' | 'live' = totalMs <= PRERENDER_LIMIT_MS ? 'prerender' : 'live';

  // 就绪状态:loading(渲染/初始化中)→ ready(待用户开始,仅预渲染)→ playing
  const [readyState, setReadyState] = useState<'loading' | 'ready' | 'playing' | 'error'>('loading');

  const [ds, setDs] = useState<EngineDisplayState>({
    actionName: '准备开始...', actionRemainingMs: 0, totalElapsedMs: 0,
    phase: 'warmup', isPaused: false,
  });
  const [beatPulse, setBeatPulse] = useState(0);
  const beatRafRef = useRef<number>(0);

  // 手势滑块(仅左滑兴奋打点)
  const [offsetX, setOffsetX] = useState(0);
  const [isDragging, setIsDragging] = useState(false);
  const [isExcited, setIsExcited] = useState(false);
  const [gestureIndicator, setGestureIndicator] = useState<{ icon: 'zap'; label: string } | null>(null);

  const [excitementPoints, setExcitementPoints] = useState<ExcitementPoint[]>([]);
  const [ripples, setRipples] = useState<number[]>([]);
  const [showOnboarding, setShowOnboarding] = useState(false);

  const touchStartX = useRef(0);
  const exciteTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // ---- 初始化引擎 ----
  useEffect(() => {
    const c = compiledRef.current;
    if (!c || c.length === 0) { reset(); return; }

    let cancelled = false;
    const beatDecay = (start: number) => (now: number) => {
      const value = Math.max(0, 1 - (now - start) / 400);
      setBeatPulse(value);
      if (value > 0) beatRafRef.current = requestAnimationFrame(beatDecay(start));
    };

    (async () => {
      // 读取自定义 snap 音源(两种模式都用)
      let customSnap: ArrayBuffer | undefined;
      if (snapConfigRef.current.sourceMode === 'custom') {
        try {
          const rec = await dbGet<{ id: string; data: ArrayBuffer }>('snapAudio', SNAP_DB_KEY);
          if (rec?.data) customSnap = rec.data;
        } catch { /* 忽略,用默认 */ }
      }

      if (mode === 'prerender') {
        // ---- 预渲染模式 ----
        const player = new AudioElementPlayer();
        engineRef.current = player;
        player.setOnUpdate(setDs);
        player.setOnFinished(() => { stop(); clearProgress(); });
        player.setOnBeat(() => {
          setBeatPulse(1);
          beatRafRef.current = requestAnimationFrame(beatDecay(performance.now()));
        });
        player.setSnapVolume(snapVolumeRef.current / 100);
        try {
          await player.load({
            timeline: c,
            snapCounts: snapConfigRef.current.counts,
            snapVolume: snapVolumeRef.current / 100,
            customSnapArrayBuffer: customSnap,
          });
          if (cancelled) return;
          setReadyState('ready');
          // 首次进入显示新手引导(叠加在就绪覆盖层上)
          if (!hasCompletedOnboarding()) setShowOnboarding(true);
        } catch (e) {
          console.error('[PlayerPage] 预渲染失败,回退实时模式', e);
          // 渲染失败:销毁 player,回退 PlaybackEngine
          player.destroy();
          engineRef.current = null;
          await initLiveEngine(c, customSnap, beatDecay, () => { if (!cancelled) setReadyState('playing'); });
        }
      } else {
        // ---- 实时模式(超长时长回退) ----
        await initLiveEngine(c, customSnap, beatDecay, () => { if (!cancelled) setReadyState('playing'); });
      }

      audioEngine.init().catch(() => {});
    })();

    async function initLiveEngine(
      timeline: TimelineItem[],
      customSnap: ArrayBuffer | undefined,
      beatDecayFn: (start: number) => (now: number) => void,
      onReady: () => void,
    ) {
      const engine = new PlaybackEngine();
      engineRef.current = engine;
      await engine.init();
      engine.setSnapConfig(snapConfigRef.current.counts);
      if (customSnap) {
        try { await engine.setSnapSourceFromArrayBuffer(customSnap); } catch { /* 忽略 */ }
      }
      engine.setSnapVolume(snapVolumeRef.current / 100);
      engine.setOnUpdate(setDs);
      engine.setOnFinished(() => { stop(); clearProgress(); });
      engine.setOnBeat(() => {
        setBeatPulse(1);
        beatRafRef.current = requestAnimationFrame(beatDecayFn(performance.now()));
      });
      engine.start(timeline);
      onReady();
    }

    return () => {
      cancelled = true;
      engineRef.current?.destroy();
      engineRef.current = null;
      cancelAnimationFrame(beatRafRef.current);
      if (exciteTimerRef.current) clearTimeout(exciteTimerRef.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ---- 响指音量同步(实时模式生效;预渲染模式已固化,此处调整体音量) ----
  useEffect(() => {
    engineRef.current?.setSnapVolume(snapVolume / 100);
  }, [snapVolume]);

  // ---- 定期存进度(5 秒,仅播放中) ----
  useEffect(() => {
    if (!compiled) return;
    const iv = setInterval(() => {
      const e = engineRef.current;
      if (e && 'isRunning' in e && e.isRunning && !e.isPaused) {
        saveProgress(compiled, e.elapsed);
      }
    }, 5000);
    return () => clearInterval(iv);
  }, [compiled]);

  // ---- 用户手势开始播放(预渲染模式必需) ----
  const handleStart = useCallback(async () => {
    const e = engineRef.current;
    if (!e || mode !== 'prerender') return;
    try {
      await (e as AudioElementPlayer).play();
      setReadyState('playing');
    } catch {
      // play() 被阻止:保持 ready 态,用户再次点击重试
    }
  }, [mode]);

  // ---- 核心操作 ----
  const togglePause = useCallback(() => {
    const e = engineRef.current;
    if (!e) return;
    if (e instanceof AudioElementPlayer) {
      e.togglePause();
    } else {
      if (e.isPaused) e.resume();
      else e.pause();
    }
    triggerHaptic([30, 50, 30]);
  }, []);

  const handleSeek = useCallback((ms: number) => {
    engineRef.current?.seek(ms);
  }, []);

  const handleStop = useCallback(() => {
    engineRef.current?.destroy();
    engineRef.current = null;
    stop();
    clearProgress();
  }, [stop]);

  // ---- 涟漪 ----
  const addRipple = useCallback(() => {
    const id = Date.now() + Math.random();
    setRipples((prev) => [...prev, id]);
    setTimeout(() => setRipples((prev) => prev.filter((r) => r !== id)), 800);
  }, []);

  // ---- 记录兴奋点(独立 AudioContext,前台交互,不影响息屏) ----
  const recordExcitement = useCallback(() => {
    const e = engineRef.current;
    if (!e) return;
    // 仅 PlaybackEngine 有 recordExcitement 方法;预渲染模式用本地记录 + 独立音效
    if (e instanceof PlaybackEngine) {
      e.recordExcitement(ds.actionName);
      const last = e.getLastExcitementPoint();
      if (last) setExcitementPoints((prev) => [...prev, last]);
    } else {
      setExcitementPoints((prev) => [...prev, {
        elapsedMs: e.elapsed, actionName: ds.actionName,
        phase: ds.phase, bpm: 60,
      }]);
    }
    addRipple();
    audioEngine.playChimeSound();
  }, [ds.actionName, ds.phase, addRipple]);

  // ---- 手势滑块拖拽(仅左滑触发兴奋打点) ----
  const handleSliderPointerDown = useCallback((e: ReactPointerEvent) => {
    e.stopPropagation();
    touchStartX.current = e.clientX;
    setIsDragging(true);
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* 忽略 */ }
  }, []);

  const handleSliderPointerMove = useCallback((e: ReactPointerEvent) => {
    if (!isDragging) return;
    const diff = e.clientX - touchStartX.current;
    setOffsetX(Math.max(-80, Math.min(80, diff)));
  }, [isDragging]);

  const handleSliderPointerUp = useCallback((e: ReactPointerEvent) => {
    if (!isDragging) return;
    setIsDragging(false);
    try { e.currentTarget.releasePointerCapture(e.pointerId); } catch { /* 忽略 */ }
    if (offsetX < -60) {
      // 左滑 → 兴奋打点
      recordExcitement();
      setIsExcited(true);
      triggerHaptic([20, 10, 20]);
      setGestureIndicator({ icon: 'zap', label: '兴奋打点' });
      if (exciteTimerRef.current) clearTimeout(exciteTimerRef.current);
      exciteTimerRef.current = setTimeout(() => setIsExcited(false), 800);
    }
    setTimeout(() => setGestureIndicator(null), 800);
    setOffsetX(0);
  }, [isDragging, offsetX, recordExcitement]);

  // ---- 键盘:空格暂停 / ← 兴奋打点 ----
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === ' ') {
        e.preventDefault();
        togglePause();
      } else if (e.key === 'ArrowLeft') {
        recordExcitement();
        setIsExcited(true);
        triggerHaptic([20, 10, 20]);
        setGestureIndicator({ icon: 'zap', label: '兴奋打点' });
        if (exciteTimerRef.current) clearTimeout(exciteTimerRef.current);
        exciteTimerRef.current = setTimeout(() => setIsExcited(false), 800);
        setTimeout(() => setGestureIndicator(null), 800);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [recordExcitement, togglePause]);

  // ---- Onboarding 关闭 → 开始播放(用户手势) ----
  const handleOnboardingTap = useCallback(async () => {
    markOnboardingComplete();
    setShowOnboarding(false);
    await handleStart();
  }, [handleStart]);

  const segments = useMemo<PhaseSegment[]>(
    () => (compiled ? computePhaseSegments(compiled) : []),
    [compiled],
  );
  const phaseLabel = PHASE_LABELS[ds.phase] ?? ds.phase;

  if (!compiled) {
    return (
      <div className="flex min-h-full w-full items-center justify-center bg-bg p-4">
        <p className="text-text-muted">加载失败</p>
      </div>
    );
  }

  return (
    <div className="relative min-h-full w-full overflow-hidden bg-bg" data-phase={ds.phase}>
      {/* 涟漪效果 */}
      {ripples.map((id) => (
        <div
          key={id}
          className="pointer-events-none absolute left-1/2 top-1/2 h-20 w-20 -translate-x-1/2 -translate-y-1/2 animate-ping rounded-full bg-accent/40"
        />
      ))}

      {/* 手势浮动指示器 */}
      {gestureIndicator && (
        <div className="pointer-events-none absolute left-1/2 top-24 z-20 -translate-x-1/2">
          <div className="flex items-center gap-2 rounded-full bg-white/90 px-5 py-2 shadow-soft backdrop-blur">
            <Zap className="size-5 text-accent" />
            <span className="text-sm font-medium text-text">{gestureIndicator.label}</span>
          </div>
        </div>
      )}

      {/* 主内容(播放中显示) */}
      <div className="relative z-10 mx-auto flex min-h-full w-full max-w-2xl flex-col items-center justify-center gap-6 p-4">
        <div className="text-center">
          <div className="mb-2 inline-flex items-center gap-1.5 rounded-full bg-accent/10 px-3 py-1 text-xs font-medium text-accent">
            <span
              className="inline-block h-2 w-2 rounded-full"
              style={{ backgroundColor: PHASE_COLORS[ds.phase] }}
            />
            {phaseLabel}
          </div>
          <h2 className="text-2xl font-semibold text-text">{ds.actionName}</h2>
        </div>

        <Timer
          remainingMs={ds.actionRemainingMs}
          totalMs={ds.actionRemainingMs || 60000}
          beatPulse={beatPulse}
        />

        <div className="flex items-center gap-1 text-xs text-text-muted">
          <Zap className="size-3.5 text-accent" />
          兴奋打点 ×{excitementPoints.length}
        </div>

        <ProgressBar
          segments={segments}
          elapsedMs={ds.totalElapsedMs}
          totalMs={totalMs}
          onSeek={handleSeek}
        />

        {/* 手势滑块(仅左滑兴奋打点) */}
        <div className="w-full select-none">
          <div className="relative h-16 w-full touch-none rounded-full bg-hover p-1">
            {/* 左侧渐变(兴奋区):拖拽左滑时随力度增强 */}
            <div
              className="absolute bottom-1 left-1 top-1 w-1/2 rounded-l-full transition-opacity duration-75"
              style={{
                background: 'linear-gradient(to right, var(--color-accent), transparent)',
                opacity: isDragging && offsetX < 0
                  ? 0.4 + Math.min(0.6, (-offsetX / 60) * 0.6) : 0.4,
              }}
            />
            {/* 右侧静态提示区 */}
            <div className="absolute bottom-1 right-1 top-1 w-1/2 rounded-r-full bg-accent-2/10" />
            <div
              className={`absolute left-3 top-1/2 flex -translate-y-1/2 items-center gap-1 text-xs font-medium transition-transform duration-75 ${
                isDragging && offsetX < -40 ? 'scale-110 text-accent' : 'text-accent/70'
              }`}
            >
              <ChevronLeft className="size-3.5" /> 兴奋
            </div>
            <div className="absolute right-3 top-1/2 flex -translate-y-1/2 items-center gap-1 text-xs font-medium text-accent-2/70">
              左滑触发
            </div>
            <div
              className={`absolute left-1/2 top-1/2 z-10 flex h-12 w-12 items-center justify-center rounded-full border-2 border-accent bg-white shadow-soft ${
                isDragging ? '' : 'transition-transform duration-150 ease-out'
              }`}
              style={{
                transform: `translate(calc(-50% + ${offsetX}px), -50%) scale(${isExcited ? 1.12 : 1})`,
              }}
              onPointerDown={handleSliderPointerDown}
              onPointerMove={handleSliderPointerMove}
              onPointerUp={handleSliderPointerUp}
              onPointerCancel={handleSliderPointerUp}
            >
              <MoveHorizontal className="size-5 text-accent" />
            </div>
          </div>
        </div>

        {/* 暂停 / 停止按钮 */}
        <div className="flex w-full gap-3">
          <Button className="min-w-[120px] flex-1" onClick={togglePause}>
            {ds.isPaused ? <Play className="size-4" /> : <Pause className="size-4" />}
            {ds.isPaused ? '继续' : '暂停'}
          </Button>
          <Button variant="outline" className="min-w-[100px]" onClick={handleStop}>
            <Square className="size-4" /> 停止
          </Button>
        </div>
      </div>

      {/* 渲染中覆盖层(预渲染模式) */}
      {readyState === 'loading' && mode === 'prerender' && (
        <div className="absolute inset-0 z-40 flex flex-col items-center justify-center gap-4 bg-bg/95 backdrop-blur">
          <Loader2 className="size-10 animate-spin text-accent" />
          <p className="text-sm font-medium text-text">正在准备音频...</p>
          <p className="text-xs text-text-muted">预渲染编排,确保息屏可继续播放</p>
        </div>
      )}

      {/* 就绪覆盖层(预渲染模式,等待用户手势开始) */}
      {readyState === 'ready' && !showOnboarding && (
        <div
          className="absolute inset-0 z-40 flex cursor-pointer items-center justify-center bg-bg/95 backdrop-blur"
          onClick={handleStart}
        >
          <div className="flex flex-col items-center gap-4">
            <div className="flex h-20 w-20 items-center justify-center rounded-full bg-accent shadow-soft">
              <Play className="size-9 text-white" />
            </div>
            <p className="text-lg font-semibold text-text">点击开始播放</p>
            <p className="text-xs text-text-muted">支持锁屏 / 息屏继续播放</p>
          </div>
        </div>
      )}

      {/* Onboarding 新手引导(首次,叠加在就绪态上,关闭即开始播放) */}
      {showOnboarding && readyState === 'ready' && (
        <div
          className="absolute inset-0 z-50 flex items-center justify-center bg-bg/95 p-6 backdrop-blur"
          onClick={handleOnboardingTap}
        >
          <div className="w-full max-w-sm rounded-xl bg-card p-6 shadow-soft">
            <h2 className="mb-4 text-center text-xl font-semibold text-text">手势引导</h2>
            <div className="mb-4 rounded-lg bg-accent/10 p-4 text-center">
              <ChevronLeft className="mx-auto mb-2 size-6 text-accent" />
              <p className="text-sm font-medium text-text">滑块左滑</p>
              <p className="text-xs text-text-muted">兴奋打点 ⚡</p>
            </div>
            <div className="mb-4 rounded-lg bg-hover p-4 text-center">
              <MoveHorizontal className="mx-auto mb-2 size-6 text-text-muted" />
              <p className="text-sm font-medium text-text">空格 / ←</p>
              <p className="text-xs text-text-muted">键盘同样可用</p>
            </div>
            <p className="text-center text-sm font-medium text-accent">点击任意位置开始</p>
          </div>
        </div>
      )}
    </div>
  );
}
