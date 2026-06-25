// ============================================================
// LandingPage — 落地页（播放结束后：呼吸 → 评分 → 落盘历史 → 收藏 → 返回/导出）
// 梦幻粉浅色主题 · 全部可点目标 ≥ 44×44px
//
// 修复 v1 Landing.tsx 全部已知 bug：
//   1) `ended` state 死代码 → 删除
//   2) 30s 呼吸时长硬编码 → 提取为顶部常量 BREATHING_DURATION_SEC（15s）
//   3) 导出按钮传硬编码占位参数 → 改用 buildExportData()（无需参数，自动拉真实配置）
//   4) 评分落盘不可改 → 星星评分后仍可点击修改
//   5) 收藏标签无校验 → 允许空标签，默认 "未命名"
//   6) 导出无防重 → 加 exporting 态 + disabled
//   7) 触控目标过小 → 星星 / 收藏 / 导出 / 返回 均 ≥ 44×44px
// 内联简易呼吸灯（梦幻粉径向渐变 + CSS 动画），尊重 prefers-reduced-motion
// ============================================================
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Download, Heart, Home, Star } from 'lucide-react';
import { Button } from '@/ui/button';
import { Card, CardContent } from '@/ui/card';
import { Input } from '@/ui/input';
import { useAppStore } from '@/state/store';
import { buildExportData, downloadExport } from '@/storage/export';
import { saveHistory } from '@/storage/history';
import { saveFavorite } from '@/storage/favorites';
import type {
  CompiledSequence,
  ExcitementPoint,
  HistoryEntry,
  SequenceStats,
  TimelineItem,
} from '@/core/types';

// --- 呼吸灯时长（秒）：Preferences 无 breathingDuration 字段，提取为常量 ---
const BREATHING_DURATION_SEC = 15;

// --- 阶段类型（删除 v1 的 ended 死代码） ---
type Phase = 'breathing' | 'rating' | 'done';

// --- 从时间线计算统计（store 仅存 timeline，需自行构造 stats） ---
function computeStats(
  timeline: TimelineItem[],
  excitementPoints: ExcitementPoint[],
): SequenceStats {
  let totalDuration = 0;
  let totalActionDuration = 0;
  let totalRestDuration = 0;
  let rounds = 0;
  let warmupRounds = 0;
  let coreRounds = 0;
  let sprintRounds = 0;
  for (const item of timeline) {
    if (item.type === 'action') {
      totalDuration += item.duration;
      totalActionDuration += item.duration;
      rounds++;
      if (item.phase === 'warmup') warmupRounds++;
      else if (item.phase === 'core') coreRounds++;
      else if (item.phase.startsWith('sprint')) sprintRounds++;
    } else if (item.type === 'rest') {
      totalDuration += item.duration;
      totalRestDuration += item.duration;
    }
  }
  return {
    totalDuration,
    totalActionDuration,
    totalRestDuration,
    rounds,
    warmupRounds,
    coreRounds,
    sprintRounds,
    excitementPoints,
  };
}

// ============================================================
// BreathingLight — 内联简易呼吸灯
// 径向渐变圆 + CSS 动画（梦幻粉紫色调）
// prefers-reduced-motion 由全局 index.css 自动将动画时长降为 0.01ms（静态光晕）
// ============================================================
function BreathingLight() {
  return (
    <div className="flex flex-col items-center gap-6">
      <div
        className="breathing-light"
        style={{
          width: 220,
          height: 220,
          borderRadius: '50%',
          background:
            'radial-gradient(circle, rgba(255,143,171,0.55) 0%, rgba(199,125,255,0.28) 50%, transparent 75%)',
          animation: 'rmg-breathing 4s ease-in-out infinite',
        }}
      />
      <p className="text-sm text-text-muted">跟随光晕，缓缓深呼吸…</p>
      <style>{`@keyframes rmg-breathing{0%,100%{transform:scale(0.85);opacity:0.65}50%{transform:scale(1.1);opacity:1}}`}</style>
    </div>
  );
}

// ============================================================
// StarRating — 5 星评分（评分后仍可点击修改，≥44×44）
// ============================================================
interface StarRatingProps {
  value: number;
  onChange: (v: number) => void;
}
function StarRating({ value, onChange }: StarRatingProps) {
  const [hover, setHover] = useState(0);
  const display = hover > 0 ? hover : value;
  return (
    <div className="flex items-center gap-2" onMouseLeave={() => setHover(0)}>
      {[1, 2, 3, 4, 5].map((star) => {
        const active = star <= display;
        return (
          <Button
            key={star}
            type="button"
            variant="ghost"
            size="icon"
            className="size-11 rounded-full"
            onMouseEnter={() => setHover(star)}
            onClick={() => onChange(star)}
            aria-label={`${star} 星`}
          >
            <Star
              className="size-6 transition-colors"
              fill={active ? 'currentColor' : 'none'}
              color={active ? '#ff8fab' : '#c4b5c9'}
              strokeWidth={active ? 0 : 2}
            />
          </Button>
        );
      })}
    </div>
  );
}

// ============================================================
// LandingPage 主组件
// ============================================================
export function LandingPage() {
  // ---- store：编排时间线 / 兴奋打点 / 总时长 / 重置 ----
  const compiled = useAppStore((s) => s.compiled);
  const excitementPoints = useAppStore((s) => s.excitementPoints);
  const totalDurationSec = useAppStore((s) => s.totalDurationSec);
  const reset = useAppStore((s) => s.reset);

  // ---- 阶段 ----
  const [phase, setPhase] = useState<Phase>('breathing');
  const [breathingLeft, setBreathingLeft] = useState(BREATHING_DURATION_SEC);

  // ---- 评分 / 收藏 ----
  const [rating, setRating] = useState(0);
  const [favLabel, setFavLabel] = useState('');
  const [favorited, setFavorited] = useState(false);

  // ---- 导出防重 ----
  const [exporting, setExporting] = useState(false);

  // ---- 落盘守卫（避免重复保存历史 / 收藏） ----
  const historySavedRef = useRef(false);
  const favoriteSavedRef = useRef(false);

  // ---- 呼吸倒计时：到 0 自动进入评分 ----
  useEffect(() => {
    if (phase !== 'breathing') return;
    if (breathingLeft <= 0) {
      setPhase('rating');
      return;
    }
    const t = setTimeout(() => setBreathingLeft((n) => n - 1), 1000);
    return () => clearTimeout(t);
  }, [phase, breathingLeft]);

  // ---- 提前结束呼吸，直接进入评分 ----
  const handleSkipBreathing = useCallback(() => {
    setBreathingLeft(0);
    setPhase('rating');
  }, []);

  // ---- 评分变更（评分后仍可点击修改） ----
  const handleRatingChange = useCallback((v: number) => {
    setRating(v);
  }, []);

  // ---- 生成历史条目（含 stats，从真实 compiled 构造） ----
  const buildHistoryEntry = useCallback((): HistoryEntry | null => {
    if (!compiled) return null;
    const stats = computeStats(compiled, excitementPoints);
    const seq: CompiledSequence = { timeline: compiled, stats };
    return {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      timestamp: Date.now(),
      totalDuration: totalDurationSec,
      stats,
      rating: rating > 0 ? rating : undefined,
      sequence: seq,
    };
  }, [compiled, excitementPoints, totalDurationSec, rating]);

  // ---- 加入收藏（空标签默认 "未命名"，仅保存一次） ----
  const handleAddFavorite = useCallback(() => {
    if (favoriteSavedRef.current) return;
    const seq = compiled;
    if (!seq) return;
    const stats = computeStats(seq, excitementPoints);
    const compiledSeq: CompiledSequence = { timeline: seq, stats };
    const label = favLabel.trim() || '未命名';
    saveFavorite({
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      label,
      timestamp: Date.now(),
      sequence: compiledSeq,
    })
      .then(() => {
        favoriteSavedRef.current = true;
        setFavorited(true);
      })
      .catch((e) => {
        console.warn('[LandingPage] 收藏保存失败', e);
        alert('收藏保存失败，请重试');
      });
  }, [compiled, excitementPoints, favLabel]);

  // ---- 完成：落盘历史（仅一次）→ 进入 done ----
  const handleFinish = useCallback(() => {
    if (!historySavedRef.current) {
      historySavedRef.current = true;
      const entry = buildHistoryEntry();
      if (entry) {
        saveHistory(entry).catch((e) => {
          console.warn('[LandingPage] 历史保存失败', e);
        });
      }
    }
    setPhase('done');
  }, [buildHistoryEntry]);

  // ---- 返回首页：重置 store，由父级路由切回首页 ----
  const handleBackHome = useCallback(() => {
    reset();
  }, [reset]);

  // ---- 导出编排（buildExportData 无需占位参数，自动拉真实配置） ----
  const handleExport = useCallback(async () => {
    setExporting(true);
    try {
      const data = await buildExportData();
      downloadExport(data);
    } catch (e) {
      alert(e instanceof Error ? e.message : '导出失败');
    } finally {
      setExporting(false);
    }
  }, []);

  // ---- 编译时间线缺失兜底 ----
  const hasCompiled = useMemo(() => !!compiled && compiled.length > 0, [compiled]);

  // ============================================================
  // 渲染
  // ============================================================
  if (!hasCompiled) {
    return (
      <div className="flex min-h-full w-full items-center justify-center bg-bg p-4">
        <div className="text-center">
          <p className="mb-4 text-text-muted">没有可用的编排数据</p>
          <Button onClick={handleBackHome}>
            <Home className="size-4" /> 返回首页
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="h-full w-full overflow-y-auto bg-bg">
      <div className="mx-auto flex min-h-full w-full max-w-2xl flex-col items-center justify-center px-4 py-10">
        {/* ============ 呼吸阶段 ============ */}
        {phase === 'breathing' && (
          <div className="flex flex-col items-center gap-8">
            <h2 className="text-2xl font-semibold text-text">体验结束</h2>
            <BreathingLight />
            <p className="text-sm text-text-muted">
              请放松，{breathingLeft} 秒后进入评分
            </p>
            <Button
              variant="outline"
              className="min-w-[140px]"
              onClick={handleSkipBreathing}
            >
              提前结束
            </Button>
          </div>
        )}

        {/* ============ 评分阶段 ============ */}
        {phase === 'rating' && (
          <Card className="w-full">
            <CardContent className="flex flex-col gap-6 p-6">
              <div className="text-center">
                <h2 className="text-2xl font-semibold text-text">
                  为本次体验评分
                </h2>
                <p className="mt-1 text-sm text-text-muted">
                  点击星星打分，可随时修改
                </p>
              </div>

              {/* 星星评分（≥44×44，评分后仍可改） */}
              <div className="flex justify-center">
                <StarRating value={rating} onChange={handleRatingChange} />
              </div>

              {/* 评分后显示收藏区 */}
              {rating > 0 && (
                <div className="flex flex-col gap-3 rounded-sm bg-hover p-4">
                  <label className="text-sm font-medium text-text">
                    收藏这次编排（可选）
                  </label>
                  <Input
                    type="text"
                    placeholder="给这次编排起个名字（留空则为「未命名」）"
                    value={favLabel}
                    onChange={(e) => setFavLabel(e.target.value)}
                    disabled={favorited}
                  />
                  <div className="flex gap-2">
                    <Button
                      variant={favorited ? 'secondary' : 'outline'}
                      className="min-w-[120px] flex-1"
                      onClick={handleAddFavorite}
                      disabled={favorited}
                    >
                      <Heart className="size-4" />
                      {favorited ? '已收藏' : '加入收藏'}
                    </Button>
                    <Button
                      variant="default"
                      className="min-w-[120px] flex-1"
                      onClick={handleFinish}
                    >
                      完成
                    </Button>
                  </div>
                </div>
              )}

              {/* 未评分时也可直接完成 */}
              {rating === 0 && (
                <Button variant="ghost" className="w-full" onClick={handleFinish}>
                  跳过评分
                </Button>
              )}
            </CardContent>
          </Card>
        )}

        {/* ============ 完成阶段 ============ */}
        {phase === 'done' && (
          <Card className="w-full">
            <CardContent className="flex flex-col gap-4 p-6">
              <div className="text-center">
                <h2 className="text-2xl font-semibold text-text">
                  {rating > 0 ? `感谢 ${rating} 星评分` : '已保存'}
                </h2>
                <p className="mt-1 text-sm text-text-muted">
                  历史记录已落盘{favorited ? '，编排已加入收藏' : ''}
                </p>
              </div>
              <div className="flex flex-col gap-2">
                <Button
                  variant="default"
                  className="w-full"
                  onClick={handleExport}
                  disabled={exporting}
                >
                  <Download className="size-4" />
                  {exporting ? '导出中…' : '导出编排'}
                </Button>
                <Button
                  variant="outline"
                  className="w-full"
                  onClick={handleBackHome}
                >
                  <Home className="size-4" /> 返回首页
                </Button>
              </div>
            </CardContent>
          </Card>
        )}
      </div>
    </div>
  );
}
