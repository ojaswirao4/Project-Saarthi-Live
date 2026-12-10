/* The AI assistant's "brain", offline, on this computer's CPU (Transformers.js):
 * multilingual-e5-small (Microsoft) turns a sentence into a meaning vector, so a command or question is
 * understood however it is phrased, in English, Hindi or Hinglish (compared with example sentences for each
 * action). Model files: /models (downloaded once with `python tools/get_speech_model.py`). Nothing is sent anywhere. */
import { pipeline, env } from '/vendor/transformers/transformers.min.js';

env.allowRemoteModels = false;
env.allowLocalModels = true;
env.localModelPath = '/models/';
env.useBrowserCache = true;
env.backends.onnx.wasm.wasmPaths = '/vendor/transformers/';
env.backends.onnx.wasm.numThreads = 1; // more threads make this model hang at load in this browser (Whisper's worker keeps its threads)

let embedder = null;
const loadEmbedder = () => embedder || (embedder = pipeline('feature-extraction', 'Xenova/multilingual-e5-small', { dtype: 'q8', device: 'wasm' })
  .catch(err => { embedder = null; throw err; }));

self.onmessage = async e => {
  const m = e.data;
  try {
    if (m.type === 'load') { await loadEmbedder(); postMessage({ type: 'ready', what: 'embed' }); return; }
    if (m.type === 'embed') {
      const ex = await loadEmbedder();
      const out = await ex(m.texts.map(t => `query: ${t}`), { pooling: 'mean', normalize: true }); // e5 wants a "query: " prefix
      postMessage({ type: 'embed', id: m.id, vectors: out.tolist() });
    }
  } catch (err) {
    postMessage({ type: m.type === 'load' ? 'error' : m.type, id: m.id, error: String(err && err.message || err), vectors: null });
  }
};
