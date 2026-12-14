/**
 * Direct YIN pitch detector (ported from thanhca/src/lib/pitchDetection.ts).
 * Runs on 2048-sample time-domain buffers at ~60 fps with 2-frame debounce (~32 ms latency),
 * zero PeakPicker/onset-gate delay, covering ~60 Hz (B1) to ~2200 Hz (C7).
 */
export interface DirectYinResult {
  freq: number | null;
  midi: number | null;
  cents: number;
  rms: number;
}

export function detectPitchYIN(
  buffer: Float32Array,
  sampleRate: number,
  rmsThreshold = 0.014,
  yinThreshold = 0.16,
  a4 = 440,
): DirectYinResult {
  const size = buffer.length;
  let sumSq = 0;
  for (let i = 0; i < size; i++) {
    const val = buffer[i];
    sumSq += val * val;
  }
  const rms = Math.sqrt(sumSq / size);
  if (rms < rmsThreshold) {
    return { freq: null, midi: null, cents: 0, rms };
  }

  const halfSize = Math.floor(size / 2);
  const minTau = Math.max(2, Math.floor(sampleRate / 2200));
  const maxTau = Math.min(halfSize - 1, Math.floor(sampleRate / 60));

  const diff = new Float32Array(maxTau + 1);
  for (let tau = 1; tau <= maxTau; tau++) {
    let sum = 0;
    for (let i = 0; i < halfSize; i++) {
      const delta = buffer[i] - buffer[i + tau];
      sum += delta * delta;
    }
    diff[tau] = sum;
  }

  const cmndf = new Float32Array(maxTau + 1);
  cmndf[0] = 1;
  let runningSum = 0;
  for (let tau = 1; tau <= maxTau; tau++) {
    runningSum += diff[tau];
    cmndf[tau] = runningSum > 0 ? (diff[tau] * tau) / runningSum : 1;
  }

  let tauEstimate = -1;
  for (let tau = minTau; tau < maxTau; tau++) {
    if (cmndf[tau] < yinThreshold) {
      while (tau + 1 <= maxTau && cmndf[tau + 1] < cmndf[tau]) {
        tau++;
      }
      tauEstimate = tau;
      break;
    }
  }

  if (tauEstimate === -1) {
    return { freq: null, midi: null, cents: 0, rms };
  }

  let betterTau = tauEstimate;
  if (tauEstimate > 1 && tauEstimate < maxTau) {
    const s0 = cmndf[tauEstimate - 1];
    const s1 = cmndf[tauEstimate];
    const s2 = cmndf[tauEstimate + 1];
    const denom = 2 * (2 * s1 - s2 - s0);
    if (Math.abs(denom) > 1e-9) {
      betterTau = tauEstimate + (s2 - s0) / denom;
    }
  }

  const freq = sampleRate / betterTau;
  if (!Number.isFinite(freq) || freq < 60 || freq > 2200) {
    return { freq: null, midi: null, cents: 0, rms };
  }

  const exactMidi = 69 + 12 * Math.log2(freq / a4);
  const midi = Math.round(exactMidi);
  const cents = Math.round((exactMidi - midi) * 100);
  return { freq, midi, cents, rms };
}
