// Runs the Whisper model off the page's main thread, so captions stay responsive
// while a segment is transcribed. Messages in:
//   { type: 'load', modelId, dtype, transformersUrl }
//   { type: 'transcribe', id, audio: Float32Array, language }
// Messages out:
//   { type: 'progress', progress }  |  { type: 'loaded' }  |  { type: 'error', message }
//   { type: 'result', id, text }    |  { type: 'segment-error', id, message }

let transcriber = null;

// Import maps do not reach workers, so the bare names that transformers.js uses for
// its ONNX runtime are rewritten to pinned URLs before the module is loaded.
// onnxruntime-web 1.31.0-dev is the version transformers.js 4.3.2 pins; the common
// package is the one onnxruntime-web pins.
const ORT_WEB = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.31.0-dev.20260914-8d85527a0/dist/';
const BARE_IMPORTS = {
  'onnxruntime-web/webgpu': `${ORT_WEB}ort.webgpu.bundle.min.mjs`,
  'onnxruntime-web': `${ORT_WEB}ort.bundle.min.mjs`,
  'onnxruntime-common': 'https://cdn.jsdelivr.net/npm/onnxruntime-common@1.31.0-dev.20260911-2a43ec07e/dist/esm/index.js',
};

async function importTransformers(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`could not fetch the speech library (HTTP ${response.status})`);
  let source = await response.text();
  for (const [bare, absolute] of Object.entries(BARE_IMPORTS)) {
    source = source.split(`"${bare}"`).join(`"${absolute}"`).split(`'${bare}'`).join(`'${absolute}'`);
  }
  const blobUrl = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }));
  try {
    return await import(blobUrl);
  } finally {
    URL.revokeObjectURL(blobUrl);
  }
}

self.onmessage = async (event) => {
  const msg = event.data;
  if (msg.type === 'load') {
    try {
      const { pipeline } = await importTransformers(msg.transformersUrl);
      transcriber = await pipeline('automatic-speech-recognition', msg.modelId, {
        dtype: msg.dtype,
        device: 'wasm',
        progress_callback: (p) => {
          if (p && p.status === 'progress' && typeof p.progress === 'number') {
            self.postMessage({ type: 'progress', progress: p.progress });
          }
        },
      });
      self.postMessage({ type: 'loaded' });
    } catch (err) {
      self.postMessage({ type: 'error', message: err && err.message ? err.message : String(err) });
    }
    return;
  }
  if (msg.type === 'transcribe') {
    try {
      const out = await transcriber(msg.audio, { language: msg.language, task: 'transcribe' });
      self.postMessage({ type: 'result', id: msg.id, text: out && out.text ? out.text : '' });
    } catch (err) {
      self.postMessage({ type: 'segment-error', id: msg.id, message: err && err.message ? err.message : String(err) });
    }
  }
};
