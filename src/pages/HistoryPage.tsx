// ============================================================
// HistoryPage — 历史与收藏合并页（v2）
// 合并 v1 的 HistoryStats + HistoryDetail 为单一页面，内部用 view 状态切换列表/详情
//
// 修复 v1 全部已知问题：
//   1) HistoryStats 与 Sidebar 重复 → v2 合并为单一 HistoryPage
//   2) 历史无删除 → 加删除按钮 + 确认对话框
//   3) 历史无搜索 → 加搜索框（按动作名 / 时长）
//   4) PHASE_LABELS/COLORS 本地重复 → 从 @/lib/constants 引入
//   5) formatMs 本地重复 → 从 @/lib/constants 引入（formatMs / formatSec）
//   6) 单位 bug：entry.totalDuration(秒) 与 stats.totalDuration(毫秒) 混用 → 统一秒→毫秒换算
//   7) generateWarmAdvice 虚假承诺「自动提高权重 15%」→ 改为诚实建议文案
//   8) 图例遗漏 sprint_accel/sprint_peak/landing → 用 PHASE_ORDER 全展示
//   9) loadStats 每次渲染调用 → 改用 useMemo
//   10) 导入无预览 → 导入时先 validateImport，预览文件名/时长，确认后加载
//   11) 触控目标过小 → 全部可点目标 ≥ 44×44px
// ============================================================
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
} from "react";
import {
  ArrowLeft,
  Check,
  ChevronRight,
  Clock,
  Copy,
  FileJson,
  Play,
  Search,
  Sparkles,
  Star,
  Trash2,
  X,
} from "lucide-react";
import { Button } from "@/ui/button";
import { Badge } from "@/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/ui/card";
import { Input } from "@/ui/input";
import { useAppStore } from "@/state/store";
import {
  PHASE_COLORS,
  PHASE_LABELS,
  PHASE_ORDER,
  formatMs,
  formatSec,
} from "@/lib/constants";
import { deleteHistory, loadHistory, searchHistory } from "@/storage/history";
import { loadFavorites, removeFavorite } from "@/storage/favorites";
import { validateImport } from "@/storage/export";
import type { ExportData } from "@/storage/export";
import type {
  ExcitementPoint,
  Favorite,
  HistoryEntry,
  Phase,
  TimelineItem,
} from "@/core/types";

// --- 子标签 / 视图类型 ---
type SubTab = "history" | "favorites" | "stats";
type View = "list" | "detail";

// --- 使用统计类型 ---
interface UsageStats {
  totalSessions: number;
  totalDurationMs: number;
  topActions: { name: string; count: number }[];
  averageRating: number;
}

// --- 从历史计算统计（用 useMemo 包裹，避免 v1 每次渲染调用 loadStats） ---
function computeStats(history: HistoryEntry[]): UsageStats | null {
  if (history.length === 0) return null;
  let totalDurationMs = 0;
  let totalRating = 0;
  let ratedCount = 0;
  const actionCounts = new Map<string, number>();
  for (const entry of history) {
    // 修复 v1 单位 bug：entry.totalDuration 是秒，需 *1000 转毫秒
    totalDurationMs += entry.totalDuration * 1000;
    if (entry.rating) {
      totalRating += entry.rating;
      ratedCount++;
    }
    const seen = new Set<string>();
    for (const item of entry.sequence.timeline) {
      if (item.type === "action" && !seen.has(item.name)) {
        seen.add(item.name);
        actionCounts.set(item.name, (actionCounts.get(item.name) ?? 0) + 1);
      }
    }
  }
  const topActions = [...actionCounts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([name, count]) => ({ name, count }));
  return {
    totalSessions: history.length,
    totalDurationMs,
    topActions,
    averageRating:
      ratedCount > 0 ? Math.round((totalRating / ratedCount) * 10) / 10 : 0,
  };
}

// --- 愉悦曲线贝塞尔插值（复用 v1 generatePleasureCurve 逻辑） ---
function generatePleasureCurve(
  points: ExcitementPoint[],
  totalMs: number,
): string {
  if (points.length === 0 || totalMs <= 0) return "";
  const width = 100;
  const height = 60;
  const data = points.map((p) => ({
    x: (p.elapsedMs / totalMs) * width,
    y: height - Math.min(p.bpm / 200, 1) * height,
  }));
  if (data.length === 1) {
    return `M ${data[0].x} ${height} L ${data[0].x} ${data[0].y}`;
  }
  let path = `M 0 ${height} L ${data[0].x} ${data[0].y}`;
  for (let i = 0; i < data.length - 1; i++) {
    const curr = data[i];
    const next = data[i + 1];
    const cpx1 = curr.x + (next.x - curr.x) * 0.4;
    const cpx2 = curr.x + (next.x - curr.x) * 0.6;
    path += ` C ${cpx1} ${curr.y}, ${cpx2} ${next.y}, ${next.x} ${next.y}`;
  }
  path += ` L ${width} ${height} Z`;
  return path;
}

// --- 智能调理建议（诚实文案：不声称「已自动提高权重」） ---
function generateWarmAdvice(points: ExcitementPoint[]): string {
  if (points.length === 0) {
    return "本次体验暂无打点记录。下次感到愉悦时可双击屏幕记录打点，帮助我们更精准地理解您的偏好。";
  }
  const actionCounts: Record<string, number> = {};
  const phaseCounts: Record<string, number> = {};
  for (const p of points) {
    actionCounts[p.actionName] = (actionCounts[p.actionName] ?? 0) + 1;
    phaseCounts[p.phase] = (phaseCounts[p.phase] ?? 0) + 1;
  }
  const topAction = Object.entries(actionCounts).sort(
    (a, b) => b[1] - a[1],
  )[0];
  const topPhase = Object.entries(phaseCounts).sort(
    (a, b) => b[1] - a[1],
  )[0];
  const phaseLabel = PHASE_LABELS[topPhase[0] as Phase] ?? topPhase[0];
  const parts = [
    `检测到您在「${phaseLabel}」阶段对动作「${topAction[0]}」的打点较为高频（共 ${topAction[1]} 次），您的身体对此动作组合较为敏感。`,
    `建议下次编排时适当提高该动作的出现比例，或延长其单次时长，以延续愉悦体验。`,
  ];
  if (points.length >= 3) {
    parts.push(
      `本次共记录 ${points.length} 个打点，愉悦密度较高，可保持当前时长设定继续探索。`,
    );
  }
  return parts.join("");
}

// --- 读取导入文件（v2 暂无 readImportFile，内联：读文本 → 解析 → validateImport） ---
function readImportFile(file: File): Promise<ExportData> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const json = JSON.parse(reader.result as string);
        const result = validateImport(json);
        if (!result.ok) throw new Error(result.error);
        resolve(result.data);
      } catch (e) {
        reject(
          new Error(`解析失败：${e instanceof Error ? e.message : String(e)}`),
        );
      }
    };
    reader.onerror = () => reject(new Error("读取文件失败"));
    reader.readAsText(file);
  });
}

// --- 星级评分渲染 ---
function renderStars(rating: number): string {
  return "★".repeat(rating) + "☆".repeat(5 - rating);
}

// ============================================================
// 主组件
// ============================================================
export function HistoryPage() {
  const compilationDone = useAppStore((s) => s.compilationDone);

  // --- 内部状态（不用路由，纯状态切换列表/详情） ---
  const [view, setView] = useState<View>("list");
  const [activeTab, setActiveTab] = useState<SubTab>("history");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState("");

  const [history, setHistory] = useState<HistoryEntry[]>([]);
  const [favorites, setFavorites] = useState<Favorite[]>([]);
  const [importError, setImportError] = useState<string | null>(null);
  const [importPreview, setImportPreview] = useState<{
    filename: string;
    durationSec: number;
    data: ExportData;
  } | null>(null);
  const [copied, setCopied] = useState(false);
  const [tooltip, setTooltip] = useState<{
    point: ExcitementPoint;
    pct: number;
  } | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);

  // --- 重新加载历史 / 收藏 ---
  const reloadHistory = useCallback(async () => {
    setHistory(await loadHistory());
  }, []);
  const reloadFavorites = useCallback(async () => {
    setFavorites(await loadFavorites());
  }, []);

  // 挂载即加载收藏；历史由下方搜索 effect 统一驱动（空查询 = 全量）
  useEffect(() => {
    void reloadFavorites();
  }, [reloadFavorites]);

  // --- 搜索历史（按动作名 / 时长），空查询回退全量 ---
  useEffect(() => {
    let cancelled = false;
    const q = searchQuery.trim();
    const run = q ? searchHistory(q) : loadHistory();
    run.then((list) => {
      if (!cancelled) setHistory(list);
    });
    return () => {
      cancelled = true;
    };
  }, [searchQuery]);

  // --- 统计（useMemo，修复 v1 每次渲染调用 loadStats） ---
  const stats = useMemo(() => computeStats(history), [history]);

  // --- 当前选中的历史详情 ---
  const selectedEntry = useMemo<HistoryEntry | null>(() => {
    if (!selectedId) return null;
    return history.find((h) => h.id === selectedId) ?? null;
  }, [selectedId, history]);

  // --- 详情派生数据 ---
  const excitementPoints = useMemo(
    () => selectedEntry?.stats?.excitementPoints ?? [],
    [selectedEntry],
  );
  // 修复 v1 单位 bug：entry.totalDuration 是秒 → *1000 转毫秒；兜底用 stats.totalDuration
  const totalDurationMs = useMemo(() => {
    const e = selectedEntry;
    if (!e) return 1;
    return e.totalDuration * 1000 || e.sequence.stats.totalDuration || 1;
  }, [selectedEntry]);
  const curvePath = useMemo(
    () => generatePleasureCurve(excitementPoints, totalDurationMs),
    [excitementPoints, totalDurationMs],
  );
  const warmAdvice = useMemo(
    () => generateWarmAdvice(excitementPoints),
    [excitementPoints],
  );
  const aiPrompt = useMemo(() => {
    if (!selectedEntry) return "";
    const durMin = Math.round(selectedEntry.totalDuration / 60);
    const pointsList = excitementPoints
      .map((p, i) => {
        const time = formatMs(p.elapsedMs);
        const phaseLabel = PHASE_LABELS[p.phase] ?? p.phase;
        return `${i + 1}. 在第 ${time}（${phaseLabel} · BPM ${p.bpm}），我对动作「${p.actionName}」感到极度兴奋。`;
      })
      .join("\n");
    return `你是一位资深的生理感官调频专家。这是我在《节奏按摩引导器 v2》中完成的一轮体验编排反馈：

---
【本次总体编排时间】：${durMin} 分钟
【总轮次】：${selectedEntry.stats.rounds} 轮（热身 ${selectedEntry.stats.warmupRounds} + 核心 ${selectedEntry.stats.coreRounds} + 冲刺 ${selectedEntry.stats.sprintRounds}）
【我的极度兴奋打点反馈】：
${pointsList || "（本次无打点记录）"}
---

请根据敏感度唤醒循环与快感最强动作优先级规则，为我逆向定制一版下一轮的黄金体验序列。
要求：
1. 缩短非兴奋动作在核心阶段的比例，将我极爽的动作比例上调 50%；
2. 针对高 BPM 的冲刺加速段延长动作 15 秒；
3. 输出一份最适合我今日体验升级的定制化编排参数推荐。`;
  }, [selectedEntry, excitementPoints]);

  // ===================== 事件处理 =====================
  const openDetail = useCallback((id: string) => {
    setSelectedId(id);
    setView("detail");
    setTooltip(null);
  }, []);

  const backToList = useCallback(() => {
    setView("list");
    setSelectedId(null);
    setTooltip(null);
  }, []);

  const handleDeleteHistory = useCallback(
    async (id: string) => {
      if (!window.confirm("确定删除这条历史记录吗？此操作不可撤销。")) return;
      await deleteHistory(id);
      await reloadHistory();
    },
    [reloadHistory],
  );

  const handleLoadFavorite = useCallback(
    (fav: Favorite) => {
      // v2 store 的 compilationDone 接收 TimelineItem[]（取 sequence.timeline）
      compilationDone(fav.sequence.timeline);
    },
    [compilationDone],
  );

  const handleDeleteFavorite = useCallback(
    async (id: string) => {
      if (!window.confirm("确定删除这条收藏吗？")) return;
      await removeFavorite(id);
      await reloadFavorites();
    },
    [reloadFavorites],
  );

  const handleImportClick = useCallback(() => {
    setImportError(null);
    fileInputRef.current?.click();
  }, []);

  const handleFileChange = useCallback(
    async (e: ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      if (!file) return;
      setImportError(null);
      try {
        const data = await readImportFile(file);
        // 预览：取第一条收藏或第一条历史的时长（秒）作为代表时长
        const firstFav = data.favorites[0];
        const firstHist = data.history[0];
        const durationSec = firstFav
          ? firstFav.sequence.stats.totalDuration / 1000
          : firstHist
            ? firstHist.totalDuration
            : 0;
        setImportPreview({ filename: file.name, durationSec, data });
      } catch (err) {
        setImportError(err instanceof Error ? err.message : "导入失败");
      }
      if (fileInputRef.current) fileInputRef.current.value = "";
    },
    [],
  );

  const confirmImport = useCallback(() => {
    if (!importPreview) return;
    // 优先加载第一条收藏的编排，否则第一条历史的编排
    const timeline: TimelineItem[] | undefined =
      importPreview.data.favorites[0]?.sequence.timeline ??
      importPreview.data.history[0]?.sequence.timeline;
    if (timeline) compilationDone(timeline);
    setImportPreview(null);
  }, [importPreview, compilationDone]);

  const handleLoadSequence = useCallback(() => {
    if (!selectedEntry) return;
    compilationDone(selectedEntry.sequence.timeline);
  }, [selectedEntry, compilationDone]);

  const handleCopyPrompt = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(aiPrompt);
      setCopied(true);
      setTimeout(() => setCopied(false), 2500);
    } catch {
      // 降级：临时 textarea + execCommand
      const ta = document.createElement("textarea");
      ta.value = aiPrompt;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      try {
        document.execCommand("copy");
        setCopied(true);
        setTimeout(() => setCopied(false), 2500);
      } catch {
        setImportError("复制失败，请手动选择文本复制");
      }
      document.body.removeChild(ta);
    }
  }, [aiPrompt]);

  const handleParticleClick = useCallback(
    (point: ExcitementPoint, pct: number) => {
      setTooltip((prev) =>
        prev?.point === point ? null : { point, pct },
      );
    },
    [],
  );

  const subTabs: { key: SubTab; label: string }[] = [
    { key: "history", label: "历史" },
    { key: "favorites", label: "收藏" },
    { key: "stats", label: "统计" },
  ];

  // ===================== 详情视图 =====================
  if (view === "detail") {
    if (!selectedEntry) {
      return (
        <div className="h-full w-full overflow-y-auto bg-bg">
          <div className="mx-auto flex max-w-2xl flex-col gap-4 px-4 py-6">
            <Button
              variant="secondary"
              onClick={backToList}
              className="w-fit"
            >
              <ArrowLeft className="size-4" />
              返回列表
            </Button>
            <Card>
              <CardContent className="p-6 text-text-muted">
                未找到该历史记录
              </CardContent>
            </Card>
          </div>
        </div>
      );
    }

    // 阶段分布条数据：仅 action / rest（transition/end 无时长）
    const segments = selectedEntry.sequence.timeline.filter(
      (item) => item.type === "action" || item.type === "rest",
    );

    return (
      <div className="h-full w-full overflow-y-auto bg-bg">
        <div className="mx-auto flex max-w-2xl flex-col gap-5 px-4 py-6">
          {/* 顶部：返回 + 标题 */}
          <div className="flex items-center gap-3">
            <Button
              variant="secondary"
              size="icon"
              onClick={backToList}
              aria-label="返回列表"
            >
              <ArrowLeft className="size-4" />
            </Button>
            <div className="flex flex-col">
              <h2 className="text-xl font-semibold text-text">体验复盘</h2>
              <div className="text-xs text-text-muted">
                {new Date(selectedEntry.timestamp).toLocaleString("zh-CN")}
              </div>
            </div>
          </div>

          {/* 概要信息 */}
          <Card>
            <CardContent className="flex flex-wrap items-center gap-2 p-4 text-sm">
              <Badge variant="secondary" className="gap-1">
                <Clock className="size-3" />
                {formatSec(selectedEntry.totalDuration)}
              </Badge>
              <Badge variant="secondary">{selectedEntry.stats.rounds} 轮</Badge>
              {selectedEntry.rating ? (
                <Badge className="gap-1">
                  <Star className="size-3" />
                  {renderStars(selectedEntry.rating)}
                </Badge>
              ) : (
                <Badge variant="outline">未评分</Badge>
              )}
            </CardContent>
          </Card>

          {/* 阶段分布条 */}
          <Card>
            <CardHeader>
              <CardTitle className="text-base">阶段分布</CardTitle>
            </CardHeader>
            <CardContent className="flex flex-col gap-3">
              <div className="flex h-6 w-full overflow-hidden rounded-full bg-hover">
                {segments.map((item, i) => {
                  const dur = item.duration;
                  const pct = (dur / totalDurationMs) * 100;
                  if (pct <= 0) return null;
                  const phase = item.phase;
                  const label =
                    item.type === "action" ? item.name : `休息(${PHASE_LABELS[phase]})`;
                  return (
                    <div
                      key={i}
                      title={`${label} · ${formatMs(dur)}`}
                      style={{
                        width: `${pct}%`,
                        backgroundColor: PHASE_COLORS[phase],
                        opacity: item.type === "rest" ? 0.35 : 0.85,
                      }}
                    />
                  );
                })}
              </div>
              {/* 图例：用 PHASE_ORDER 全展示（修复 v1 遗漏 sprint_accel/sprint_peak/landing） */}
              <div className="flex flex-wrap gap-x-4 gap-y-2 pt-1">
                {PHASE_ORDER.map((p) => (
                  <div
                    key={p}
                    className="flex items-center gap-1.5 text-xs text-text-muted"
                  >
                    <span
                      className="inline-block size-2.5 rounded-full"
                      style={{ backgroundColor: PHASE_COLORS[p] }}
                    />
                    {PHASE_LABELS[p]}
                  </div>
                ))}
              </div>
            </CardContent>
          </Card>

          {/* 快感热力图 */}
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center justify-between text-base">
                <span>快感热力图</span>
                <Badge variant="secondary">
                  {excitementPoints.length > 0
                    ? `${excitementPoints.length} 个打点`
                    : "暂无打点"}
                </Badge>
              </CardTitle>
            </CardHeader>
            <CardContent className="flex flex-col gap-2">
              <div className="relative h-16 w-full rounded-md bg-gradient-to-r from-accent/20 via-accent-2/30 to-accent/20">
                {excitementPoints.map((point, i) => {
                  const pct = Math.min(
                    100,
                    Math.max(0, (point.elapsedMs / totalDurationMs) * 100),
                  );
                  return (
                    <button
                      key={i}
                      type="button"
                      onClick={() => handleParticleClick(point, pct)}
                      aria-label={`打点 ${point.actionName} ${formatMs(point.elapsedMs)}`}
                      className="absolute top-1/2 flex h-11 w-11 -translate-x-1/2 -translate-y-1/2 cursor-pointer items-center justify-center"
                      style={{ left: `${pct}%` }}
                    >
                      <span
                        className="block size-3 rounded-full shadow-soft ring-2 ring-white"
                        style={{ backgroundColor: PHASE_COLORS[point.phase] }}
                      />
                    </button>
                  );
                })}
                {/* tooltip */}
                {tooltip && (
                  <div
                    className="pointer-events-none absolute -top-2 z-10 -translate-x-1/2 -translate-y-full rounded-md border border-border bg-card px-2 py-1 text-xs shadow-soft"
                    style={{ left: `${tooltip.pct}%` }}
                  >
                    <div className="font-medium text-text">
                      {tooltip.point.actionName}
                    </div>
                    <div className="text-text-muted">
                      {formatMs(tooltip.point.elapsedMs)} ·{" "}
                      {PHASE_LABELS[tooltip.point.phase]} · BPM{" "}
                      {tooltip.point.bpm}
                    </div>
                  </div>
                )}
              </div>
              {/* 时间刻度 */}
              <div className="flex justify-between text-[10px] text-text-muted">
                <span>00:00</span>
                <span>{formatMs(totalDurationMs * 0.25)}</span>
                <span>{formatMs(totalDurationMs * 0.5)}</span>
                <span>{formatMs(totalDurationMs * 0.75)}</span>
                <span>{formatMs(totalDurationMs)}</span>
              </div>

              {/* 愉悦曲线 SVG（贝塞尔插值） */}
              {curvePath && (
                <svg
                  className="mt-2 h-24 w-full"
                  viewBox="0 0 100 60"
                  preserveAspectRatio="none"
                >
                  <defs>
                    <linearGradient id="pleasureGrad" x1="0%" y1="0%" x2="100%" y2="0%">
                      <stop offset="0%" stopColor="#c4a7ff" stopOpacity="0.3" />
                      <stop offset="50%" stopColor="#ff8fab" stopOpacity="0.6" />
                      <stop offset="100%" stopColor="#ff4d8d" stopOpacity="0.4" />
                    </linearGradient>
                  </defs>
                  <path d={curvePath} fill="url(#pleasureGrad)" />
                  {excitementPoints.map((p, i) => {
                    const cx = (p.elapsedMs / totalDurationMs) * 100;
                    const cy = 60 - Math.min(p.bpm / 200, 1) * 60;
                    return (
                      <circle
                        key={i}
                        cx={cx}
                        cy={cy}
                        r="1.5"
                        fill="#fff"
                        stroke="#ff4d8d"
                        strokeWidth="0.6"
                      />
                    );
                  })}
                </svg>
              )}
            </CardContent>
          </Card>

          {/* 打点明细列表 */}
          {excitementPoints.length > 0 && (
            <Card>
              <CardHeader>
                <CardTitle className="text-base">打点明细</CardTitle>
              </CardHeader>
              <CardContent className="flex flex-col gap-2">
                {excitementPoints.map((point, i) => (
                  <div
                    key={i}
                    className="flex items-center gap-3 rounded-md bg-hover/60 p-2"
                  >
                    <span
                      className="flex size-6 shrink-0 items-center justify-center rounded-full text-xs font-medium text-white"
                      style={{ backgroundColor: PHASE_COLORS[point.phase] }}
                    >
                      {i + 1}
                    </span>
                    <div className="flex flex-col">
                      <span className="text-sm font-medium text-text">
                        {point.actionName}
                      </span>
                      <span className="text-xs text-text-muted">
                        {formatMs(point.elapsedMs)} ·{" "}
                        {PHASE_LABELS[point.phase]} · BPM {point.bpm}
                      </span>
                    </div>
                  </div>
                ))}
              </CardContent>
            </Card>
          )}

          {/* AI 调理建议 */}
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-base">
                <Sparkles className="size-4 text-accent" />
                智能调理建议
              </CardTitle>
            </CardHeader>
            <CardContent className="flex flex-col gap-4">
              <p className="text-sm leading-relaxed text-text">{warmAdvice}</p>

              <div className="flex flex-col gap-2">
                <div className="text-sm font-medium text-text">AI 优化指令</div>
                <p className="text-xs text-text-muted">
                  一键复制以下指令发送给 AI，获取基于本次体验数据定制的下一代编排方案。
                </p>
                <pre className="max-h-60 overflow-auto whitespace-pre-wrap rounded-md border border-border bg-hover/50 p-3 text-xs leading-relaxed text-text">
                  {aiPrompt}
                </pre>
                <Button onClick={handleCopyPrompt} className="w-fit">
                  {copied ? (
                    <>
                      <Check className="size-4" />
                      已复制到剪贴板
                    </>
                  ) : (
                    <>
                      <Copy className="size-4" />
                      复制 AI 迭代指令
                    </>
                  )}
                </Button>
              </div>
            </CardContent>
          </Card>

          {/* 底部操作 */}
          <div className="flex gap-3 pb-2">
            <Button
              variant="secondary"
              onClick={backToList}
              className="flex-1"
            >
              <ArrowLeft className="size-4" />
              返回列表
            </Button>
            <Button onClick={handleLoadSequence} className="flex-1">
              <Play className="size-4" />
              加载此编排
            </Button>
          </div>
        </div>
      </div>
    );
  }

  // ===================== 列表视图 =====================
  return (
    <div className="h-full w-full overflow-y-auto bg-bg">
      <div className="mx-auto flex max-w-2xl flex-col gap-5 px-4 py-6">
        {/* 标题 */}
        <div className="flex flex-col gap-1">
          <h1 className="text-2xl font-semibold text-text">历史与收藏</h1>
          <p className="text-sm text-text-muted">您的使用记录、收藏与统计</p>
        </div>

        {/* 隐藏的文件输入 */}
        <input
          ref={fileInputRef}
          type="file"
          accept=".json"
          className="hidden"
          onChange={handleFileChange}
        />

        {/* 子标签（≥44px） */}
        <div className="flex gap-1 rounded-full border border-border bg-card p-1">
          {subTabs.map((tab) => {
            const isActive = activeTab === tab.key;
            return (
              <button
                key={tab.key}
                type="button"
                onClick={() => setActiveTab(tab.key)}
                className={`flex min-h-[44px] flex-1 items-center justify-center rounded-full px-4 text-sm font-medium transition-colors ${
                  isActive
                    ? "bg-gradient-to-r from-accent to-accent-2 text-white shadow-soft"
                    : "text-text-muted hover:bg-hover"
                }`}
              >
                {tab.label}
              </button>
            );
          })}
        </div>

        {/* 历史 tab */}
        {activeTab === "history" && (
          <div className="flex flex-col gap-3">
            {/* 搜索框（≥44px） */}
            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-text-placeholder" />
              <Input
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="搜索动作名或时长（分钟）"
                className="pl-9"
              />
            </div>

            {history.length === 0 ? (
              <Card>
                <CardContent className="flex flex-col items-center gap-2 p-10 text-text-muted">
                  <span className="text-3xl">📂</span>
                  <span className="text-sm">
                    {searchQuery.trim() ? "没有匹配的历史记录" : "暂无历史记录"}
                  </span>
                </CardContent>
              </Card>
            ) : (
              history.map((h) => (
                <Card key={h.id}>
                  <CardContent className="flex items-center gap-2 p-3">
                    <button
                      type="button"
                      onClick={() => openDetail(h.id)}
                      className="flex min-h-[44px] flex-1 items-center justify-between gap-2 rounded-md text-left"
                    >
                      <div className="flex flex-col gap-1">
                        <div className="flex items-center gap-1.5 text-sm font-semibold text-text">
                          <Clock className="size-4 text-accent" />
                          {formatSec(h.totalDuration)}
                          <ChevronRight className="size-4 text-text-placeholder" />
                        </div>
                        <div className="text-xs text-text-muted">
                          {h.stats.rounds} 轮循环 ·{" "}
                          {h.rating ? renderStars(h.rating) : "未评分"}
                        </div>
                      </div>
                      <div className="text-right text-xs text-text-muted">
                        {new Date(h.timestamp).toLocaleString("zh-CN", {
                          month: "short",
                          day: "numeric",
                          hour: "2-digit",
                          minute: "2-digit",
                        })}
                      </div>
                    </button>
                    {/* 删除按钮（≥44×44px） */}
                    <Button
                      variant="ghost"
                      size="icon"
                      onClick={() => handleDeleteHistory(h.id)}
                      aria-label="删除历史记录"
                      className="text-text-muted hover:text-red-500"
                    >
                      <Trash2 className="size-4" />
                    </Button>
                  </CardContent>
                </Card>
              ))
            )}
          </div>
        )}

        {/* 收藏 tab */}
        {activeTab === "favorites" && (
          <div className="flex flex-col gap-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-sm text-text-muted">我的收藏列表</span>
              <Button variant="outline" size="sm" onClick={handleImportClick}>
                <FileJson className="size-4" />
                导入编排 JSON
              </Button>
            </div>

            {importError && (
              <Card className="border-red-200 bg-red-50">
                <CardContent className="p-3 text-sm text-red-600">
                  导入错误：{importError}
                </CardContent>
              </Card>
            )}

            {/* 导入预览（修复 v1 无预览） */}
            {importPreview && (
              <Card className="border-accent/40">
                <CardContent className="flex flex-col gap-3 p-4">
                  <div className="text-sm font-medium text-text">
                    导入预览
                  </div>
                  <div className="text-xs text-text-muted">
                    文件：{importPreview.filename}
                  </div>
                  <div className="text-xs text-text-muted">
                    代表时长：{formatSec(importPreview.durationSec)}
                  </div>
                  <div className="text-xs text-text-muted">
                    收藏 {importPreview.data.favorites.length} 条 · 历史{" "}
                    {importPreview.data.history.length} 条
                  </div>
                  <div className="flex gap-2">
                    <Button onClick={confirmImport} className="flex-1">
                      <Check className="size-4" />
                      确认加载
                    </Button>
                    <Button
                      variant="secondary"
                      onClick={() => setImportPreview(null)}
                      className="flex-1"
                    >
                      <X className="size-4" />
                      取消
                    </Button>
                  </div>
                </CardContent>
              </Card>
            )}

            {favorites.length === 0 ? (
              <Card>
                <CardContent className="flex flex-col items-center gap-2 p-10 text-text-muted">
                  <span className="text-3xl">⭐</span>
                  <span className="text-sm">
                    收藏夹空空如也，体验完成后可将编排加入收藏。
                  </span>
                </CardContent>
              </Card>
            ) : (
              favorites.map((f) => (
                <Card key={f.id}>
                  <CardContent className="flex items-center gap-2 p-3">
                    <button
                      type="button"
                      onClick={() => handleLoadFavorite(f)}
                      className="flex min-h-[44px] flex-1 items-center justify-between gap-2 rounded-md text-left"
                    >
                      <div className="flex flex-col gap-1">
                        <div className="flex items-center gap-1.5 text-sm font-semibold text-text">
                          <span className="text-accent">🌟</span>
                          {f.label || "未命名编排"}
                        </div>
                        <div className="text-xs text-text-muted">
                          时长 {formatSec(f.sequence.stats.totalDuration / 1000)}
                          {" · "}
                          {f.sequence.stats.rounds} 轮
                        </div>
                      </div>
                      <ChevronRight className="size-4 text-text-placeholder" />
                    </button>
                    {/* 删除按钮（≥44×44px） */}
                    <Button
                      variant="ghost"
                      size="icon"
                      onClick={() => handleDeleteFavorite(f.id)}
                      aria-label="删除收藏"
                      className="text-text-muted hover:text-red-500"
                    >
                      <Trash2 className="size-4" />
                    </Button>
                  </CardContent>
                </Card>
              ))
            )}
          </div>
        )}

        {/* 统计 tab */}
        {activeTab === "stats" && (
          <div className="flex flex-col gap-3">
            {!stats ? (
              <Card>
                <CardContent className="flex flex-col items-center gap-2 p-10 text-text-muted">
                  <span className="text-3xl">📊</span>
                  <span className="text-sm">
                    暂无足够数据，生成几次编排后再来查看吧
                  </span>
                </CardContent>
              </Card>
            ) : (
              <>
                <div className="grid grid-cols-2 gap-3">
                  <Card>
                    <CardContent className="flex flex-col items-center gap-1 p-5">
                      <span className="text-2xl font-bold text-accent">
                        {stats.totalSessions}
                      </span>
                      <span className="text-xs text-text-muted">累计次数</span>
                    </CardContent>
                  </Card>
                  <Card>
                    <CardContent className="flex flex-col items-center gap-1 p-5">
                      <span className="text-2xl font-bold text-accent">
                        {Math.round(stats.totalDurationMs / 60000)}
                      </span>
                      <span className="text-xs text-text-muted">累计分钟</span>
                    </CardContent>
                  </Card>
                </div>
                <Card>
                  <CardContent className="flex flex-col items-center gap-1 p-5">
                    <span className="text-2xl font-bold text-accent">
                      {stats.averageRating || "-"}
                      <span className="text-sm text-text-muted"> / 5</span>
                    </span>
                    <span className="text-xs text-text-muted">平均评分</span>
                  </CardContent>
                </Card>
                {stats.topActions.length > 0 && (
                  <Card>
                    <CardHeader>
                      <CardTitle className="text-base">
                        🔥 最常进行的动作
                      </CardTitle>
                    </CardHeader>
                    <CardContent className="flex flex-col gap-2">
                      {stats.topActions.map((act, index) => (
                        <div
                          key={act.name}
                          className="flex items-center justify-between text-sm"
                        >
                          <span className="text-text-muted">
                            {index + 1}. {act.name}
                          </span>
                          <span className="font-medium text-accent">
                            {act.count} 次
                          </span>
                        </div>
                      ))}
                    </CardContent>
                  </Card>
                )}
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
