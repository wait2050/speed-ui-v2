// ============================================================
// OfflineRenderer —— 直接 PCM 样本合成(不走 OfflineAudioContext 节点图)
//
// 旧方案用 OfflineAudioContext 调度数千个 BufferSource 节点,
// Chrome 处理海量短节点的图开销极大,20min 渲染 60s+ 未完成。
// 本方案直接把每个事件的样本累加到 Float32Array(左右声道),
// 纯循环加法,20min 秒级完成,且内存可控。
//
// 合成逻辑与 PlaybackEngine 保持一致:
// - 节拍:BPM boost 尾段提速 + alternating 左右交错(等功率 pan)
// - 语音:action 开始时播一次(跳过语音时段的节拍)
// - 响指:mulberry32 确定性随机 + 各阶段分桶
// - 信号音:transition 节点
// ============================================================
import type { TimelineItem, SoundType, Phase } from '@/core/types';
import {
  synthesizeTick, synthesizeWoodblock, synthesizeHeartbeat,
  synthesizeWaterdrop, synthesizeFingertap, synthesizeBassdrum,
} from '@/core/audio/sounds';
import { BPM_BOOST_DURATION, BPM_BOOST_AMOUNT } from '@/core/compiler/rules';
import { mulberry32 } from '@/core/engine/PlaybackEngine';

const BASE = import.meta.env.BASE_URL || '/';
const SAMPLE_RATE = 44100;

const VOICE_MAP: Record<string, string> = {
  '捏住并旋转': '捏住并旋转.wav',
  '提拉然后松手': '提拉然后松手.wav',
  '上下刮擦': '上下刮擦.wav',
  '左右捏住然后松开': '左右捏住然后松开.wav',
  '指腹摩擦': '指腹摩擦.wav',
  '周围区域摩擦': '周围区域摩擦.wav',
  '反复点按': '反复点按.wav',
};

export interface RenderOptions {
  timeline: TimelineItem[];
  snapCounts: Record<Phase, number>;
  snapVolume: number;
  customSnapArrayBuffer?: ArrayBuffer;
  snapSeed?: number;
}

/**
 * 直接 PCM 合成 timeline → AudioBuffer(立体声 44100Hz)。
 * 20min 编排秒级完成(纯样本加法,无节点图开销)。
 */
export async function renderTimelineToBuffer(opts: RenderOptions): Promise<AudioBuffer> {
  const { timeline, snapCounts, snapVolume, customSnapArrayBuffer, snapSeed } = opts;

  const totalMs = computeTotalMs(timeline);
  const totalSec = totalMs / 1000;
  if (totalSec <= 0) throw new Error('渲染失败:timeline 总时长为 0');

  const totalSamples = Math.ceil((totalSec + 0.5) * SAMPLE_RATE);
  const left = new Float32Array(totalSamples);
  const right = new Float32Array(totalSamples);

  console.log('[OfflineRenderer] 开始 PCM 合成', { totalSec: totalSec.toFixed(1), samples: totalSamples });

  // ---- 加载源样本(均为 44100Hz,取单声道数据) ----
  const beatSamples = loadBeatSamples();
  const signalSamples = makeSignals();
  const voiceSamples = await loadVoices();
  const snapSamples = await loadSnap(customSnapArrayBuffer);

  const t0 = performance.now();

  // ---- 响指:各阶段随机时刻混入 ----
  if (snapSamples) {
    const snapTimes = generateSnapTimes(timeline, snapCounts, snapSeed);
    for (const tMs of snapTimes) {
      const off = Math.floor(tMs / 1000 * SAMPLE_RATE);
      mixIn(left, right, snapSamples, off, snapVolume, 0); // 响指居中
    }
  }

  // ---- 遍历 timeline 混入节拍/语音/信号 ----
  let accMs = 0;
  const voiceSpans: Array<[number, number]> = []; // [startSample, endSample]

  for (const item of timeline) {
    if (item.type === 'end') break;

    if (item.type === 'transition') {
      const sig = signalSamples.get(item.signal);
      if (sig) {
        const off = Math.floor(accMs / 1000 * SAMPLE_RATE);
        mixIn(left, right, sig, off, 1, 0);
      }
    } else if (item.type === 'action') {
      // 语音(action 开始)
      const voice = voiceSamples.get(item.name);
      if (voice) {
        const startSample = Math.floor((accMs / 1000 + 0.01) * SAMPLE_RATE);
        mixIn(left, right, voice, startSample, 1, 0);
        voiceSpans.push([startSample, startSample + voice.length]);
      }
      // 节拍
      scheduleBeatsPcm(left, right, beatSamples, item, accMs, accMs + item.duration, voiceSpans);
    }
    if (item.type === 'action' || item.type === 'rest') accMs += item.duration;
  }

  console.log(`[OfflineRenderer] PCM 合成完成 ${(performance.now() - t0).toFixed(0)}ms`);

  // ---- 封装 AudioBuffer ----
  const ctx = new AudioContext({ sampleRate: SAMPLE_RATE });
  const buf = ctx.createBuffer(2, totalSamples, SAMPLE_RATE);
  buf.copyToChannel(left, 0);
  buf.copyToChannel(right, 1);
  // 合成完即关闭临时 ctx(decode 已在加载阶段完成,此处仅用于 createBuffer)
  ctx.close().catch(() => {});
  return buf;
}

// ============================================================
// 混音:把 src 样本按 pan(等功率)累加到 L/R
// ============================================================

/** pan: -1 全左, 0 中, 1 全右。等功率:gainL=cos, gainR=sin */
function mixIn(
  L: Float32Array, R: Float32Array,
  src: Float32Array, offset: number, volume: number, pan: number,
): void {
  const angle = ((pan + 1) / 2) * (Math.PI / 2);
  const gainL = Math.cos(angle) * volume;
  const gainR = Math.sin(angle) * volume;
  const end = Math.min(L.length, offset + src.length);
  for (let i = offset, j = 0; i < end; i++, j++) {
    const s = src[j];
    L[i] += s * gainL;
    R[i] += s * gainR;
  }
}

// ============================================================
// 节拍调度(PCM 版,与 PlaybackEngine.scheduleBeats 逻辑一致)
// ============================================================

function scheduleBeatsPcm(
  L: Float32Array, R: Float32Array,
  beatSamples: Map<SoundType, Float32Array>,
  item: Extract<TimelineItem, { type: 'action' }>,
  startMs: number, endMs: number,
  voiceSpans: Array<[number, number]>,
): void {
  const bpm = item.bpm;
  const intervalMs = 60000 / bpm;
  const boostStart = endMs - BPM_BOOST_DURATION;
  const isAlternating = item.pan === 'alternating';
  const basePan = isAlternating ? 0 : (item.pan as number);
  const buf = beatSamples.get(item.sound);
  if (!buf) return;

  let beatIndex = 0;
  for (let t = startMs; t < endMs; t += intervalMs) {
    let actualInterval = intervalMs;
    if (t >= boostStart) actualInterval = 60000 / (bpm + BPM_BOOST_AMOUNT);

    const offSample = Math.floor(t / 1000 * SAMPLE_RATE);
    // 跳过语音时段的节拍
    if (!voiceSpans.some(([s, e]) => offSample >= s && offSample < e)) {
      const pan = isAlternating ? (beatIndex % 2 === 0 ? -1 : 1) : basePan;
      mixIn(L, R, buf, offSample, item.volume, pan);
    }
    if (t >= boostStart) t += actualInterval - intervalMs;
    beatIndex++;
  }
}

// ============================================================
// 源样本加载(均取单声道 Float32Array)
// ============================================================

function loadBeatSamples(): Map<SoundType, Float32Array> {
  const m = new Map<SoundType, Float32Array>();
  m.set('tick', synthesizeTick().getChannelData(0) as Float32Array);
  m.set('woodblock', synthesizeWoodblock().getChannelData(0) as Float32Array);
  m.set('heartbeat', synthesizeHeartbeat().getChannelData(0) as Float32Array);
  m.set('waterdrop', synthesizeWaterdrop().getChannelData(0) as Float32Array);
  m.set('fingertap', synthesizeFingertap().getChannelData(0) as Float32Array);
  m.set('bassdrum', synthesizeBassdrum().getChannelData(0) as Float32Array);
  return m;
}

function makeSignals(): Map<string, Float32Array> {
  const m = new Map<string, Float32Array>();
  m.set('single_ding', makeDing(1));
  m.set('double_ding', makeDing(2));
  m.set('heavy_beats', makeHeavyBeat());
  return m;
}

function makeDing(count: 1 | 2): Float32Array {
  const dingLen = Math.ceil(0.3 * SAMPLE_RATE);
  const gapLen = Math.ceil(0.2 * SAMPLE_RATE);
  const total = count === 1 ? dingLen : dingLen + gapLen + dingLen;
  const ch = new Float32Array(total);
  for (let i = 0; i < dingLen; i++) {
    const t = i / SAMPLE_RATE;
    const env = Math.exp(-t / 0.08);
    ch[i] = 0.4 * Math.sin(2 * Math.PI * 1200 * t) * env
      + 0.15 * Math.sin(2 * Math.PI * 2400 * t) * env;
  }
  if (count === 2) {
    const off = dingLen + gapLen;
    for (let i = 0; i < dingLen; i++) {
      const t = i / SAMPLE_RATE;
      ch[off + i] = 0.5 * Math.sin(2 * Math.PI * 1400 * t) * Math.exp(-t / 0.05);
    }
  }
  return ch;
}

function makeHeavyBeat(): Float32Array {
  const len = Math.ceil(0.8 * SAMPLE_RATE);
  const ch = new Float32Array(len);
  for (let beat = 0; beat < 2; beat++) {
    const off = beat * Math.ceil(0.3 * SAMPLE_RATE);
    for (let i = 0; i < Math.ceil(0.3 * SAMPLE_RATE); i++) {
      const t = i / SAMPLE_RATE;
      const val = 0.6 * Math.sin(2 * Math.PI * (100 * Math.exp(-t * 8) + 30) * t) * Math.exp(-t / 0.1);
      if (off + i < len) ch[off + i] = val;
    }
  }
  return ch;
}

async function loadVoices(): Promise<Map<string, Float32Array>> {
  const m = new Map<string, Float32Array>();
  const ctx = new AudioContext({ sampleRate: SAMPLE_RATE });
  const names = Object.keys(VOICE_MAP);
  await Promise.allSettled(
    names.map(async (name) => {
      try {
        const url = `${BASE}voices/${encodeURIComponent(VOICE_MAP[name])}`;
        const resp = await fetch(url);
        if (!resp.ok) return;
        const buf = await ctx.decodeAudioData(await resp.arrayBuffer());
        m.set(name, buf.getChannelData(0) as Float32Array);
      } catch { /* skip */ }
    })
  );
  ctx.close().catch(() => {});
  return m;
}

async function loadSnap(custom?: ArrayBuffer): Promise<Float32Array | null> {
  const ctx = new AudioContext({ sampleRate: SAMPLE_RATE });
  let result: Float32Array | null = null;
  if (custom) {
    try { result = (await ctx.decodeAudioData(custom)).getChannelData(0) as Float32Array; }
    catch { /* 落回默认 */ }
  }
  if (!result) {
    try {
      const resp = await fetch(`${BASE}snap.mp3`);
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      result = (await ctx.decodeAudioData(await resp.arrayBuffer())).getChannelData(0) as Float32Array;
    } catch (e) {
      console.warn('[OfflineRenderer] snap.mp3 加载失败,使用合成回退', e);
      result = makeSnap();
    }
  }
  ctx.close().catch(() => {});
  return result;
}

function makeSnap(): Float32Array {
  const len = Math.ceil(0.06 * SAMPLE_RATE);
  const ch = new Float32Array(len);
  for (let i = 0; i < len; i++) {
    const t = i / SAMPLE_RATE;
    ch[i] = (Math.random() * 2 - 1) * 0.9 * Math.min(1, t / 0.001) * Math.exp(-t / 0.01);
  }
  return ch;
}

// ============================================================
// 响指时刻生成(与 PlaybackEngine.generateSnapTimes 一致)
// ============================================================

function generateSnapTimes(
  timeline: TimelineItem[],
  snapCounts: Record<Phase, number>,
  seed?: number,
): number[] {
  const s = seed ?? ((Date.now() & 0xffffffff) >>> 0);
  const rng = mulberry32(s);
  const segs = new Map<Phase, { startMs: number; endMs: number }>();
  let accMs = 0, cur: Phase | null = null, segStart = 0;
  for (const item of timeline) {
    if (item.type === 'end') break;
    const dur = (item.type === 'action' || item.type === 'rest') ? item.duration : 0;
    const ph: Phase | undefined =
      (item.type === 'action' || item.type === 'rest') ? item.phase : undefined;
    if (ph && ph !== cur) {
      if (cur !== null) segs.set(cur, { startMs: segStart, endMs: accMs });
      cur = ph; segStart = accMs;
    }
    accMs += dur;
  }
  if (cur !== null) segs.set(cur, { startMs: segStart, endMs: accMs });

  const times: number[] = [];
  for (const [phase, count] of Object.entries(snapCounts) as [Phase, number][]) {
    if (phase === 'warmup' || count <= 0) continue;
    const seg = segs.get(phase);
    if (!seg) continue;
    const totalMs = seg.endMs - seg.startMs;
    if (totalMs <= 0) continue;
    const bucket = totalMs / (count + 1);
    for (let k = 1; k <= count; k++) {
      const center = bucket * k;
      const jitter = (rng() - 0.5) * bucket * 0.5;
      times.push(seg.startMs + center + jitter);
    }
  }
  times.sort((a, b) => a - b);
  return times;
}

function computeTotalMs(timeline: TimelineItem[]): number {
  let t = 0;
  for (const item of timeline) {
    if (item.type === 'end') break;
    if (item.type === 'action' || item.type === 'rest') t += item.duration;
  }
  return t;
}
