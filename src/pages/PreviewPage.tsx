// ============================================================
// PreviewPage — 编排预览：统计概览 + 可编辑序列 + 模态编辑器 + 撤销重做
// 梦幻粉浅色主题 · 全部可点目标 ≥ 44×44px
//
// 修复 v1 Preview.tsx 全部已知 bug：
//   1) 锁按 index 做 key → 删除/移动后锁错位
//      → v2 用 `name::phase` 复合 lockKey，Set<string> 存储；重排时换算为编译器需要的 Map<actionIndex, name>
//   2) ALL_ACTION_NAMES 硬编码 → 从 @/lib/constants import
//   3) SOUND_LABELS 本地重复 → 从 @/lib/constants import（PAN_LABELS 仍本地）
//   4) 模态无 focus trap → v2 实现 Tab 循环 + Esc 关闭 + 打开聚焦首个输入
//   5) 放弃/重排无确认 → v2 加 window.confirm
//   6) 新增撤销重做：undoStack/futureStack（TimelineItem[][]），10 级
//   7) 触控小 → 全部 ≥ 44×44px
// ============================================================
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronDown,
  ChevronUp,
  Lock,
  LockOpen,
  Pencil,
  Plus,
  Redo2,
  RefreshCw,
  Trash2,
  Undo2,
  X,
  Play,
} from 'lucide-react';
import { Button } from '@/ui/button';
import { Card, CardContent } from '@/ui/card';
import { Input } from '@/ui/input';
import { Badge } from '@/ui/badge';
import { useAppStore } from '@/state/store';
import { compileSequence } from '@/core/compiler/compiler';
import { loadPreferences } from '@/storage/preferences';
import {
  ALL_ACTION_NAMES,
  PHASE_LABELS,
  SOUND_LABELS,
  formatMs,
} from '@/lib/constants';
import type { Phase, SoundType, TimelineItem } from '@/core/types';

// --- 声道模式显示标签（v1 也是本地定义，沿用） ---
const PAN_LABELS: Record<string, string> = {
  '-1': '⬅ 左耳',
  '0': '🎧 双耳',
  '1': '➡ 右耳',
  alternating: '🔀 交错',
};

// --- 过渡信号显示标签 ---
const SIGNAL_LABELS: Record<string, string> = {
  single_ding: '🔔 单音叮',
  double_ding: '🔔 双音叮',
  heavy_beats: '🥁 重音鼓',
};

// --- 撤销/重做栈最大深度 ---
const MAX_UNDO = 10;

// ============================================================
// computeStats：遍历时间线统计动作/休息时长与各阶段轮数
// （store 仅存 TimelineItem[]，不存 stats，需本地计算）
// ============================================================
function computeStats(timeline: TimelineItem[]) {
  let totalActionDuration = 0;
  let totalRestDuration = 0;
  let rounds = 0;
  let warmupRounds = 0;
  let coreRounds = 0;
  let sprintRounds = 0;

  for (const item of timeline) {
    if (item.type === 'action') {
      totalActionDuration += item.duration;
      rounds++;
      if (item.phase === 'warmup') warmupRounds++;
      else if (item.phase === 'core') coreRounds++;
      else if (
        item.phase === 'sprint_start' ||
        item.phase === 'sprint_accel' ||
        item.phase === 'sprint_peak'
      ) {
        sprintRounds++;
      }
    } else if (item.type === 'rest') {
      totalRestDuration += item.duration;
    }
  }

  return {
    totalDuration: totalActionDuration + totalRestDuration,
    totalActionDuration,
    totalRestDuration,
    rounds,
    warmupRounds,
    coreRounds,
    sprintRounds,
  };
}

// ============================================================
// buildLockedMap：把 Set<lockKey> 换算成编译器需要的 Map<actionIndex, name>
// 编译器在 pickForStage 内对每个 action 项自增 actionIndex；
// 因此遍历当前 timeline 时，仅对 action 类型自增本地计数器，命中 lockKey 即写入
// （非 action 项不计入 actionIndex，与编译器逻辑一致）
// ============================================================
function buildLockedMap(
  timeline: TimelineItem[],
  lockedKeys: Set<string>,
): Map<number, string> {
  const map = new Map<number, string>();
  if (lockedKeys.size === 0) return map;
  let actionIndex = 0;
  for (const item of timeline) {
    if (item.type !== 'action') continue;
    const key = `${item.name}::${item.phase}`;
    if (lockedKeys.has(key)) {
      map.set(actionIndex, item.name);
    }
    actionIndex++;
  }
  return map;
}

// ============================================================
// PreviewPage 主组件
// ============================================================
export function PreviewPage() {
  // --- store：compiled(TimelineItem[]) / totalDurationSec / compilationDone / startPlaying / reset
  //     以及重排所需的 phaseConfig / enabledActions / restRanges ---
  const compiled = useAppStore((s) => s.compiled);
  const totalDurationSec = useAppStore((s) => s.totalDurationSec);
  const phaseConfig = useAppStore((s) => s.phaseConfig);
  const enabledActions = useAppStore((s) => s.enabledActions);
  const restRanges = useAppStore((s) => s.restRanges);
  const compilationDone = useAppStore((s) => s.compilationDone);
  const startPlaying = useAppStore((s) => s.startPlaying);
  const reset = useAppStore((s) => s.reset);

  const prefs = loadPreferences();

  // --- 锁定 key 集合：`${name}::${phase}`，与 index 解耦，删除/移动不串位 ---
  const [lockedKeys, setLockedKeys] = useState<Set<string>>(new Set());
  const [editingIdx, setEditingIdx] = useState<number | null>(null);
  const [showStats, setShowStats] = useState(true);

  // --- 撤销/重做栈：TimelineItem[][]，最多 MAX_UNDO 级 ---
  const [undoStack, setUndoStack] = useState<TimelineItem[][]>([]);
  const [redoStack, setRedoStack] = useState<TimelineItem[][]>([]);

  // --- 模态 focus trap 容器 ---
  const modalRef = useRef<HTMLDivElement>(null);

  // --- 本地统计（store 不存 stats） ---
  const stats = useMemo(
    () => (compiled ? computeStats(compiled) : null),
    [compiled],
  );

  // --- 无编排时返回 null（由父路由守卫） ---
  if (!compiled || !stats) return null;

  // ============================================================
  // updateTimeline：写回 store 前先压栈 undo，清空 redo
  // ============================================================
  const updateTimeline = useCallback(
    (newTimeline: TimelineItem[]) => {
      setUndoStack((prev) => {
        const next = [...prev, compiled];
        // 截断到 MAX_UNDO 级（丢最早）
        if (next.length > MAX_UNDO) next.shift();
        return next;
      });
      setRedoStack([]);
      compilationDone(newTimeline);
    },
    [compiled, compilationDone],
  );

  // ============================================================
  // undo / redo：互逆压栈后调 compilationDone 写回 store
  // ============================================================
  const handleUndo = useCallback(() => {
    setUndoStack((prevUndo) => {
      if (prevUndo.length === 0) return prevUndo;
      const next = [...prevUndo];
      const top = next.pop()!;
      setRedoStack((prevRedo) => {
        const r = [...prevRedo, compiled];
        if (r.length > MAX_UNDO) r.shift();
        return r;
      });
      compilationDone(top);
      return next;
    });
  }, [compiled, compilationDone]);

  const handleRedo = useCallback(() => {
    setRedoStack((prevRedo) => {
      if (prevRedo.length === 0) return prevRedo;
      const next = [...prevRedo];
      const top = next.pop()!;
      setUndoStack((prevUndo) => {
        const u = [...prevUndo, compiled];
        if (u.length > MAX_UNDO) u.shift();
        return u;
      });
      compilationDone(top);
      return next;
    });
  }, [compiled, compilationDone]);

  // ============================================================
  // 交互：开始播放 / 重新随机编排 / 放弃
  // ============================================================
  const handleStart = useCallback(() => {
    startPlaying();
  }, [startPlaying]);

  const handleRecompile = useCallback(() => {
    // 重排需确认（避免误触丢失手动编辑）
    if (
      !window.confirm(
        '将根据锁定项重新随机编排其余部分，当前未锁定动作会被覆盖，确定继续？',
      )
    ) {
      return;
    }
    const totalMs = totalDurationSec * 1000;
    const lockedMap = buildLockedMap(compiled, lockedKeys);
    const seq = compileSequence(
      totalMs,
      prefs,
      lockedMap,
      phaseConfig,
      enabledActions,
      undefined,
      undefined,
      restRanges,
    );
    compilationDone(seq.timeline);
    setEditingIdx(null);
    // 重排后清空撤销/重做/锁定（新序列与旧栈不再对应）
    setUndoStack([]);
    setRedoStack([]);
    setLockedKeys(new Set());
  }, [
    compiled,
    lockedKeys,
    totalDurationSec,
    prefs,
    phaseConfig,
    enabledActions,
    restRanges,
    compilationDone,
  ]);

  const handleReset = useCallback(() => {
    if (!window.confirm('确定放弃当前编排返回首页？所有未保存的编辑将丢失。')) {
      return;
    }
    reset();
  }, [reset]);

  // ============================================================
  // 锁定切换：add/delete lockKey，与 index 无关
  // ============================================================
  const toggleLock = useCallback((name: string, phase: Phase) => {
    const key = `${name}::${phase}`;
    setLockedKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }, []);

  // ============================================================
  // 字段修改 / 删除 / 上移下移 / 新增
  // ============================================================
  const handleFieldChange = useCallback(
    (index: number, patch: Partial<TimelineItem>) => {
      const next = compiled.map((item, idx) =>
        idx === index ? ({ ...item, ...patch } as TimelineItem) : item,
      );
      updateTimeline(next);
    },
    [compiled, updateTimeline],
  );

  const deleteItem = useCallback(
    (index: number) => {
      const next = compiled.filter((_, idx) => idx !== index);
      updateTimeline(next);
      setEditingIdx(null);
    },
    [compiled, updateTimeline],
  );

  const moveItem = useCallback(
    (index: number, direction: 'up' | 'down') => {
      const target = direction === 'up' ? index - 1 : index + 1;
      if (target < 0 || target >= compiled.length) return;
      // 不允许与 end 标记交换位置（end 始终末尾）
      const targetItem = compiled[target];
      if (targetItem.type === 'end') return;
      const next = [...compiled];
      const tmp = next[index];
      next[index] = next[target];
      next[target] = tmp;
      updateTimeline(next);
      setEditingIdx(target);
    },
    [compiled, updateTimeline],
  );

  const addItem = useCallback(
    (type: 'action' | 'rest' | 'transition') => {
      const next = [...compiled];
      const endIdx = next.findIndex((it) => it.type === 'end');
      let newItem: TimelineItem;
      if (type === 'action') {
        newItem = {
          type: 'action',
          name: ALL_ACTION_NAMES[0] ?? '自定义动作',
          duration: 30000,
          bpm: 80,
          sound: 'woodblock' as SoundType,
          volume: 0.8,
          phase: 'core',
          pan: 0,
        };
      } else if (type === 'rest') {
        newItem = { type: 'rest', duration: 15000, phase: 'core' };
      } else {
        newItem = {
          type: 'transition',
          signal: 'single_ding',
          phase: 'core',
        };
      }
      const insertAt = endIdx !== -1 ? endIdx : next.length;
      next.splice(insertAt, 0, newItem);
      updateTimeline(next);
      setEditingIdx(insertAt);
    },
    [compiled, updateTimeline],
  );

  // ============================================================
  // 模态 focus trap：打开时聚焦首个可聚焦元素；Tab 循环；Esc 关闭
  // ============================================================
  useEffect(() => {
    if (editingIdx === null) return;
    const root = modalRef.current;
    if (!root) return;
    // 聚焦首个可聚焦元素
    const selector =
      'a[href], button:not([disabled]), input, select, textarea, [tabindex]:not([tabindex="-1"])';
    const focusables = root.querySelectorAll<HTMLElement>(selector);
    const first = focusables[0];
    if (first) first.focus();

    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setEditingIdx(null);
        return;
      }
      if (e.key === 'Tab') {
        const list = root.querySelectorAll<HTMLElement>(selector);
        if (list.length === 0) return;
        const firstEl = list[0];
        const lastEl = list[list.length - 1];
        const active = document.activeElement as HTMLElement | null;
        if (e.shiftKey) {
          if (active === firstEl || !root.contains(active)) {
            e.preventDefault();
            lastEl.focus();
          }
        } else {
          if (active === lastEl) {
            e.preventDefault();
            firstEl.focus();
          }
        }
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [editingIdx]);

  const editingItem =
    editingIdx !== null ? compiled[editingIdx] ?? null : null;

  // ============================================================
  // 渲染
  // ============================================================
  return (
    <div className="mx-auto flex h-dvh w-full max-w-2xl flex-col gap-4 overflow-y-auto px-4 py-6">
      {/* 标题 + 撤销/重做 */}
      <header className="flex items-center justify-between gap-3">
        <h2 className="text-2xl font-semibold tracking-tight">编排预览</h2>
        <div className="flex items-center gap-2">
          <Button
            type="button"
            size="icon"
            variant="outline"
            onClick={handleUndo}
            disabled={undoStack.length === 0}
            aria-label="撤销"
            title="撤销"
          >
            <Undo2 className="size-5" />
          </Button>
          <Button
            type="button"
            size="icon"
            variant="outline"
            onClick={handleRedo}
            disabled={redoStack.length === 0}
            aria-label="重做"
            title="重做"
          >
            <Redo2 className="size-5" />
          </Button>
        </div>
      </header>

      {/* 统计概览（可折叠） */}
      <Card>
        <button
          type="button"
          onClick={() => setShowStats((v) => !v)}
          className="flex w-full items-center justify-between gap-2 p-4 text-left"
          aria-expanded={showStats}
          aria-controls="stats-detail"
        >
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
            <span className="font-medium">⏱️ {formatMs(stats.totalDuration)}</span>
            <span className="text-text-muted">
              动作 {formatMs(stats.totalActionDuration)}
            </span>
            <span className="text-text-muted">
              休息 {formatMs(stats.totalRestDuration)}
            </span>
            <span className="text-text-muted">{stats.rounds} 轮</span>
          </div>
          {showStats ? (
            <ChevronUp className="size-5 shrink-0 text-text-muted" />
          ) : (
            <ChevronDown className="size-5 shrink-0 text-text-muted" />
          )}
        </button>
        {showStats && (
          <CardContent id="stats-detail" className="pt-0">
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              <StatCell label="总时长" value={formatMs(stats.totalDuration)} />
              <StatCell
                label="动作时长"
                value={formatMs(stats.totalActionDuration)}
              />
              <StatCell
                label="休息时长"
                value={formatMs(stats.totalRestDuration)}
              />
              <StatCell label="总轮数" value={String(stats.rounds)} />
            </div>
          </CardContent>
        )}
      </Card>

      {/* 阶段汇总 */}
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <Badge variant="secondary">热身 {stats.warmupRounds} 轮</Badge>
        <span className="text-text-muted">→</span>
        <Badge variant="secondary">核心 {stats.coreRounds} 轮</Badge>
        {stats.sprintRounds > 0 && (
          <>
            <span className="text-text-muted">→</span>
            <Badge variant="default">冲刺 {stats.sprintRounds} 轮</Badge>
          </>
        )}
      </div>

      {/* 可编辑序列列表 */}
      <div className="flex flex-col gap-2">
        {compiled.map((item, index) => {
          if (item.type === 'end') return null;
          return (
            <SequenceRow
              key={index}
              item={item}
              locked={
                item.type === 'action'
                  ? lockedKeys.has(`${item.name}::${item.phase}`)
                  : false
              }
              onToggleLock={
                item.type === 'action'
                  ? () => toggleLock(item.name, item.phase)
                  : undefined
              }
              onEdit={() => setEditingIdx(index)}
            />
          );
        })}
      </div>

      {/* 添加动作/休息/过渡工具栏 */}
      <div className="grid grid-cols-3 gap-2">
        <Button
          type="button"
          variant="outline"
          onClick={() => addItem('action')}
        >
          <Plus className="size-4" /> 动作
        </Button>
        <Button
          type="button"
          variant="outline"
          onClick={() => addItem('rest')}
        >
          <Plus className="size-4" /> 休息
        </Button>
        <Button
          type="button"
          variant="outline"
          onClick={() => addItem('transition')}
        >
          <Plus className="size-4" /> 信号
        </Button>
      </div>

      {/* 底部操作 */}
      <footer className="mt-2 flex flex-col gap-2">
        <Button type="button" onClick={handleStart} className="w-full">
          <Play className="size-5" /> 开始播放
        </Button>
        <div className="grid grid-cols-2 gap-2">
          <Button
            type="button"
            variant="secondary"
            onClick={handleRecompile}
          >
            <RefreshCw className="size-4" /> 重新随机编排
          </Button>
          <Button type="button" variant="ghost" onClick={handleReset}>
            <X className="size-4" /> 放弃
          </Button>
        </div>
      </footer>

      {/* 模态编辑器（focus trap） */}
      {editingItem && editingIdx !== null && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 backdrop-blur-sm sm:items-center"
          onClick={() => setEditingIdx(null)}
        >
          <div
            ref={modalRef}
            role="dialog"
            aria-modal="true"
            aria-label="编辑序列项"
            className="w-full max-w-md"
            onClick={(e) => e.stopPropagation()}
          >
            <Card className="max-h-[85dvh] overflow-y-auto">
              <CardContent className="flex flex-col gap-4 p-5">
                {/* 头部 */}
                <div className="flex items-center justify-between border-b border-border pb-3">
                  <h3 className="text-base font-semibold">
                    编辑第 {editingIdx + 1} 步
                  </h3>
                  <Badge
                    variant={
                      editingItem.type === 'action' ? 'default' : 'secondary'
                    }
                  >
                    {editingItem.type === 'action'
                      ? '动作'
                      : editingItem.type === 'rest'
                        ? '休息'
                        : '过渡'}
                  </Badge>
                </div>

                {/* 字段区 */}
                {editingItem.type === 'action' && (
                  <>
                    {/* 动作名：下拉 + 自定义 */}
                    <Field label="动作名称">
                      <select
                        className="h-11 w-full rounded-sm border border-border bg-card px-3 text-sm focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent/30"
                        value={
                          ALL_ACTION_NAMES.includes(editingItem.name)
                            ? editingItem.name
                            : '__custom__'
                        }
                        onChange={(e) => {
                          if (e.target.value === '__custom__') {
                            handleFieldChange(editingIdx, {
                              name: '自定义动作',
                            });
                          } else {
                            handleFieldChange(editingIdx, {
                              name: e.target.value,
                            });
                          }
                        }}
                      >
                        {ALL_ACTION_NAMES.map((n) => (
                          <option key={n} value={n}>
                            {n}
                          </option>
                        ))}
                        <option value="__custom__">✍️ 自定义名称…</option>
                      </select>
                      {!ALL_ACTION_NAMES.includes(editingItem.name) && (
                        <Input
                          type="text"
                          value={editingItem.name}
                          placeholder="自定义动作名称"
                          onChange={(e) =>
                            handleFieldChange(editingIdx, { name: e.target.value })
                          }
                        />
                      )}
                    </Field>

                    {/* BPM & 音色 */}
                    <div className="grid grid-cols-2 gap-2">
                      <Field label="速度 (BPM)">
                        <Input
                          type="number"
                          min={20}
                          max={240}
                          value={editingItem.bpm}
                          onChange={(e) =>
                            handleFieldChange(editingIdx, {
                              bpm: parseInt(e.target.value, 10) || 60,
                            })
                          }
                        />
                      </Field>
                      <Field label="合成音色">
                        <select
                          className="h-11 w-full rounded-sm border border-border bg-card px-3 text-sm focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent/30"
                          value={editingItem.sound}
                          onChange={(e) =>
                            handleFieldChange(editingIdx, {
                              sound: e.target.value as SoundType,
                            })
                          }
                        >
                          {(Object.entries(SOUND_LABELS) as [SoundType, string][]).map(
                            ([k, v]) => (
                              <option key={k} value={k}>
                                {v}
                              </option>
                            ),
                          )}
                        </select>
                      </Field>
                    </div>

                    {/* 声道 */}
                    <Field label="声道定位">
                      <div className="flex flex-wrap gap-2">
                        {Object.entries(PAN_LABELS).map(([val, label]) => {
                          const selected = String(editingItem.pan) === val;
                          return (
                            <Button
                              key={val}
                              type="button"
                              size="sm"
                              variant={selected ? 'default' : 'outline'}
                              className="min-h-[44px]"
                              onClick={() =>
                                handleFieldChange(editingIdx, {
                                  pan:
                                    val === 'alternating'
                                      ? 'alternating'
                                      : Number(val),
                                })
                              }
                            >
                              {label}
                            </Button>
                          );
                        })}
                      </div>
                    </Field>

                    {/* 时长 */}
                    <Field label="持续时长（秒）">
                      <Input
                        type="number"
                        min={5}
                        max={600}
                        value={Math.round(editingItem.duration / 1000)}
                        onChange={(e) =>
                          handleFieldChange(editingIdx, {
                            duration: (parseInt(e.target.value, 10) || 1) * 1000,
                          })
                        }
                      />
                    </Field>
                  </>
                )}

                {editingItem.type === 'rest' && (
                  <>
                    <div className="text-sm text-text-muted">
                      阶段：{PHASE_LABELS[editingItem.phase]}
                    </div>
                    <Field label="持续时长（秒）">
                      <Input
                        type="number"
                        min={1}
                        max={600}
                        value={Math.round(editingItem.duration / 1000)}
                        onChange={(e) =>
                          handleFieldChange(editingIdx, {
                            duration: (parseInt(e.target.value, 10) || 1) * 1000,
                          })
                        }
                      />
                    </Field>
                  </>
                )}

                {editingItem.type === 'transition' && (
                  <Field label="过渡信号音">
                    <select
                      className="h-11 w-full rounded-sm border border-border bg-card px-3 text-sm focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent/30"
                      value={editingItem.signal}
                      onChange={(e) =>
                        handleFieldChange(editingIdx, {
                          signal: e.target.value as
                            | 'single_ding'
                            | 'double_ding'
                            | 'heavy_beats',
                        })
                      }
                    >
                      <option value="single_ding">
                        {SIGNAL_LABELS.single_ding}
                      </option>
                      <option value="double_ding">
                        {SIGNAL_LABELS.double_ding}
                      </option>
                      <option value="heavy_beats">
                        {SIGNAL_LABELS.heavy_beats}
                      </option>
                    </select>
                  </Field>
                )}

                {/* 排序与删除 */}
                <div className="grid grid-cols-3 gap-2 border-t border-border pt-3">
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => moveItem(editingIdx, 'up')}
                    disabled={editingIdx === 0}
                  >
                    <ChevronUp className="size-4" /> 上移
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => moveItem(editingIdx, 'down')}
                    disabled={
                      editingIdx >= compiled.length - 2 ||
                      compiled[editingIdx + 1]?.type === 'end'
                    }
                  >
                    <ChevronDown className="size-4" /> 下移
                  </Button>
                  <Button
                    type="button"
                    variant="destructive"
                    onClick={() => deleteItem(editingIdx)}
                  >
                    <Trash2 className="size-4" /> 删除
                  </Button>
                </div>

                {/* 关闭 */}
                <Button
                  type="button"
                  onClick={() => setEditingIdx(null)}
                  className="w-full"
                >
                  保存并关闭
                </Button>
              </CardContent>
            </Card>
          </div>
        </div>
      )}
    </div>
  );
}

// ============================================================
// StatCell：统计单元格
// ============================================================
function StatCell({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex flex-col items-center gap-0.5 rounded-md bg-hover/60 p-3 text-center">
      <span className="text-base font-semibold tabular-nums">{value}</span>
      <span className="text-xs text-text-muted">{label}</span>
    </div>
  );
}

// ============================================================
// Field：表单字段包装
// ============================================================
function Field({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <label className="flex flex-col gap-1.5">
      <span className="text-sm text-text-muted">{label}</span>
      {children}
    </label>
  );
}

// ============================================================
// SequenceRow：序列项行（锁/名称/标签/编辑按钮，全部 ≥44px）
// ============================================================
function SequenceRow({
  item,
  locked,
  onToggleLock,
  onEdit,
}: {
  item: Exclude<TimelineItem, { type: 'end' }>;
  locked: boolean;
  onToggleLock: (() => void) | undefined;
  onEdit: () => void;
}) {
  if (item.type === 'rest') {
    return (
      <Card className="p-3">
        <div className="flex items-center gap-2">
          <span className="grid size-11 shrink-0 place-items-center text-text-muted">
            ⏳
          </span>
          <div className="flex min-w-0 flex-1 flex-col">
            <span className="truncate text-sm font-medium">休息阶段</span>
            <span className="text-xs text-text-muted">
              {PHASE_LABELS[item.phase]} ·{' '}
              {Math.round(item.duration / 1000)}s
            </span>
          </div>
          <Button
            type="button"
            size="icon"
            variant="ghost"
            onClick={onEdit}
            aria-label="编辑"
          >
            <Pencil className="size-5" />
          </Button>
        </div>
      </Card>
    );
  }

  if (item.type === 'transition') {
    return (
      <Card className="border-l-4 border-l-accent p-3">
        <div className="flex items-center gap-2">
          <span className="grid size-11 shrink-0 place-items-center">🔔</span>
          <div className="flex min-w-0 flex-1 flex-col">
            <span className="truncate text-sm font-medium">
              过渡 · {SIGNAL_LABELS[item.signal] ?? item.signal}
            </span>
            <span className="text-xs text-text-muted">
              {PHASE_LABELS[item.phase]}
            </span>
          </div>
          <Button
            type="button"
            size="icon"
            variant="ghost"
            onClick={onEdit}
            aria-label="编辑"
          >
            <Pencil className="size-5" />
          </Button>
        </div>
      </Card>
    );
  }

  // action
  const panLabel = PAN_LABELS[String(item.pan)] ?? '🎧';
  return (
    <Card className="p-3">
      <div className="flex items-center gap-2">
        {/* 锁按钮：44×44px，仅 action 可锁 */}
        <Button
          type="button"
          size="icon"
          variant={locked ? 'default' : 'ghost'}
          onClick={onToggleLock}
          aria-label={locked ? '取消锁定' : '锁定此动作'}
          aria-pressed={locked}
          title={locked ? '已锁定（重新编排不变）' : '点击锁定此动作'}
        >
          {locked ? (
            <Lock className="size-5" />
          ) : (
            <LockOpen className="size-5" />
          )}
        </Button>
        <div className="flex min-w-0 flex-1 flex-col">
          <span className="truncate text-sm font-semibold">{item.name}</span>
          <div className="flex flex-wrap items-center gap-1.5 text-xs text-text-muted">
            <span>{PHASE_LABELS[item.phase]}</span>
            <span>·</span>
            <span>{panLabel}</span>
            <span>·</span>
            <span>{item.bpm} BPM</span>
            <span>·</span>
            <span>{Math.round(item.duration / 1000)}s</span>
          </div>
        </div>
        <Button
          type="button"
          size="icon"
          variant="ghost"
          onClick={onEdit}
          aria-label="编辑"
        >
          <Pencil className="size-5" />
        </Button>
      </div>
    </Card>
  );
}
