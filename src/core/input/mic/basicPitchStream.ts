import type { NoteEvent } from '../../types';
import { Emitter } from '../../emitter';
import type { AiDetectedNote } from '../../../workers/basicPitch.worker';

export type AiDetectorStatus = 'idle' | 'loading' | 'ready' | 'error';

/**
 * Main-thread bridge to `basicPitch.worker.ts` for real-time polyphonic piano detection.
 */
export class BasicPitchStream {
  readonly notes = new Emitter<NoteEvent>();
  readonly statusChanges = new Emitter<AiDetectorStatus>();
  status: AiDetectorStatus = 'idle';
  errorMessage?: string;
  private worker: Worker | null = null;
  private latency = 0.14;
  private octaveOffset = 0;
  private range = { low: 21, high: 108 };

  start(sampleRate: number, minSnrDb: number): void {
    if (this.worker) return;
    const w = new Worker(new URL('../../../workers/basicPitch.worker.ts', import.meta.url), { type: 'module' });
    w.onmessage = (e: MessageEvent<{ type: string; status?: AiDetectorStatus; error?: string; notes?: AiDetectedNote[] }>) => {
      const m = e.data;
      if (m.type === 'status' && m.status) {
        this.status = m.status;
        this.errorMessage = m.error;
        this.statusChanges.emit(m.status);
      } else if (m.type === 'notes' && m.notes) {
        for (const n of m.notes) {
          const midi = n.midi - 12 * this.octaveOffset;
          if (midi < this.range.low - 1 || midi > this.range.high + 1) continue;
          this.notes.emit({
            kind: 'noteOn',
            midi,
            time: n.time - this.latency,
            velocity: n.velocity,
            confidence: n.confidence,
            source: 'mic',
          });
        }
      }
    };
    this.worker = w;
    w.postMessage({
      type: 'init',
      modelUrl: new URL(`${import.meta.env.BASE_URL}models/basic-pitch/model.json`, window.location.href).href,
      sampleRate,
      minSnrDb,
    });
  }

  setParams(opts: { minSnrDb?: number; latency?: number; octaveOffset?: number; range?: { low: number; high: number } }): void {
    if (opts.latency !== undefined) this.latency = opts.latency;
    if (opts.octaveOffset !== undefined) this.octaveOffset = opts.octaveOffset;
    if (opts.range !== undefined) this.range = opts.range;
    if (opts.minSnrDb !== undefined) this.worker?.postMessage({ type: 'config', minSnrDb: opts.minSnrDb });
  }

  pushAudio(samples: Float32Array, time: number, floorDb: number): void {
    if (!this.worker || this.status !== 'ready') return;
    this.worker.postMessage({ type: 'audio', samples, time, floorDb }, [samples.buffer]);
  }

  reset(): void {
    this.worker?.postMessage({ type: 'reset' });
  }

  stop(): void {
    this.worker?.terminate();
    this.worker = null;
    this.status = 'idle';
  }
}
