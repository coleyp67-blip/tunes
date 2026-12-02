// sounds.js — the sound effects that cover up bad words.
// They're all made from math (no sound files to download). Each one fills
// exactly the length of the word it covers; longer words get repeated quacks/boings.

const TAU = Math.PI * 2;

export const SOUNDS = [
  { id: 'bleep', label: '🔊 Bleep' },
  { id: 'quack', label: '🦆 Quack' },
  { id: 'boing', label: '🌀 Boing' },
  { id: 'horn',  label: '📯 Air horn' },
  { id: 'fart',  label: '💨 Fart' },
  { id: 'mute',  label: '🔇 Silence' },
];

// How many repeats fit in `dur` seconds if each one is about `each` seconds long.
const repeats = (dur, each) => Math.max(1, Math.round(dur / each));

// Make `dur` seconds of the chosen sound at sample rate `sr`.
export function renderSound(id, dur, sr) {
  const n = Math.max(1, Math.ceil(dur * sr));
  const out = new Float32Array(n);
  if (id === 'mute') return out;

  if (id === 'bleep') {
    for (let i = 0; i < n; i++) out[i] = Math.sin(TAU * 1000 * i / sr);
  }

  if (id === 'quack') {
    // A buzzy voice that slides down in pitch, boosted around the "nasal" duck frequencies.
    const k = repeats(dur, 0.24), len = n / k;
    let phase = 0;
    for (let i = 0; i < n; i++) {
      const x = (i % len) / len;                        // 0 → 1 through each quack
      if (i % len < 1) phase = 0;
      const f0 = 560 - 230 * x;
      phase += TAU * f0 / sr;
      let v = 0;
      for (let h = 1; h <= 10; h++) {
        const f = h * f0;
        const w = (1 / h) * (1 + 4 * Math.exp(-(((f - 1100) / 350) ** 2)) + 2.5 * Math.exp(-(((f - 2600) / 500) ** 2)));
        v += w * Math.sin(h * phase);
      }
      const env = Math.min(1, x / 0.06) * Math.pow(1 - x, 0.7) * (x < 0.92 ? 1 : (1 - x) / 0.08);
      out[i] = v * env;
    }
  }

  if (id === 'boing') {
    // A spring: wobbly pitch that settles and fades.
    const k = repeats(dur, 0.5), len = n / k;
    let phase = 0;
    for (let i = 0; i < n; i++) {
      const t = (i % len) / sr, x = (i % len) / len;
      if (i % len < 1) phase = 0;
      const f = 150 + 90 * t / (len / sr) + 120 * Math.sin(TAU * 11 * t) * Math.exp(-3 * t / (len / sr));
      phase += TAU * f / sr;
      const env = Math.min(1, t / 0.005) * Math.exp(-2.2 * x);
      out[i] = (Math.sin(phase) + 0.35 * Math.sin(2 * phase)) * env;
    }
  }

  if (id === 'horn') {
    // Three loud, slightly-off brass tones together, with a quick pitch rise at the start.
    const notes = [392, 494, 587], phases = [0, 0, 0];
    for (let i = 0; i < n; i++) {
      const t = i / sr, bend = 0.9 + 0.1 * Math.min(1, t / 0.06);
      let v = 0;
      notes.forEach((f, j) => {
        phases[j] += TAU * f * bend * (1 + 0.003 * j) / sr;
        for (let h = 1; h <= 8; h++) v += Math.sin(h * phases[j]) / h;   // brassy (sawtooth-like)
      });
      out[i] = v;
    }
  }

  if (id === 'fart') {
    // A low, blatty buzz that wobbles in pitch and flutters, then gets muffled.
    let phase = 0, flutter = 0, seed = 12345;
    const rand = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff) * 2 - 1;
    for (let i = 0; i < n; i++) {
      const t = i / sr, x = i / n;
      const f = 80 + 22 * Math.sin(TAU * 5 * t) + 12 * Math.sin(TAU * 13 * t) - 18 * x;
      phase += f / sr;
      const buzz = (phase % 1) < 0.22 ? 1 : -0.28;   // a blatty pulse wave
      flutter = 0.995 * flutter + 0.005 * rand();       // slow random wobble in loudness
      out[i] = buzz * (0.75 + 6 * flutter);
    }
    // muffle it (low-pass) so it rumbles instead of buzzing
    const a = Math.exp(-TAU * 450 / sr);
    for (let pass = 0; pass < 3; pass++) for (let i = 1; i < n; i++) out[i] = a * out[i - 1] + (1 - a) * out[i];
    let mean = 0; for (let i = 0; i < n; i++) mean += out[i]; mean /= n;
    for (let i = 0; i < n; i++) out[i] -= mean;
  }

  // About the same loudness for every sound (without getting too loud at the peaks),
  // then smooth the very start and end so there's no click.
  let peak = 0, sq = 0;
  for (let i = 0; i < n; i++) { peak = Math.max(peak, Math.abs(out[i])); sq += out[i] * out[i]; }
  const rms = Math.sqrt(sq / n);
  const gain = peak ? Math.min(0.17 / rms, 0.6 / peak) : 0, fade = Math.min(n / 2, Math.round(0.006 * sr));
  for (let i = 0; i < n; i++) {
    const edge = Math.min(1, i / fade, (n - 1 - i) / fade);
    out[i] *= gain * edge;
  }
  return out;
}

// Play a short sample so you can hear what a sound is like.
let ctx = null;
export function previewSound(id) {
  if (id === 'mute') return;
  try {
    ctx ??= new (window.AudioContext || window.webkitAudioContext)();
    const len = id === 'boing' ? 0.6 : id === 'quack' ? 0.5 : 0.45;
    const data = renderSound(id, len, ctx.sampleRate);
    const buf = ctx.createBuffer(1, data.length, ctx.sampleRate);
    buf.copyToChannel(data, 0);
    const src = ctx.createBufferSource();
    src.buffer = buf; src.connect(ctx.destination); src.start();
  } catch (e) { console.warn('Preview failed', e); }
}
