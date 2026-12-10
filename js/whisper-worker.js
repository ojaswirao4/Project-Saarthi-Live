/* Offline speech-to-text for the AI assistant: OpenAI's Whisper (small, or base as a fallback; multilingual) running in the browser
 * through Transformers.js, on this computer's CPU. Nothing is sent anywhere. The model files are in /models
 * and the library in /vendor (downloaded once with `python tools/get_speech_model.py`). */
import { pipeline, env } from '/vendor/transformers/transformers.min.js';

env.allowRemoteModels = false;          // only the files on this computer
env.allowLocalModels = true;
env.localModelPath = '/models/';
env.useBrowserCache = true;             // after the first load the browser keeps the model
env.backends.onnx.wasm.wasmPaths = '/vendor/transformers/';
env.backends.onnx.wasm.numThreads = self.crossOriginIsolated ? Math.max(1, Math.min(4, (navigator.hardwareConcurrency || 2) - 1)) : 1;

let asr = null, loading = null, DEVICE = 'wasm', ENC_DTYPE = 'q8', MODEL = 'onnx-community/whisper-small';
function load() {
  if (!loading) loading = pipeline('automatic-speech-recognition', MODEL, {
    // the heavy half (the encoder) on the graphics chip when the browser offers WebGPU, the rest on the CPU
    ...(DEVICE === 'webgpu' ? { dtype: { encoder_model: ENC_DTYPE, decoder_model_merged: 'q8' }, device: { encoder_model: 'webgpu', decoder_model_merged: 'wasm' } } : { dtype: 'q8', device: 'wasm' }),
    progress_callback: p => { if (p.status === 'progress' && /\.onnx$/.test(p.file || '')) postMessage({ type: 'progress', file: p.file, progress: p.progress }); },
  }).then(async p => {
    try { await p(new Float32Array(16000), { language: 'english', task: 'transcribe' }); } catch (e) { /* warm-up only */ } // the first pass is slow: do it now, on a second of silence
    asr = p; postMessage({ type: 'ready', threads: env.backends.onnx.wasm.numThreads }); return p;
  })
    .catch(err => { loading = null; postMessage({ type: 'error', message: String(err && err.message || err) }); throw err; });
  return loading;
}

self.onmessage = async e => {
  const m = e.data;
  if (m.type === 'load') { if (m.model) MODEL = m.model; if (m.device) DEVICE = m.device; if (m.encoder) ENC_DTYPE = m.encoder; load().catch(() => {}); return; }
  if (m.type === 'transcribe') {
    try {
      await load();
      const t0 = performance.now();
      const out = await asr(m.audio, { language: m.language, task: 'transcribe', chunk_length_s: 30 });
      postMessage({ type: 'text', id: m.id, text: (out && out.text || '').trim(), ms: Math.round(performance.now() - t0) });
    } catch (err) { postMessage({ type: 'text', id: m.id, text: '', error: String(err && err.message || err) }); }
  }
};
