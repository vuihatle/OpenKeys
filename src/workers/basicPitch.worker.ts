/// <reference lib="webworker" />
/**
 * Streaming polyphonic piano detector powered by @spotify/basic-pitch in a Web Worker.
 * Keeps a ~1.2s sliding buffer at 22050 Hz and evaluates every ~160 ms when audio is active.
 */

const MODEL_RATE = 22050;
const WINDOW_SAMPLES = Math.round(MODEL_RATE * 1.2); // 1.2 s sliding window
const HOP_SAMPLES = Math.round(MODEL_RATE * 0.16); // evaluate every ~160 ms

type InMsg =
  | { type: 'init'; modelUrl: string; sampleRate: number; minSnrDb?: number }
  | { type: 'audio'; samples: Float32Array; time: number; floorDb: number; tonal?: boolean }
  | { type: 'config'; minSnrDb: number }
  | { type: 'reset' };

export interface AiDetectedNote {
  midi: number;
  time: number;
  velocity: number;
  confidence: number;
}

let modelUrl = '';
let inputRate = 48000;
let minSnrDb = 15;
let bpMod: typeof import('@spotify/basic-pitch') | null = null;
let model: InstanceType<typeof import('@spotify/basic-pitch').BasicPitch> | null = null;
let loading = false;
let busy = false;

const ring = new Float32Array(WINDOW_SAMPLES);
let ringWrite = 0;
let ringFilled = 0;
let samplesSinceEval = 0;
let latestTime = 0;
let latestFloorDb = -65;

// Deduplicate notes across overlapping sliding windows: midi -> last emitted onset time (s).
const recentOnsets = new Map<number, number>();

function pushResampled(samples: Float32Array) {
  if (inputRate === MODEL_RATE) {
    for (let i = 0; i < samples.length; i++) {
      ring[ringWrite] = samples[i];
      ringWrite = (ringWrite + 1) % WINDOW_SAMPLES;
      if (ringFilled < WINDOW_SAMPLES) ringFilled++;
      samplesSinceEval++;
    }
    return;
  }
  const ratio = inputRate / MODEL_RATE;
  const outLen = Math.floor(samples.length / ratio);
  for (let i = 0; i < outLen; i++) {
    const pos = i * ratio;
    const idx = Math.floor(pos);
    const frac = pos - idx;
    const a = samples[idx] ?? 0;
    const b = samples[Math.min(samples.length - 1, idx + 1)] ?? a;
    ring[ringWrite] = a + (b - a) * frac;
    ringWrite = (ringWrite + 1) % WINDOW_SAMPLES;
    if (ringFilled < WINDOW_SAMPLES) ringFilled++;
    samplesSinceEval++;
  }
}

function readWindow(): Float32Array {
  const out = new Float32Array(ringFilled);
  const start = ringFilled < WINDOW_SAMPLES ? 0 : ringWrite;
  for (let i = 0; i < ringFilled; i++) {
    out[i] = ring[(start + i) % WINDOW_SAMPLES];
  }
  return out;
}

function rmsDb(buf: Float32Array, tailSamples: number): number {
  const n = Math.min(buf.length, tailSamples);
  if (n === 0) return -100;
  let sum = 0;
  const start = buf.length - n;
  for (let i = start; i < buf.length; i++) {
    const v = buf[i];
    sum += v * v;
  }
  return 10 * Math.log10(sum / n + 1e-12);
}

async function ensureModel() {
  if (model || loading || !modelUrl) return;
  loading = true;
  postMessage({ type: 'status', status: 'loading' });
  try {
    const tf = await import('@tensorflow/tfjs');
    // WebGL in a Web Worker can hang on shader compilation / OffscreenCanvas on some browsers; CPU is deterministic.
    await tf.setBackend('cpu');
    await tf.ready();
    bpMod = await import('@spotify/basic-pitch');
    model = new bpMod.BasicPitch(modelUrl);
    await model.model;
    postMessage({ type: 'status', status: 'ready' });
  } catch (err) {
    postMessage({ type: 'status', status: 'error', error: err instanceof Error ? err.message : String(err) });
  } finally {
    loading = false;
  }
}

async function runEval() {
  if (!model || !bpMod || busy || ringFilled < Math.round(MODEL_RATE * 0.6)) return;
  const buf = readWindow();
  const tailDb = rmsDb(buf, HOP_SAMPLES * 2);
  // Skip AI inference completely during silence / room noise below gate.
  if (tailDb - latestFloorDb < Math.max(8, minSnrDb - 3)) {
    return;
  }

  busy = true;
  const evalEndTime = latestTime;
  const windowSec = buf.length / MODEL_RATE;
  const windowStartTime = evalEndTime - windowSec;

  try {
    const frames: number[][] = [];
    const onsets: number[][] = [];
    const contours: number[][] = [];
    await model.evaluateModel(
      buf,
      (f, o, c) => {
        frames.push(...f);
        onsets.push(...o);
        contours.push(...c);
      },
      () => {},
    );
    const poly = bpMod.outputToNotesPoly(frames, onsets, 0.55, 0.35, 5, true, 4200, 27.5);
    const timed = bpMod.noteFramesToTime(poly);

    const emitted: AiDetectedNote[] = [];
    // Only emit notes whose onset falls in the window (deduplicated by recentOnsets).
    const minValidStart = 0.02;
    const maxValidStart = Math.max(0, windowSec - 0.03);

    for (const n of timed) {
      if (n.startTimeSeconds < minValidStart || n.startTimeSeconds > maxValidStart) continue;
      const absTime = windowStartTime + n.startTimeSeconds;
      const prev = recentOnsets.get(n.pitchMidi);
      if (prev !== undefined && Math.abs(absTime - prev) < 0.14) continue;
      recentOnsets.set(n.pitchMidi, absTime);
      emitted.push({
        midi: n.pitchMidi,
        time: absTime,
        velocity: Math.min(1, Math.max(0.15, n.amplitude)),
        confidence: Math.min(0.98, Math.max(0.65, n.amplitude + 0.2)),
      });
    }

    // Prune old dedup entries.
    for (const [m, t] of recentOnsets) {
      if (evalEndTime - t > 2.0) recentOnsets.delete(m);
    }

    if (emitted.length > 0) {
      postMessage({ type: 'notes', notes: emitted });
    }
  } catch (err) {
    postMessage({ type: 'status', status: 'error', error: err instanceof Error ? err.message : String(err) });
  } finally {
    busy = false;
  }
}

self.onmessage = (e: MessageEvent<InMsg>) => {
  const m = e.data;
  if (m.type === 'init') {
    modelUrl = m.modelUrl;
    inputRate = m.sampleRate;
    if (m.minSnrDb !== undefined) minSnrDb = m.minSnrDb;
    void ensureModel();
  } else if (m.type === 'config') {
    minSnrDb = m.minSnrDb;
  } else if (m.type === 'reset') {
    ring.fill(0);
    ringWrite = 0;
    ringFilled = 0;
    samplesSinceEval = 0;
    recentOnsets.clear();
  } else if (m.type === 'audio') {
    latestTime = m.time;
    latestFloorDb = m.floorDb;
    pushResampled(m.samples);
    if (samplesSinceEval >= HOP_SAMPLES) {
      samplesSinceEval = 0;
      void runEval();
    }
  }
};
