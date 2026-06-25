// ============================================================
// PlayerPage —— 播放器页（梦幻粉浅色主题）
// 保留 v1 Player.tsx 全部功能，重写为 Tailwind v4 + shadcn 风格
// 修复 v1 问题：按钮触控 ≥44×44、进度条支持触摸拖拽、
// PHASE_LABELS 统一从 @/lib/constants 引入、内联样式改 Tailwind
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
  Pause,
  Play,
  Square,
  Zap,
  Flame,
  Sparkles,
  ChevronLeft,
  ChevronRight,
  MoveHorizontal,
} from 'lucide-react';
import { Button } from '@/ui/button';
import { useAppStore } from '@/state/store';
import { PlaybackEngine, type EngineDisplayState } from '@/core/engine/PlaybackEngine';
import { computePhaseSegments, type PhaseSegment } from '@/core/scheduler/segments';
import { PHASE_LABELS, PHASE_COLORS, formatMs } from '@/lib/constants';
import { saveProgress, clearProgress } from '@/storage/progress';
import { audioEngine } from '@/core/audio/engine';
import { useWakeLock } from '@/core/hooks/useWakeLock';
import { dbGet } from '@/storage/db';
import type { ExcitementPoint } from '@/core/types';

// ---- 触感反馈（桌面端静默降级） ----
function triggerHaptic(pattern: number | number[]): void {
  if (typeof navigator !== 'undefined' && 'vibrate' in navigator) {
    try {
      navigator.vibrate(pattern);
    } catch {
      // 忽略
    }
  }
}

// ---- Onboarding 首次引导 ----
const ONBOARDING_KEY = 'rhythm_player_onboarded_v4';
function hasCompletedOnboarding(): boolean {
  try {
    return localStorage.getItem(ONBOARDING_KEY) === '1';
  } catch {
    return false;
  }
}
function markOnboardingComplete(): void {
  try {
    localStorage.setItem(ONBOARDING_KEY, '1');
  } catch {
    // 忽略
  }
}

// ---- 自定义 snap 音源在 IDB 中的 key（与 store 内部一致） ----
const SNAP_DB_KEY = 'snap-custom';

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

  const handlePointerDown = useCallback(
    (e: ReactPointerEvent) => {
      draggingRef.current = true;
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        // 忽略
      }
      seekFromClientX(e.clientX);
    },
    [seekFromClientX],
  );

  const handlePointerMove = useCallback(
    (e: ReactPointerEvent) => {
      if (!draggingRef.current) return;
      seekFromClientX(e.clientX);
    },
    [seekFromClientX],
  );

  const handlePointerUp = useCallback((e: ReactPointerEvent) => {
    if (!draggingRef.current) return;
    draggingRef.current = false;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // 忽略
    }
  }, []);

  const progress = totalMs > 0 ? Math.max(0, Math.min(1, elapsedMs / totalMs)) : 0;

  return (
    <div className="w-full select-none">
      {/* 触控层高 44px，便于手指拖拽；视觉轨道居中 */}
      <div
        ref={trackRef}
        className="relative flex h-11 w-full cursor-pointer touch-none items-center"
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
      >
        <div className="relative h-3 w-full overflow-hidden rounded-full bg-hover">
          {/* 阶段色块（梦幻粉，颜色取自 @/lib/constants 单一数据源） */}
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
        {/* 播放头 */}
        <div
          className="pointer-events-none absolute top-1/2 h-5 w-5 rounded-full border-2 border-accent bg-white shadow-soft"
          style={{ left: `${progress * 100}%`, transform: 'translate(-50%, -50%)' }}
        />
      </div>
      {/* 时间标签 */}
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
  beatPulse: number; // 0..1
}

function Timer({ remainingMs, totalMs, beatPulse }: TimerProps) {
  const size = 192;
  const stroke = 10;
  const r = (size - stroke) / 2; // 91
  const circ = 2 * Math.PI * r;
  const frac = totalMs > 0 ? Math.max(0, Math.min(1, remainingMs / totalMs)) : 0;
  const dashOffset = circ * (1 - frac);
  const pulse = Math.max(0, Math.min(1, beatPulse));
  const scale = 1 + pulse * 0.08;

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
        {/* 背景环 */}
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="#fff0f3" strokeWidth={stroke} />
        {/* 进度环（粉紫渐变描边） */}
        <circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          fill="none"
          stroke="url(#timer-grad)"
          strokeWidth={stroke}
          strokeLinecap="round"
          strokeDasharray={circ}
          strokeDashoffset={dashOffset}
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
  // ---- store（v2 精简版：缺少的字段用本地 state 补齐） ----
  const compiled = useAppStore((s) => s.compiled);
  const reset = useAppStore((s) => s.reset);
  const stop = useAppStore((s) => s.stop);
  const snapVolume = useAppStore((s) => s.snapVolume);
  const snapConfig = useAppStore((s) => s.snapConfig);

  const engineRef = useRef<PlaybackEngine | null>(null);
  const compiledRef = useRef(compiled);
  compiledRef.current = compiled;
  const snapConfigRef = useRef(snapConfig);
  snapConfigRef.current = snapConfig;
  const snapVolumeRef = useRef(snapVolume);
  snapVolumeRef.current = snapVolume;

  useWakeLock(true);

  // ---- 显示状态（引擎单向推送） ----
  const [ds, setDs] = useState<EngineDisplayState>({
    actionName: '准备开始...',
    actionRemainingMs: 0,
    totalElapsedMs: 0,
    phase: 'warmup',
    isPaused: false,
  });

  // ---- 节拍脉冲（rAF 衰减） ----
  const [beatPulse, setBeatPulse] = useState(0);
  const beatRafRef = useRef<number>(0);

  // ---- 手势滑块 SubjectiveSlider ----
  const [offsetX, setOffsetX] = useState(0);
  const [isDragging, setIsDragging] = useState(false);
  const [isExcited, setIsExcited] = useState(false);
  const [gestureIndicator, setGestureIndicator] = useState<{
    zone: 'left' | 'right';
    icon: 'zap' | 'flame' | 'sparkles';
    label: string;
  } | null>(null);

  // ---- 高潮标记（v2 store 缺失，本地管理） ----
  const [subjectiveClimaxTriggered, setSubjectiveClimax] = useState(false);

  // ---- 兴奋打点（v2 store 缺 addExcitementPoint，本地管理用于计数显示） ----
  const [excitementPoints, setExcitementPoints] = useState<ExcitementPoint[]>([]);

  // ---- 涟漪 / Onboarding ----
  const [ripples, setRipples] = useState<number[]>([]);
  const [showOnboarding, setShowOnboarding] = useState(false);

  const touchStartX = useRef(0);
  const exciteTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // ---- 启动引擎 ----
  useEffect(() => {
    const c = compiledRef.current;
    if (!c || c.length === 0) {
      reset();
      return;
    }
    const engine = new PlaybackEngine();
    engineRef.current = engine;

    engine.init().then(async () => {
      // 注入响指配置
      engine.setSnapConfig(snapConfigRef.current.counts);

      // 自定义音源：从 IDB 读取并解码（对应 v1 loadSnapCustomBuffer）
      if (snapConfigRef.current.sourceMode === 'custom') {
        try {
          const rec = await dbGet<{ id: string; data: ArrayBuffer }>('snapAudio', SNAP_DB_KEY);
          if (rec?.data) {
            await engine.setSnapSourceFromArrayBuffer(rec.data);
          }
        } catch (e) {
          console.warn('[PlayerPage] 自定义音源解码失败，使用默认', e);
        }
      }

      engine.setSnapVolume(snapVolumeRef.current / 100);
      engine.setOnUpdate(setDs);
      engine.setOnFinished(() => {
        stop();
        clearProgress();
      });
      engine.setOnBeat(() => {
        setBeatPulse(1);
        const start = performance.now();
        const decay = (now: number) => {
          const value = Math.max(0, 1 - (now - start) / 400);
          setBeatPulse(value);
          if (value > 0) beatRafRef.current = requestAnimationFrame(decay);
        };
        beatRafRef.current = requestAnimationFrame(decay);
      });

      // 副音效引擎（兴奋打点风铃音；init 幂等，失败静默）
      audioEngine.init().catch(() => {});

      engine.start(c);
    });

    // 首次进入显示新手引导
    if (!hasCompletedOnboarding()) setShowOnboarding(true);

    return () => {
      engine.destroy();
      engineRef.current = null;
      cancelAnimationFrame(beatRafRef.current);
      if (exciteTimerRef.current) clearTimeout(exciteTimerRef.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ---- 监听外部音源切换事件（来自 Sidebar 等） ----
  useEffect(() => {
    const handler = (e: Event) => {
      const detail = (e as CustomEvent).detail as
        | { kind: 'custom'; arrayBuffer: ArrayBuffer; filename: string }
        | { kind: 'default' };
      const engine = engineRef.current;
      if (!engine) return;
      if (detail.kind === 'custom') {
        engine.setSnapSourceFromArrayBuffer(detail.arrayBuffer).catch((err) => {
          console.warn('[PlayerPage] 自定义音源解码失败', err);
        });
      } else {
        void engine.setSnapSource(null);
      }
    };
    window.addEventListener('rhythm:snapSource', handler);
    return () => window.removeEventListener('rhythm:snapSource', handler);
  }, []);

  // ---- 响指音量同步 ----
  useEffect(() => {
    engineRef.current?.setSnapVolume(snapVolume / 100);
  }, [snapVolume]);

  // ---- 页面可见性：切后台暂停，切回恢复 ----
  useEffect(() => {
    const onVis = () => {
      const e = engineRef.current;
      if (!e) return;
      if (document.hidden) e.pause();
      else e.resume();
    };
    document.addEventListener('visibilitychange', onVis);
    return () => document.removeEventListener('visibilitychange', onVis);
  }, []);

  // ---- 定期存进度（5 秒） ----
  useEffect(() => {
    if (!compiled) return;
    const iv = setInterval(() => {
      const e = engineRef.current;
      if (e?.isRunning && !e.isPaused) {
        saveProgress(compiled, e.elapsed);
      }
    }, 5000);
    return () => clearInterval(iv);
  }, [compiled]);

  // ---- 核心操作 ----
  const togglePause = useCallback(() => {
    const e = engineRef.current;
    if (!e) return;
    if (e.isPaused) e.resume();
    else e.pause();
    triggerHaptic([30, 50, 30]);
  }, []);

  const handleSeek = useCallback((ms: number) => {
    engineRef.current?.seek(ms);
  }, []);

  const handleStop = useCallback(() => {
    engineRef.current?.destroy();
    engineRef.current = null;
    // 进入 FINISHED → 路由到 LandingPage 着陆页（而非 reset 回 IDLE 首页）
    stop();
    clearProgress();
    setSubjectiveClimax(false);
  }, [stop]);

  // ---- 涟漪 ----
  const addRipple = useCallback(() => {
    const id = Date.now() + Math.random();
    setRipples((prev) => [...prev, id]);
    setTimeout(() => setRipples((prev) => prev.filter((r) => r !== id)), 800);
  }, []);

  // ---- 记录兴奋点 ----
  const recordExcitement = useCallback(() => {
    const e = engineRef.current;
    if (!e) return;
    e.recordExcitement(ds.actionName);
    const last = e.getLastExcitementPoint();
    if (last) setExcitementPoints((prev) => [...prev, last]);
    addRipple();
    audioEngine.playChimeSound();
  }, [ds.actionName, addRipple]);

  // ---- 触发高潮 / 余韵（右滑 / →） ----
  const triggerRightGesture = useCallback(() => {
    const e = engineRef.current;
    if (!e) return;
    if (ds.phase !== 'climax') {
      e.triggerSubjectiveClimax('捏住并旋转');
      setSubjectiveClimax(true);
      triggerHaptic([50, 30, 50, 30, 100]);
      setGestureIndicator({ zone: 'right', icon: 'flame', label: '冲刺' });
    } else {
      e.triggerReleaseAfterglow('提拉然后松手');
      setSubjectiveClimax(false);
      triggerHaptic([30, 50, 30]);
      setGestureIndicator({ zone: 'right', icon: 'sparkles', label: '余韵' });
    }
  }, [ds.phase]);

  // ---- 手势滑块拖拽 ----
  const handleSliderPointerDown = useCallback((e: ReactPointerEvent) => {
    e.stopPropagation();
    touchStartX.current = e.clientX;
    setIsDragging(true);
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // 忽略
    }
  }, []);

  const handleSliderPointerMove = useCallback(
    (e: ReactPointerEvent) => {
      if (!isDragging) return;
      const diff = e.clientX - touchStartX.current;
      setOffsetX(Math.max(-80, Math.min(80, diff)));
    },
    [isDragging],
  );

  const handleSliderPointerUp = useCallback(
    (e: ReactPointerEvent) => {
      if (!isDragging) return;
      setIsDragging(false);
      try {
        e.currentTarget.releasePointerCapture(e.pointerId);
      } catch {
        // 忽略
      }
      if (offsetX < -60) {
        // 左滑 → 兴奋打点（全阶段可用）
        recordExcitement();
        setIsExcited(true);
        triggerHaptic([20, 10, 20]);
        setGestureIndicator({ zone: 'left', icon: 'zap', label: '兴奋打点' });
        if (exciteTimerRef.current) clearTimeout(exciteTimerRef.current);
        exciteTimerRef.current = setTimeout(() => setIsExcited(false), 800);
      } else if (offsetX > 60 && ds.phase !== 'warmup') {
        // 右滑 → 高潮 / 余韵（热身禁用）
        triggerRightGesture();
      }
      setTimeout(() => setGestureIndicator(null), 800);
      setOffsetX(0);
    },
    [isDragging, offsetX, ds.phase, recordExcitement, triggerRightGesture],
  );

  // ---- 键盘操作：空格暂停 / ← 兴奋 / → 冲刺余韵 ----
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === ' ') {
        e.preventDefault();
        togglePause();
      } else if (e.key === 'ArrowLeft') {
        recordExcitement();
        setIsExcited(true);
        triggerHaptic([20, 10, 20]);
        setGestureIndicator({ zone: 'left', icon: 'zap', label: '兴奋打点' });
        if (exciteTimerRef.current) clearTimeout(exciteTimerRef.current);
        exciteTimerRef.current = setTimeout(() => setIsExcited(false), 800);
        setTimeout(() => setGestureIndicator(null), 800);
      } else if (e.key === 'ArrowRight' && ds.phase !== 'warmup') {
        triggerRightGesture();
        setTimeout(() => setGestureIndicator(null), 800);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [ds.phase, recordExcitement, togglePause, triggerRightGesture]);

  // ---- Onboarding 单击关闭（避免遮罩拦截底部控制按钮） ----
  const handleOnboardingTap = useCallback(() => {
    markOnboardingComplete();
    setShowOnboarding(false);
  }, []);

  // ---- 阶段段 + 总时长 ----
  const segments = useMemo<PhaseSegment[]>(
    () => (compiled ? computePhaseSegments(compiled) : []),
    [compiled],
  );
  const totalMs = useMemo(
    () => (segments.length > 0 ? segments[segments.length - 1].endMs : 0),
    [segments],
  );

  const phaseLabel = PHASE_LABELS[ds.phase] ?? ds.phase;
  const isClimax = subjectiveClimaxTriggered || ds.phase === 'climax';

  // compiled 缺失兜底
  if (!compiled) {
    return (
      <div className="flex min-h-full w-full items-center justify-center bg-bg p-4">
        <p className="text-text-muted">加载失败</p>
      </div>
    );
  }

  return (
    <div className="relative min-h-full w-full overflow-hidden bg-bg" data-phase={ds.phase}>
      {/* 高潮光晕背景 */}
      <div
        className={`pointer-events-none absolute inset-0 transition-opacity duration-500 ${
          isClimax ? 'opacity-100' : 'opacity-0'
        }`}
        style={{
          background:
            'radial-gradient(circle at 50% 40%, rgba(255,143,171,0.28), transparent 60%)',
        }}
      />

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
            {gestureIndicator.icon === 'zap' && <Zap className="size-5 text-accent" />}
            {gestureIndicator.icon === 'flame' && <Flame className="size-5 text-accent" />}
            {gestureIndicator.icon === 'sparkles' && <Sparkles className="size-5 text-accent-2" />}
            <span className="text-sm font-medium text-text">{gestureIndicator.label}</span>
          </div>
        </div>
      )}

      {/* 主内容 */}
      <div className="relative z-10 mx-auto flex min-h-full w-full max-w-2xl flex-col items-center justify-center gap-6 p-4">
        {/* 阶段 + 动作名 */}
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

        {/* 圆形倒计时 */}
        <Timer
          remainingMs={ds.actionRemainingMs}
          totalMs={ds.actionRemainingMs || 60000}
          beatPulse={beatPulse}
        />

        {/* 兴奋打点计数 */}
        <div className="flex items-center gap-1 text-xs text-text-muted">
          <Zap className="size-3.5 text-accent" />
          兴奋打点 ×{excitementPoints.length}
        </div>

        {/* 进度条（触摸拖拽 seek） */}
        <ProgressBar
          segments={segments}
          elapsedMs={ds.totalElapsedMs}
          totalMs={totalMs}
          onSeek={handleSeek}
        />

        {/* SubjectiveSlider —— 水平拖拽滑块（拖拽时区域随力度实时高亮） */}
        <div className="w-full select-none">
          <div className="relative h-16 w-full touch-none rounded-full bg-hover p-1">
            {/* 左侧渐变（兴奋区）：拖拽左滑时随力度从 0.4 增至 1.0，明确反馈接近触发 */}
            <div
              className="absolute bottom-1 left-1 top-1 w-1/2 rounded-l-full transition-opacity duration-75"
              style={{
                background: 'linear-gradient(to right, var(--color-accent), transparent)',
                opacity: isDragging && offsetX < 0
                  ? 0.4 + Math.min(0.6, (-offsetX / 60) * 0.6)
                  : 0.4,
              }}
            />
            {/* 右侧渐变（高潮 / 余韵区）：拖拽右滑时随力度增强 */}
            <div
              className="absolute bottom-1 right-1 top-1 w-1/2 rounded-r-full transition-opacity duration-75"
              style={{
                background: 'linear-gradient(to left, var(--color-accent-2), transparent)',
                opacity: isDragging && offsetX > 0
                  ? 0.4 + Math.min(0.6, (offsetX / 60) * 0.6)
                  : 0.4,
              }}
            />
            {/* 区域标签（接近阈值时放大高亮） */}
            <div
              className={`absolute left-3 top-1/2 flex -translate-y-1/2 items-center gap-1 text-xs font-medium transition-transform duration-75 ${
                isDragging && offsetX < -40 ? 'scale-110 text-accent' : 'text-accent/70'
              }`}
            >
              <ChevronLeft className="size-3.5" /> 兴奋
            </div>
            <div
              className={`absolute right-3 top-1/2 flex -translate-y-1/2 items-center gap-1 text-xs font-medium transition-transform duration-75 ${
                isDragging && offsetX > 40 ? 'scale-110 text-accent-2' : 'text-accent-2/70'
              }`}
            >
              {ds.phase === 'warmup' ? '锁定' : ds.phase === 'climax' ? '余韵' : '冲刺'}
              <ChevronRight className="size-3.5" />
            </div>
            {/* 手柄（≥44×44，pointer 拖拽） */}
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

        {/* 暂停 / 停止按钮（均 ≥44×44） */}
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

      {/* Onboarding 新手引导遮罩（单击关闭） */}
      {showOnboarding && (
        <div
          className="absolute inset-0 z-30 flex items-center justify-center bg-bg/95 p-6 backdrop-blur"
          onClick={handleOnboardingTap}
        >
          <div className="w-full max-w-sm rounded-xl bg-card p-6 shadow-soft">
            <h2 className="mb-4 text-center text-xl font-semibold text-text">手势引导</h2>
            <div className="mb-4 flex gap-3">
              <div className="flex-1 rounded-lg bg-accent/10 p-4 text-center">
                <ChevronLeft className="mx-auto mb-2 size-6 text-accent" />
                <p className="text-sm font-medium text-text">滑块左滑</p>
                <p className="text-xs text-text-muted">兴奋打点 ⚡</p>
              </div>
              <div className="flex-1 rounded-lg bg-accent-2/10 p-4 text-center">
                <ChevronRight className="mx-auto mb-2 size-6 text-accent-2" />
                <p className="text-sm font-medium text-text">滑块右滑</p>
                <p className="text-xs text-text-muted">冲刺 / 余韵 🔥</p>
              </div>
            </div>
            <div className="mb-4 rounded-lg bg-hover p-4 text-center">
              <MoveHorizontal className="mx-auto mb-2 size-6 text-text-muted" />
              <p className="text-sm font-medium text-text">空格 / ← / →</p>
              <p className="text-xs text-text-muted">键盘同样可用</p>
            </div>
            <p className="text-center text-sm font-medium text-accent">点击任意位置关闭引导</p>
          </div>
        </div>
      )}
    </div>
  );
}
