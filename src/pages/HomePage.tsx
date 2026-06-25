// ============================================================
// HomePage — 首页（配置页）：总时长设定 + 三子标签页配置 + 生成编排
// 梦幻粉浅色主题 · 全部可点目标 ≥44×44px（修复 v1 触控过小问题）
// ============================================================
import { useCallback, useState } from 'react';
import { Minus, Plus, Sparkles } from 'lucide-react';
import { Button } from '@/ui/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/ui/card';
import { Input } from '@/ui/input';
import { Slider } from '@/ui/slider';
import { Badge } from '@/ui/badge';
import { Separator } from '@/ui/separator';
import { useAppStore } from '@/state/store';
import { compileSequence } from '@/core/compiler/compiler';
import { loadPreferences, savePreferences } from '@/storage/preferences';
import { audioEngine } from '@/core/audio/engine';
import { ALL_ACTION_NAMES } from '@/lib/constants';
import type { Phase, PhaseOption, UserPreferences } from '@/core/types';

// --- 休息范围类型（秒，允许空串便于输入） ---
type RestRanges = Record<string, { min: number | ''; max: number | '' }>;

// --- 核心段插入前戏动作配置类型 ---
type InsertWarmup = NonNullable<UserPreferences['coreInsertWarmup']>;
type InsertField = keyof InsertWarmup;

// --- 休息阶段常量 ---
const REST_PHASES = ['warmup', 'core', 'sprint'] as const;

// --- 阶段开关选项（中文标签） ---
const PHASE_OPTIONS: ReadonlyArray<readonly [PhaseOption, string]> = [
  ['warmup', '热身阶段'],
  ['core', '核心循环'],
  ['sprint', '加速冲刺'],
  ['climax', '高潮期'],
  ['afterglow', '余韵期'],
  ['cooldown', '收尾结束'],
];

// --- 响指次数配比阶段（中文标签） ---
const SNAP_ROWS: ReadonlyArray<readonly [Phase, string]> = [
  ['core', '核心主要段'],
  ['sprint_start', '冲刺起冲段'],
  ['sprint_accel', '冲刺加速段'],
  ['sprint_peak', '冲刺顶峰段'],
  ['climax', '高潮爆发段'],
  ['afterglow', '余韵环绕段'],
];

// --- 休息阶段中文标签 ---
const REST_LABELS: Record<(typeof REST_PHASES)[number], string> = {
  warmup: '热身阶段',
  core: '核心阶段',
  sprint: '冲刺阶段',
};

// --- 时长预设（分钟） ---
const DURATION_PRESETS = [10, 15, 20, 25, 30, 40, 50, 60];

// ============================================================
// Stepper 步进组件：± 按钮使用 icon 尺寸（44×44px），满足触控规范
// ============================================================
function Stepper({
  value,
  min,
  max,
  unit = '',
  onChange,
}: {
  value: number;
  min: number;
  max: number;
  unit?: string;
  onChange: (v: number) => void;
}) {
  return (
    <div className="inline-flex items-center gap-1.5">
      <Button
        type="button"
        size="icon"
        variant="secondary"
        onClick={() => onChange(Math.max(min, value - 1))}
        disabled={value <= min}
        aria-label="减少"
      >
        <Minus className="size-5" />
      </Button>
      <span className="min-w-[3rem] text-center text-sm font-semibold tabular-nums">
        {value}
        {unit}
      </span>
      <Button
        type="button"
        size="icon"
        variant="secondary"
        onClick={() => onChange(Math.min(max, value + 1))}
        disabled={value >= max}
        aria-label="增加"
      >
        <Plus className="size-5" />
      </Button>
    </div>
  );
}

// ============================================================
// HomePage 主组件
// ============================================================
export function HomePage() {
  // --- store：响指配置（读/写）与编译完成回调 ---
  const snapConfig = useAppStore((s) => s.snapConfig);
  const setSnapConfig = useAppStore((s) => s.setSnapConfig);
  const compilationDone = useAppStore((s) => s.compilationDone);
  const snapCounts = snapConfig.counts;

  // --- 偏好（localStorage 持久化） ---
  const [prefs, setPrefs] = useState<UserPreferences>(() => loadPreferences());

  // --- 阶段开关（本地状态，编译时传入） ---
  const [enabledPhases, setEnabledPhases] = useState<Set<PhaseOption>>(
    () =>
      new Set<PhaseOption>([
        'warmup',
        'core',
        'sprint',
        'climax',
        'afterglow',
        'cooldown',
      ]),
  );

  // --- 动作备选池（本地状态，从常量派生，默认全选） ---
  const [enabledActions, setEnabledActions] = useState<Set<string>>(
    () => new Set<string>(ALL_ACTION_NAMES),
  );

  // --- 高潮冲刺 / 余韵时长（分钟，本地状态） ---
  const [climaxMin, setClimaxMin] = useState(3);
  const [afterglowMin, setAfterglowMin] = useState(1);

  // --- 间歇休息范围（秒，本地状态） ---
  const [restRanges, setRestRanges] = useState<RestRanges>(() => ({
    warmup: { min: 15, max: 25 },
    core: { min: 10, max: 20 },
    sprint: { min: 10, max: 20 },
  }));

  // --- 子标签页 ---
  const [configTab, setConfigTab] = useState<'basic' | 'rules' | 'actions'>(
    'basic',
  );

  const minutes = Math.floor(prefs.defaultDuration / 60);
  const insertWarmup = prefs.coreInsertWarmup;

  // --- 切换阶段开关 ---
  const togglePhase = useCallback((p: PhaseOption) => {
    setEnabledPhases((prev) => {
      const next = new Set(prev);
      if (next.has(p)) next.delete(p);
      else next.add(p);
      return next;
    });
  }, []);

  // --- 切换动作开关（至少保留一个） ---
  const toggleAction = useCallback((name: string) => {
    setEnabledActions((prev) => {
      if (prev.has(name) && prev.size <= 1) {
        alert('必须保留至少一种可选动作才能生成合理的编排哦');
        return prev;
      }
      const next = new Set(prev);
      if (next.has(name)) next.delete(name);
      else next.add(name);
      return next;
    });
  }, []);

  // --- 更新响指次数（写入 store，自动持久化） ---
  const updateSnapCounts = useCallback(
    (key: Phase, val: number) => {
      setSnapConfig({
        ...snapConfig,
        counts: { ...snapConfig.counts, [key]: val },
      });
    },
    [snapConfig, setSnapConfig],
  );

  // --- 更新休息范围（输入中允许空串） ---
  const updateRestRange = useCallback(
    (
      phase: (typeof REST_PHASES)[number],
      field: 'min' | 'max',
      valStr: string,
    ) => {
      if (valStr === '') {
        setRestRanges((prev) => ({
          ...prev,
          [phase]: { ...prev[phase], [field]: '' },
        }));
        return;
      }
      const val = parseInt(valStr, 10);
      if (Number.isNaN(val)) return;
      setRestRanges((prev) => ({
        ...prev,
        [phase]: { ...prev[phase], [field]: val },
      }));
    },
    [],
  );

  // --- 休息范围失焦校验：空值回退默认并夹取到 3~300 ---
  const handleRestRangeBlur = useCallback(
    (phase: (typeof REST_PHASES)[number], field: 'min' | 'max') => {
      setRestRanges((prev) => {
        const cur = prev[phase][field];
        const fallback = field === 'min' ? 10 : 20;
        const raw = cur === '' ? fallback : cur;
        const clamped = Math.max(3, Math.min(300, raw));
        return {
          ...prev,
          [phase]: { ...prev[phase], [field]: clamped },
        };
      });
    },
    [],
  );

  // --- 更新核心段插入前戏动作偏好（同步写回 localStorage） ---
  const updateInsertWarmupPref = useCallback(
    (field: InsertField, val: boolean | number | '') => {
      setPrefs((prev) => {
        const current: InsertWarmup = prev.coreInsertWarmup ?? {
          enabled: false,
          probability: 30,
          minDur: 10,
          maxDur: 20,
        };
        const nextCiw = { ...current, [field]: val } as InsertWarmup;
        const nextPrefs: UserPreferences = {
          ...prev,
          coreInsertWarmup: nextCiw,
        };
        savePreferences(nextPrefs);
        return nextPrefs;
      });
    },
    [],
  );

  // --- 时长变更（同步写回 localStorage） ---
  const handleDurationChange = useCallback((valSec: number) => {
    setPrefs((prev) => {
      const next = { ...prev, defaultDuration: valSec };
      savePreferences(next);
      return next;
    });
  }, []);

  // --- 生成编排：初始化音频 → 编译序列 → 写入 store ---
  const handleCompile = useCallback(async () => {
    await audioEngine.init();
    try {
      const totalMs = prefs.defaultDuration * 1000;
      // 清洗休息范围：空值回退、夹取 3~300、保证 min<=max
      const cleanedRest: Record<string, { min: number; max: number }> = {};
      for (const phase of REST_PHASES) {
        const r = restRanges[phase];
        const minVal = Math.max(
          3,
          Math.min(300, typeof r.min === 'number' ? r.min : 10),
        );
        const maxVal = Math.max(
          3,
          Math.min(300, typeof r.max === 'number' ? r.max : 20),
        );
        cleanedRest[phase] = {
          min: Math.min(minVal, maxVal),
          max: Math.max(minVal, maxVal),
        };
      }
      const seq = compileSequence(
        totalMs,
        prefs,
        undefined,
        { enabled: enabledPhases },
        enabledActions,
        climaxMin,
        afterglowMin,
        cleanedRest,
      );
      compilationDone(seq.timeline);
    } catch (err) {
      alert(err instanceof Error ? err.message : '生成编排失败');
    }
  }, [
    prefs,
    restRanges,
    enabledPhases,
    enabledActions,
    climaxMin,
    afterglowMin,
    compilationDone,
  ]);

  const totalSnaps = SNAP_ROWS.reduce((acc, [k]) => acc + snapCounts[k], 0);

  return (
    <div className="h-full w-full overflow-y-auto bg-bg">
      <div className="mx-auto w-full max-w-2xl px-4 pb-28 pt-6">
        {/* Hero 标题区 */}
        <header className="mb-6 text-center">
          <h1 className="text-3xl font-bold tracking-tight">
            节奏按摩
            <Badge variant="secondary" className="ml-2 align-middle text-xs">
              v2
            </Badge>
          </h1>
          <p className="mt-1 text-sm tracking-[0.25em] text-text-muted">
            引导器
          </p>
        </header>

        {/* 子标签页切换 */}
        <div className="mb-4 flex gap-2 rounded-full bg-hover p-1.5">
          {(['basic', 'rules', 'actions'] as const).map((tab) => {
            const labels = {
              basic: '基本设定',
              rules: '细节规则',
              actions: '动作响指',
            };
            const active = configTab === tab;
            return (
              <Button
                key={tab}
                variant={active ? 'default' : 'ghost'}
                className="flex-1"
                onClick={() => setConfigTab(tab)}
              >
                {labels[tab]}
              </Button>
            );
          })}
        </div>

        {/* ============ 基本设定 ============ */}
        {configTab === 'basic' && (
          <>
            {/* 总时长 */}
            <Card className="mb-4">
              <CardContent className="p-6">
                <div className="mb-3 flex items-baseline gap-2">
                  <span className="bg-linear-to-r from-accent to-accent-2 bg-clip-text text-6xl font-bold tabular-nums text-transparent">
                    {minutes}
                  </span>
                  <span className="text-lg text-text-muted">分钟</span>
                </div>
                <Slider
                  min={1}
                  max={60}
                  value={minutes}
                  onChange={(e) =>
                    handleDurationChange(parseInt(e.target.value, 10) * 60)
                  }
                  className="mb-4"
                />
                <div className="flex flex-wrap gap-2">
                  {DURATION_PRESETS.map((p) => (
                    <Button
                      key={p}
                      size="sm"
                      variant={minutes === p ? 'default' : 'outline'}
                      className="min-w-[44px]"
                      onClick={() => handleDurationChange(p * 60)}
                    >
                      {p}′
                    </Button>
                  ))}
                </div>
              </CardContent>
            </Card>

            {/* 阶段开关与时长 */}
            <Card className="mb-4">
              <CardHeader>
                <CardTitle className="text-base">体验阶段开关与时长</CardTitle>
              </CardHeader>
              <CardContent className="flex flex-col gap-4">
                <div className="grid grid-cols-3 gap-2">
                  {PHASE_OPTIONS.map(([key, label]) => {
                    const active = enabledPhases.has(key);
                    return (
                      <Button
                        key={key}
                        variant={active ? 'default' : 'outline'}
                        className="w-full"
                        onClick={() => togglePhase(key)}
                      >
                        {label}
                      </Button>
                    );
                  })}
                </div>

                <div className="flex flex-col gap-3 rounded-sm bg-hover p-4">
                  <div className="flex items-center justify-between gap-3">
                    <div className="flex flex-col">
                      <span className="text-sm font-medium">
                        🔥 高潮冲刺持续时间
                      </span>
                      <span className="text-xs text-text-muted">
                        触发高潮到冲刺停止之时间
                      </span>
                    </div>
                    <Stepper
                      value={climaxMin}
                      min={1}
                      max={10}
                      unit=" 分"
                      onChange={setClimaxMin}
                    />
                  </div>
                  <Separator />
                  <div className="flex items-center justify-between gap-3">
                    <div className="flex flex-col">
                      <span className="text-sm font-medium">
                        🍂 余韵阶段持续时间
                      </span>
                      <span className="text-xs text-text-muted">
                        高潮之后的缓慢舒缓与过渡
                      </span>
                    </div>
                    <Stepper
                      value={afterglowMin}
                      min={1}
                      max={5}
                      unit=" 分"
                      onChange={setAfterglowMin}
                    />
                  </div>
                </div>
              </CardContent>
            </Card>
          </>
        )}

        {/* ============ 细节规则 ============ */}
        {configTab === 'rules' && (
          <>
            {/* 间歇休息设定 */}
            <Card className="mb-4">
              <CardHeader>
                <div className="flex items-center justify-between">
                  <CardTitle className="text-base">间歇休息设定</CardTitle>
                  <Badge variant="secondary">秒</Badge>
                </div>
                <CardDescription>
                  自由定制各阶段刺激结束后获得的短暂放松时间上限与下限
                </CardDescription>
              </CardHeader>
              <CardContent className="flex flex-col gap-3">
                {REST_PHASES.map((phase) => {
                  const r = restRanges[phase];
                  return (
                    <div
                      key={phase}
                      className="flex items-center justify-between gap-3 rounded-sm bg-hover px-3 py-2"
                    >
                      <span className="text-sm font-medium">
                        {REST_LABELS[phase]}
                      </span>
                      <div className="flex items-center gap-2">
                        <Input
                          type="number"
                          min={3}
                          max={300}
                          value={r.min}
                          onChange={(e) =>
                            updateRestRange(phase, 'min', e.target.value)
                          }
                          onBlur={() => handleRestRangeBlur(phase, 'min')}
                          className="w-20 text-center"
                        />
                        <span className="text-text-muted">~</span>
                        <Input
                          type="number"
                          min={3}
                          max={300}
                          value={r.max}
                          onChange={(e) =>
                            updateRestRange(phase, 'max', e.target.value)
                          }
                          onBlur={() => handleRestRangeBlur(phase, 'max')}
                          className="w-20 text-center"
                        />
                        <span className="text-xs text-text-muted">秒</span>
                      </div>
                    </div>
                  );
                })}
              </CardContent>
            </Card>

            {/* 核心段插入前戏动作 */}
            <Card className="mb-4">
              <CardHeader>
                <CardTitle className="text-base">
                  核心段插入前戏动作
                </CardTitle>
                <CardDescription>
                  开启后，会在核心循环每次间歇休息结束时，有概率插入热身放松动作
                </CardDescription>
              </CardHeader>
              <CardContent className="flex flex-col gap-3">
                <Button
                  variant={insertWarmup?.enabled ? 'default' : 'outline'}
                  className="w-full"
                  onClick={() =>
                    updateInsertWarmupPref(
                      'enabled',
                      !(insertWarmup?.enabled ?? false),
                    )
                  }
                >
                  {insertWarmup?.enabled ? '已开启 · 随机插入' : '允许随机插入'}
                </Button>

                {insertWarmup?.enabled && (
                  <div className="flex flex-col gap-4 rounded-sm bg-hover p-4">
                    {/* 触发概率 */}
                    <div className="flex flex-col gap-2">
                      <div className="flex items-center justify-between">
                        <span className="text-sm">触发概率</span>
                        <span className="text-sm font-semibold text-accent">
                          {insertWarmup.probability}%
                        </span>
                      </div>
                      <Slider
                        min={0}
                        max={100}
                        step={5}
                        value={insertWarmup.probability}
                        onChange={(e) =>
                          updateInsertWarmupPref(
                            'probability',
                            parseInt(e.target.value, 10),
                          )
                        }
                      />
                    </div>

                    <Separator />

                    {/* 插入动作时长范围 */}
                    <div className="flex items-center justify-between gap-3">
                      <span className="text-sm">插入动作持续时间</span>
                      <div className="flex items-center gap-2">
                        <Input
                          type="number"
                          min={3}
                          max={120}
                          value={insertWarmup.minDur}
                          onChange={(e) => {
                            const v = parseInt(e.target.value, 10);
                            updateInsertWarmupPref(
                              'minDur',
                              Number.isNaN(v) ? '' : v,
                            );
                          }}
                          onBlur={() => {
                            const cur = insertWarmup.minDur;
                            const v = typeof cur === 'number' ? cur : 10;
                            updateInsertWarmupPref(
                              'minDur',
                              Math.max(3, Math.min(120, v)),
                            );
                          }}
                          className="w-20 text-center"
                        />
                        <span className="text-text-muted">~</span>
                        <Input
                          type="number"
                          min={3}
                          max={120}
                          value={insertWarmup.maxDur}
                          onChange={(e) => {
                            const v = parseInt(e.target.value, 10);
                            updateInsertWarmupPref(
                              'maxDur',
                              Number.isNaN(v) ? '' : v,
                            );
                          }}
                          onBlur={() => {
                            const cur = insertWarmup.maxDur;
                            const v = typeof cur === 'number' ? cur : 20;
                            updateInsertWarmupPref(
                              'maxDur',
                              Math.max(3, Math.min(120, v)),
                            );
                          }}
                          className="w-20 text-center"
                        />
                        <span className="text-xs text-text-muted">秒</span>
                      </div>
                    </div>
                  </div>
                )}
              </CardContent>
            </Card>
          </>
        )}

        {/* ============ 动作响指 ============ */}
        {configTab === 'actions' && (
          <>
            {/* 响指次数配比 */}
            <Card className="mb-4">
              <CardHeader>
                <div className="flex items-center justify-between">
                  <CardTitle className="text-base">响指引导声配比</CardTitle>
                  <Badge variant="secondary">共 {totalSnaps} 次</Badge>
                </div>
                <CardDescription>
                  各个细分音乐阶段中插入响指（引导加力/提醒）的次数
                </CardDescription>
              </CardHeader>
              <CardContent className="flex flex-col gap-2">
                {SNAP_ROWS.map(([key, label]) => (
                  <div
                    key={key}
                    className="flex items-center justify-between gap-3 py-1"
                  >
                    <span className="text-sm font-medium">{label}</span>
                    <Stepper
                      value={snapCounts[key]}
                      min={0}
                      max={4}
                      unit=" 次"
                      onChange={(val) => updateSnapCounts(key, val)}
                    />
                  </div>
                ))}
              </CardContent>
            </Card>

            {/* 动作备选池 */}
            <Card className="mb-4">
              <CardHeader>
                <div className="flex items-center justify-between">
                  <CardTitle className="text-base">编排动作备选池</CardTitle>
                  <Badge variant="secondary">
                    已选 {enabledActions.size}/{ALL_ACTION_NAMES.length} 个
                  </Badge>
                </div>
                <CardDescription>
                  勾选参与本次随机轮流编排的动作类别（至少选择一个）
                </CardDescription>
              </CardHeader>
              <CardContent>
                <div className="grid grid-cols-2 gap-2">
                  {ALL_ACTION_NAMES.map((name) => {
                    const active = enabledActions.has(name);
                    return (
                      <Button
                        key={name}
                        variant={active ? 'default' : 'outline'}
                        className="w-full"
                        onClick={() => toggleAction(name)}
                      >
                        {active ? `✓ ${name}` : name}
                      </Button>
                    );
                  })}
                </div>
              </CardContent>
            </Card>
          </>
        )}

        {/* 生成编排主按钮 */}
        <Button size="lg" className="mt-2 w-full" onClick={handleCompile}>
          <Sparkles className="size-5" />
          生成编排
        </Button>
      </div>
    </div>
  );
}
