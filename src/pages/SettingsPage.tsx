// ============================================================
// SettingsPage — 设置页（梦幻粉浅色主题）
// 单一设置入口，不再与 Sidebar 重复。
//
// 保留 v1 Settings.tsx 全部功能，并修复已知 bug：
//   1) TIER_LABELS/SOUNDS 本地重复 → 从 @/lib/constants 引入（SPEED_PRESETS、SOUND_LABELS）
//   2) BPM range 硬编码 40-200 → 统一用 SPEED_PRESETS 里的 min/max
//   3) 设置变更每次 onChange 写 localStorage → 改为 debounce 300ms 后 savePreferences
//   4) 触控目标过小 → 全部可点目标 ≥ 44×44px
// 新增：全量导出数据、清空全部数据（v1 缺失）
// ============================================================
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
} from 'react';
import {
  Download,
  Music,
  Play,
  RotateCcw,
  Trash2,
  Upload,
  Volume2,
} from 'lucide-react';
import { Button } from '@/ui/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/ui/card';
import { Slider } from '@/ui/slider';
import { Badge } from '@/ui/badge';
import { Separator } from '@/ui/separator';
import { useAppStore } from '@/state/store';
import { SOUND_LABELS, SPEED_PRESETS } from '@/lib/constants';
import { audioEngine } from '@/core/audio/engine';
import { loadPreferences, savePreferences } from '@/storage/preferences';
import { buildExportData, downloadExport } from '@/storage/export';
import { dbClear } from '@/storage/db';
import {
  DEFAULT_PREFERENCES,
  type SoundType,
  type SpeedTier,
  type UserPreferences,
} from '@/core/types';

// --- 速度档位顺序 ---
const SPEED_TIERS: SpeedTier[] = ['slow', 'medium', 'fast', 'extreme'];

// --- 全部音色（用于 chip 渲染） ---
const SOUND_TYPES: SoundType[] = [
  'tick',
  'woodblock',
  'heartbeat',
  'waterdrop',
  'fingertap',
  'bassdrum',
];

// --- 收尾音色 key（customSounds 中的 cooldown 字段） ---
type SoundKey = SpeedTier | 'cooldown';

// ============================================================
// SettingsPage 主组件
// ============================================================
export function SettingsPage() {
  // ---- store：响指音量 / 配置 / 自定义上传 ----
  const snapVolume = useAppStore((s) => s.snapVolume);
  const setSnapVolume = useAppStore((s) => s.setSnapVolume);
  const snapConfig = useAppStore((s) => s.snapConfig);
  const snapCustomUploaded = useAppStore((s) => s.snapCustomUploaded);
  const uploadSnapFileToStorage = useAppStore((s) => s.uploadSnapFileToStorage);
  const resetSnapToDefault = useAppStore((s) => s.resetSnapToDefault);

  // ---- 偏好（BPM / 音色）：本地 state，debounce 落盘 ----
  const [prefs, setPrefs] = useState<UserPreferences>(() => loadPreferences());

  // ---- debounce 300ms 后 savePreferences（修复 v1 每次 onChange 都写 localStorage） ----
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mountedRef = useRef(false);
  useEffect(() => {
    // 跳过首次挂载，避免无谓覆盖
    if (!mountedRef.current) {
      mountedRef.current = true;
      return;
    }
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    saveTimerRef.current = setTimeout(() => {
      savePreferences(prefs);
    }, 300);
    return () => {
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    };
  }, [prefs]);

  // ---- 操作状态 ----
  const [uploading, setUploading] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  // ---- 隐藏的文件上传 input ----
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // ---- 消息自动消失 ----
  useEffect(() => {
    if (!message) return;
    const t = setTimeout(() => setMessage(null), 2500);
    return () => clearTimeout(t);
  }, [message]);

  // ---- 试听响指（按当前音量） ----
  const handlePreviewSnap = useCallback(async () => {
    await audioEngine.init();
    await audioEngine.previewSnap(snapVolume / 100);
  }, [snapVolume]);

  // ---- 触发文件选择 ----
  const handlePickFile = useCallback(() => {
    fileInputRef.current?.click();
  }, []);

  // ---- 上传自定义响指音源 ----
  const handleUploadSnap = useCallback(
    async (file: File) => {
      setUploading(true);
      try {
        await uploadSnapFileToStorage(file);
        setMessage('自定义音源已上传');
      } catch (e) {
        alert(e instanceof Error ? e.message : '上传失败');
      } finally {
        setUploading(false);
      }
    },
    [uploadSnapFileToStorage],
  );

  const handleFileChange = useCallback(
    (e: ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      if (file) handleUploadSnap(file);
      // 清空 value 以便重复选择同一文件
      e.target.value = '';
    },
    [handleUploadSnap],
  );

  // ---- 恢复默认响指音源 ----
  const handleResetSnap = useCallback(async () => {
    await resetSnapToDefault();
    setMessage('已恢复默认响指音源');
  }, [resetSnapToDefault]);

  // ---- 更新某档 BPM（仅更新 state，debounce 落盘） ----
  const updateBpm = useCallback((tier: SpeedTier, bpm: number) => {
    setPrefs((prev) => ({
      ...prev,
      customBpm: { ...prev.customBpm, [tier]: bpm },
    }));
  }, []);

  // ---- 更新某档音色（仅更新 state，debounce 落盘） ----
  const updateSound = useCallback((key: SoundKey, sound: SoundType) => {
    setPrefs((prev) => ({
      ...prev,
      customSounds: { ...prev.customSounds, [key]: sound },
    }));
  }, []);

  // ---- 试听某档 BPM（用该档 BPM 与音色播放 4 拍） ----
  const handlePreviewBpm = useCallback(
    async (tier: SpeedTier) => {
      await audioEngine.init();
      const bpm = prefs.customBpm[tier];
      const sound = prefs.customSounds[tier];
      await audioEngine.previewBpm(bpm, sound);
    },
    [prefs],
  );

  // ---- 试听单个音色 ----
  const handlePreviewSound = useCallback(async (sound: SoundType) => {
    await audioEngine.init();
    audioEngine.previewBeat(sound, 0.5);
  }, []);

  // ---- 恢复速度与音色默认预设（confirm） ----
  const handleResetSpeedSound = useCallback(() => {
    if (!window.confirm('确定恢复速度与音色为默认预设？')) return;
    setPrefs((prev) => ({
      ...prev,
      customBpm: { ...DEFAULT_PREFERENCES.customBpm },
      customSounds: { ...DEFAULT_PREFERENCES.customSounds },
    }));
    setMessage('已恢复速度与音色默认预设');
  }, []);

  // ---- 导出全部数据（buildExportData 无需占位参数，修复 v1 硬编码） ----
  const handleExportAll = useCallback(async () => {
    setExporting(true);
    try {
      const data = await buildExportData();
      downloadExport(data);
      setMessage('已导出全部数据');
    } catch (e) {
      alert(e instanceof Error ? e.message : '导出失败');
    } finally {
      setExporting(false);
    }
  }, []);

  // ---- 清空全部数据（confirm → 清历史 + 收藏 + 偏好） ----
  const handleClearAll = useCallback(async () => {
    if (
      !window.confirm(
        '确定清空全部数据？此操作不可恢复，将删除所有历史、收藏与偏好设置。',
      )
    ) {
      return;
    }
    setClearing(true);
    try {
      await dbClear('history');
      await dbClear('favorites');
      // 偏好重置为默认并立即落盘
      const reset = { ...DEFAULT_PREFERENCES };
      savePreferences(reset);
      setPrefs(reset);
      setMessage('已清空全部数据');
    } catch (e) {
      alert(e instanceof Error ? e.message : '清空失败');
    } finally {
      setClearing(false);
    }
  }, []);

  // ---- 渲染单个音色 chip（≥44×44） ----
  const renderSoundChip = useCallback(
    (key: SoundKey, sound: SoundType) => {
      const active = prefs.customSounds[key] === sound;
      return (
        <Button
          key={sound}
          size="sm"
          variant={active ? 'default' : 'outline'}
          className="min-w-[44px]"
          onClick={() => updateSound(key, sound)}
        >
          {active ? `✓ ${SOUND_LABELS[sound]}` : SOUND_LABELS[sound]}
        </Button>
      );
    },
    [prefs.customSounds, updateSound],
  );

  return (
    <div className="h-full w-full overflow-y-auto bg-bg">
      <div className="mx-auto w-full max-w-2xl px-4 pb-28 pt-6">
        {/* 标题 */}
        <header className="mb-6 text-center">
          <h1 className="text-3xl font-bold tracking-tight">设置</h1>
          <p className="mt-1 text-sm tracking-[0.25em] text-text-muted">
            响指 · 速度音色 · 数据
          </p>
        </header>

        {/* 顶部消息条 */}
        {message && (
          <div className="mb-4 rounded-sm bg-accent/10 px-4 py-2 text-center text-sm text-accent">
            {message}
          </div>
        )}

        {/* ============ 响指音频配置 ============ */}
        <Card className="mb-4">
          <CardHeader>
            <div className="flex items-center justify-between">
              <CardTitle className="text-base">响指音频配置</CardTitle>
              <Badge variant="secondary">
                {snapConfig.sourceMode === 'custom' ? '自定义' : '默认'}
              </Badge>
            </div>
            <CardDescription>
              调节响指引导音量，试听、上传自定义音源或恢复默认
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-4">
            {/* 音量滑块 */}
            <div className="flex flex-col gap-2">
              <div className="flex items-center justify-between">
                <span className="flex items-center gap-1.5 text-sm font-medium">
                  <Volume2 className="size-4 text-accent" /> 音量
                </span>
                <span className="text-sm font-semibold text-accent">
                  {snapVolume}
                </span>
              </div>
              <Slider
                min={0}
                max={100}
                value={snapVolume}
                onChange={(e) =>
                  setSnapVolume(parseInt(e.target.value, 10))
                }
              />
            </div>

            <Separator />

            {/* 试听 / 上传 / 恢复默认 */}
            <div className="flex flex-wrap gap-2">
              <Button
                variant="default"
                className="min-w-[100px] flex-1"
                onClick={handlePreviewSnap}
              >
                <Play className="size-4" /> 试听
              </Button>
              <Button
                variant="outline"
                className="min-w-[120px] flex-1"
                onClick={handlePickFile}
                disabled={uploading}
              >
                <Upload className="size-4" />
                {uploading ? '上传中…' : '上传自定义'}
              </Button>
              <Button
                variant="outline"
                className="min-w-[120px] flex-1"
                onClick={handleResetSnap}
                disabled={!snapCustomUploaded}
              >
                <RotateCcw className="size-4" /> 恢复默认
              </Button>
            </div>

            {/* 自定义音源文件名提示 */}
            {snapCustomUploaded && snapConfig.customFilename && (
              <p className="text-xs text-text-muted">
                当前音源：{snapConfig.customFilename}
              </p>
            )}

            {/* 隐藏文件 input */}
            <input
              ref={fileInputRef}
              type="file"
              accept="audio/*"
              className="hidden"
              onChange={handleFileChange}
            />
          </CardContent>
        </Card>

        {/* ============ 速度与音色配置 ============ */}
        <Card className="mb-4">
          <CardHeader>
            <div className="flex items-center justify-between">
              <CardTitle className="text-base">速度与音色配置</CardTitle>
              <Button
                size="sm"
                variant="ghost"
                className="min-w-[44px]"
                onClick={handleResetSpeedSound}
              >
                <RotateCcw className="size-4" /> 恢复默认
              </Button>
            </div>
            <CardDescription>
              自定义各速度档位 BPM 与对应音色，BPM 范围取自 SPEED_PRESETS
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-5">
            {SPEED_TIERS.map((tier) => {
              const preset = SPEED_PRESETS[tier];
              const bpm = prefs.customBpm[tier];
              return (
                <div
                  key={tier}
                  className="flex flex-col gap-3 rounded-sm bg-hover p-4"
                >
                  {/* 档位标题 + BPM 数值 + 试听 */}
                  <div className="flex items-center justify-between">
                    <div className="flex flex-col">
                      <span className="text-sm font-medium">
                        {preset.label}
                      </span>
                      <span className="text-xs text-text-muted">
                        范围 {preset.min}–{preset.max} BPM
                      </span>
                    </div>
                    <div className="flex items-center gap-3">
                      <span className="min-w-[3rem] text-center text-lg font-semibold tabular-nums text-accent">
                        {bpm}
                      </span>
                      <Button
                        size="icon"
                        variant="secondary"
                        onClick={() => handlePreviewBpm(tier)}
                        aria-label={`试听${preset.label}`}
                      >
                        <Play className="size-4" />
                      </Button>
                    </div>
                  </div>
                  {/* BPM 滑块（min/max 来自 SPEED_PRESETS，修复 v1 硬编码 40-200） */}
                  <Slider
                    min={preset.min}
                    max={preset.max}
                    value={bpm}
                    onChange={(e) =>
                      updateBpm(tier, parseInt(e.target.value, 10))
                    }
                  />
                  {/* 音色 chip 选择 */}
                  <div className="flex flex-wrap gap-2">
                    {SOUND_TYPES.map((sound) => renderSoundChip(tier, sound))}
                  </div>
                </div>
              );
            })}

            <Separator />

            {/* 收尾阶段音色 */}
            <div className="flex flex-col gap-3">
              <div className="flex items-center justify-between">
                <span className="flex items-center gap-1.5 text-sm font-medium">
                  <Music className="size-4 text-accent" /> 收尾阶段音色
                </span>
                <Button
                  size="icon"
                  variant="secondary"
                  onClick={() => handlePreviewSound(prefs.customSounds.cooldown)}
                  aria-label="试听收尾音色"
                >
                  <Play className="size-4" />
                </Button>
              </div>
              <div className="flex flex-wrap gap-2">
                {SOUND_TYPES.map((sound) => renderSoundChip('cooldown', sound))}
              </div>
            </div>
          </CardContent>
        </Card>

        {/* ============ 数据管理（v1 缺失，新增） ============ */}
        <Card className="mb-4">
          <CardHeader>
            <CardTitle className="text-base">数据管理</CardTitle>
            <CardDescription>
              导出全部数据（偏好 / 历史 / 收藏）或清空全部数据
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-3">
            <Button
              variant="default"
              className="w-full"
              onClick={handleExportAll}
              disabled={exporting}
            >
              <Download className="size-4" />
              {exporting ? '导出中…' : '导出全部数据'}
            </Button>
            <Button
              variant="destructive"
              className="w-full"
              onClick={handleClearAll}
              disabled={clearing}
            >
              <Trash2 className="size-4" />
              {clearing ? '清空中…' : '清空全部数据'}
            </Button>
            <p className="text-xs text-text-muted">
              清空将删除所有历史记录、收藏与偏好设置，操作不可恢复。
            </p>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
