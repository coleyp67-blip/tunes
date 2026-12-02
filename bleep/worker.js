// worker.js — the "ears" of the Bleeper.
// It runs in the background so the page doesn't freeze. It loads a small
// speech-to-text AI (Whisper) that runs right on your phone — your clips are
// never uploaded anywhere. It sends back every word it heard plus the exact
// second each word starts and ends.

import { pipeline, env } from 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.3.2/dist/transformers.min.js';

env.allowLocalModels = false;   // always download the AI from Hugging Face (saved after the first time)

// Models to try, best first. If one won't load, we try the next.
const MODELS = [
  { id: 'onnx-community/whisper-base_timestamped', webgpu: { encoder_model: 'fp32', decoder_model_merged: 'q4' }, wasm: 'q8' },
  { id: 'Xenova/whisper-base.en', webgpu: 'fp32', wasm: 'q8' },
  { id: 'Xenova/whisper-tiny.en', webgpu: 'fp32', wasm: 'q8' },
];

let asr = null;
let englishOnly = false;   // ".en" models only know English and can't be told a language

async function hasWebGPU() {
  try { return !!(navigator.gpu && await navigator.gpu.requestAdapter()); } catch { return false; }
}

// Fake 1-second check that the model really gives word-by-word times.
async function smokeTest(p) {
  const out = await p(new Float32Array(16000), { return_timestamps: 'word' });
  if (!out || !Array.isArray(out.chunks)) throw new Error('no word timestamps');
}

async function load() {
  if (asr) return asr;
  const gpu = await hasWebGPU();
  const files = {};
  const progress_callback = p => {
    if (p.status === 'progress' && p.total) {
      files[p.file] = [p.loaded, p.total];
      let l = 0, t = 0;
      for (const [a, b] of Object.values(files)) { l += a; t += b; }
      postMessage({ type: 'loading', loaded: l, total: t });
    }
  };
  let lastErr;
  for (const m of MODELS) {
    for (const device of gpu ? ['webgpu', 'wasm'] : ['wasm']) {
      try {
        const p = await pipeline('automatic-speech-recognition', m.id,
          { device, dtype: device === 'webgpu' ? m.webgpu : m.wasm, progress_callback });
        await smokeTest(p);
        asr = p;
        englishOnly = m.id.endsWith('.en');
        return asr;
      } catch (e) {
        lastErr = e;
        console.warn('Model failed, trying next:', m.id, device, e);
      }
    }
  }
  if (/fetch|network/i.test(String(lastErr))) throw new Error("couldn't download the listening AI. Check your internet and try again.");
  throw lastErr || new Error('Could not load the speech AI');
}

self.onmessage = async ({ data }) => {
  if (data.type !== 'transcribe') return;
  try {
    const p = await load();
    postMessage({ type: 'listening' });
    const out = await p(data.audio, {
      return_timestamps: 'word',
      chunk_length_s: 30,     // long clips are handled 30 seconds at a time
      stride_length_s: 5,
      ...(englishOnly ? {} : { language: 'english', task: 'transcribe' }),
    });
    const words = (out.chunks || []).map(c => ({
      text: c.text.trim(),
      start: c.timestamp[0],
      end: c.timestamp[1] ?? c.timestamp[0] + 0.4,
    })).filter(w => w.text);
    postMessage({ type: 'done', words });
  } catch (e) {
    postMessage({ type: 'error', message: String(e?.message || e) });
  }
};
