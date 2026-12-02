// worker.js — the "ears" of the Bleeper.
// It runs in the background so the page doesn't freeze. It loads a
// speech-to-text AI (Whisper) that runs right on your device — your clips are
// never uploaded anywhere. It sends back every word it heard plus the exact
// second each word starts and ends.

import { pipeline, env } from 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.3.2/dist/transformers.min.js';

env.allowLocalModels = false;   // always download the AI from Hugging Face (saved after the first time)

// AIs to try, best first. If one won't load, we try the next.
// "strong" (the default) is much better at hearing people over game noise but is a big
// one-time download; "normal" is small and quick. gpuOnly ones are too slow without a graphics card.
const MODELS = {
  normal: [
    { id: 'onnx-community/whisper-base_timestamped', webgpu: { encoder_model: 'fp32', decoder_model_merged: 'q4' }, wasm: 'q8' },
    { id: 'Xenova/whisper-base.en', webgpu: 'fp32', wasm: 'q8' },
    { id: 'Xenova/whisper-tiny.en', webgpu: 'fp32', wasm: 'q8' },
  ],
  strong: [
    { id: 'onnx-community/whisper-large-v3-turbo_timestamped', webgpu: { encoder_model: 'fp16', decoder_model_merged: 'q4' }, gpuOnly: true, needsF16: true },
    { id: 'onnx-community/whisper-small_timestamped', webgpu: { encoder_model: 'fp32', decoder_model_merged: 'q4' }, wasm: 'q8' },
    { id: 'Xenova/whisper-small.en', webgpu: 'fp32', wasm: 'q8' },
    { id: 'Xenova/whisper-small', webgpu: 'fp32', wasm: 'q8' },
  ],
};
MODELS.strong.push(...MODELS.normal);   // if no strong AI will load, fall back to the small one

const loaded = {};   // level -> { asr, englishOnly, name }

async function gpuInfo() {
  try {
    const a = navigator.gpu && await navigator.gpu.requestAdapter();
    return a ? { gpu: true, f16: a.features.has('shader-f16') } : { gpu: false, f16: false };
  } catch { return { gpu: false, f16: false }; }
}

// Quick 1-second check that the AI really gives word-by-word times.
async function smokeTest(p) {
  const out = await p(new Float32Array(16000), { return_timestamps: 'word' });
  if (!out || !Array.isArray(out.chunks)) throw new Error('no word timestamps');
}

async function load(level) {
  if (loaded[level]) return loaded[level];
  const { gpu, f16 } = await gpuInfo();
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
  for (const m of MODELS[level]) {
    if (m.gpuOnly && !gpu) continue;
    if (m.needsF16 && !f16) continue;
    for (const device of gpu ? ['webgpu', 'wasm'] : ['wasm']) {
      if (device === 'wasm' && m.gpuOnly) continue;
      try {
        const p = await pipeline('automatic-speech-recognition', m.id,
          { device, dtype: device === 'webgpu' ? m.webgpu : m.wasm, progress_callback });
        await smokeTest(p);
        return (loaded[level] = { asr: p, englishOnly: m.id.endsWith('.en'), name: `${m.id.split('/')[1]}, ${device}` });
      } catch (e) {
        lastErr = e;
        console.warn('AI failed, trying next:', m.id, device, e);
      }
    }
  }
  if (/fetch|network/i.test(String(lastErr))) throw new Error("couldn't download the listening AI. Check your internet and try again.");
  throw lastErr || new Error('Could not load the speech AI');
}

self.onmessage = async ({ data }) => {
  if (data.type !== 'transcribe') return;
  try {
    const { asr, englishOnly, name } = await load(data.level || 'strong');
    postMessage({ type: 'listening' });
    const out = await asr(data.audio, {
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
    postMessage({ type: 'done', words, model: name });
  } catch (e) {
    postMessage({ type: 'error', message: String(e?.message || e) });
  }
};
