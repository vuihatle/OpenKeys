import type { NoteEvent } from '../../types';
import { Emitter } from '../../emitter';

export type AiDetectorStatus = 'idle' | 'loading' | 'ready' | 'error';

const MODEL_RATE = 22050;
const WINDOW_SAMPLES = Math.round(MODEL_RATE * 1.2);
const HOP_SAMPLES = Math.round(MODEL_RATE * 0.14);

/**
 * Real-time polyphonic piano detector powered by @spotify/basic-pitch on WebGL GPU (~60 ms/eval).
 * Runs directly on the GPU via WebGL (with CPU fallback) to avoid Web Worker WebGL hangs.
 */
export class BasicPitchStream {
  readonly notes = new Emitter<NoteEvent>();
  readonly statusChanges = new Emitter<AiDetectorStatus>();
  status: AiDetectorStatus = 'idle';
  errorMessage?: string;

  private bpMod: typeof import('@spotify/basic-pitch') | null = null;
  private model: InstanceType<typeof import('@spotify/basic-pitch').BasicPitch> | null = null;
  private inputRate = 48000;
  private minSnrDb = 15;
  private latency = 0.08;
  private octaveOffset = 0;
  private range = { low: 21, high: 108 };

  private ring = new Float32Array(WINDOW_SAMPLES);
  private ringWrite = 0;
  private ringFilled = 0;
  private samplesSinceEval = 0;
  private latestTime = 0;
  private latestFloorDb = -65;
  private busy = false;
  private stopped = false;
  private recentOnsets = new Map<number, number>();

  start(sampleRate: number, minSnrDb: number): void {
    this.inputRate = sampleRate;
    this.minSnrDb = minSnrDb;
    this.stopped = false;
    if (this.status === 'loading' || this.status === 'ready') return;
    void this.initModel();
  }

  private async initModel(): Promise<void> {
    this.status = 'loading';
    this.statusChanges.emit('loading');
    try {
      const tf = await import('@tensorflow/tfjs');
      try {
        await tf.setBackend('webgl');
        await tf.ready();
      } catch {
        await tf.setBackend('cpu');
        await tf.ready();
      }
      const bp = await import('@spotify/basic-pitch');
      const modelUrl = new URL(`${import.meta.env.BASE_URL}models/basic-pitch/model.json`, window.location.href).href;
      const m = new bp.BasicPitch(modelUrl);
      await m.model;
      if (this.stopped) return;
      this.bpMod = bp;
      this.model = m;
      // Warm up WebGL shaders once on silence so the first played note has ~60 ms latency.
      const warmup = new Float32Array(WINDOW_SAMPLES);
      await m.evaluateModel(warmup, () => {}, () => {});
      if (this.stopped) return;
      this.status = 'ready';
      this.statusChanges.emit('ready');
    } catch (err) {
      this.status = 'error';
      this.errorMessage = err instanceof Error ? err.message : String(err);
      this.statusChanges.emit('error');
    }
  }

  setParams(opts: { minSnrDb?: number; latency?: number; octaveOffset?: number; range?: { low: number; high: number } }): void {
    if (opts.latency !== undefined) this.latency = opts.latency;
    if (opts.octaveOffset !== undefined) this.octaveOffset = opts.octaveOffset;
    if (opts.range !== undefined) this.range = opts.range;
    if (opts.minSnrDb !== undefined) this.minSnrDb = opts.minSnrDb;
  }

  pushAudio(samples: Float32Array, time: number, floorDb: number, _tonal = true): void {
    if (this.status !== 'ready' || this.stopped) return;
    this.latestTime = time;
    this.latestFloorDb = floorDb;
    this.pushResampled(samples);
    if (this.samplesSinceEval >= HOP_SAMPLES && !this.busy) {
      this.samplesSinceEval = 0;
      void this.runEval();
    }
  }

  private pushResampled(samples: Float32Array): void {
    if (this.inputRate === MODEL_RATE) {
      for (let i = 0; i < samples.length; i++) {
        this.ring[this.ringWrite] = samples[i];
        this.ringWrite = (this.ringWrite + 1) % WINDOW_SAMPLES;
        if (this.ringFilled < WINDOW_SAMPLES) this.ringFilled++;
        this.samplesSinceEval++;
      }
      return;
    }
    const ratio = this.inputRate / MODEL_RATE;
    const outLen = Math.floor(samples.length / ratio);
    for (let i = 0; i < outLen; i++) {
      const pos = i * ratio;
      const idx = Math.floor(pos);
      const frac = pos - idx;
      const a = samples[idx] ?? 0;
      const b = samples[Math.min(samples.length - 1, idx + 1)] ?? a;
      this.ring[this.ringWrite] = a + (b - a) * frac;
      this.ringWrite = (this.ringWrite + 1) % WINDOW_SAMPLES;
      if (this.ringFilled < WINDOW_SAMPLES) this.ringFilled++;
      this.samplesSinceEval++;
    }
  }

  private readWindow(): Float32Array {
    const out = new Float32Array(this.ringFilled);
    const start = this.ringFilled < WINDOW_SAMPLES ? 0 : this.ringWrite;
    for (let i = 0; i < this.ringFilled; i++) {
      out[i] = this.ring[(start + i) % WINDOW_SAMPLES];
    }
    return out;
  }

  private rmsDb(buf: Float32Array, tailSamples: number): number {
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

  private async runEval(): Promise<void> {
    if (!this.model || !this.bpMod || this.busy || this.ringFilled < Math.round(MODEL_RATE * 0.5)) return;
    const buf = this.readWindow();
    const tailDb = this.rmsDb(buf, HOP_SAMPLES * 2);
    if (tailDb - this.latestFloorDb < Math.max(8, this.minSnrDb - 3)) return;

    this.busy = true;
    const evalEndTime = this.latestTime;
    const windowSec = buf.length / MODEL_RATE;
    const windowStartTime = evalEndTime - windowSec;

    try {
      const frames: number[][] = [];
      const onsets: number[][] = [];
      await this.model.evaluateModel(
        buf,
        (f, o) => {
          frames.push(...f);
          onsets.push(...o);
        },
        () => {},
      );
      const poly = this.bpMod.outputToNotesPoly(frames, onsets, 0.55, 0.35, 5, true, 4200, 27.5);
      const timed = this.bpMod.noteFramesToTime(poly);

      const minValidStart = 0.02;
      const maxValidStart = Math.max(0, windowSec - 0.03);
      for (const n of timed) {
        if (n.startTimeSeconds < minValidStart || n.startTimeSeconds > maxValidStart) continue;
        const absTime = windowStartTime + n.startTimeSeconds;
        const prev = this.recentOnsets.get(n.pitchMidi);
        if (prev !== undefined && Math.abs(absTime - prev) < 0.22) continue;
        this.recentOnsets.set(n.pitchMidi, absTime);

        const midi = n.pitchMidi - 12 * this.octaveOffset;
        if (midi < this.range.low - 1 || midi > this.range.high + 1) continue;
        this.notes.emit({
          kind: 'noteOn',
          midi,
          time: absTime - this.latency,
          velocity: Math.min(1, Math.max(0.15, n.amplitude)),
          confidence: Math.min(0.98, Math.max(0.65, n.amplitude + 0.2)),
          source: 'mic',
        });
      }

      for (const [m, t] of this.recentOnsets) {
        if (evalEndTime - t > 2.0) this.recentOnsets.delete(m);
      }
    } catch {
      // Ignore transient frame errors.
    } finally {
      this.busy = false;
    }
  }

  reset(): void {
    this.ring.fill(0);
    this.ringWrite = 0;
    this.ringFilled = 0;
    this.samplesSinceEval = 0;
    this.recentOnsets.clear();
  }

  stop(): void {
    this.stopped = true;
    this.reset();
    this.status = 'idle';
  }
}
