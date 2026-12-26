// Engine 2: Whisper running on this device. The model runs in a Web Worker, so the
// captions page stays responsive. Audio stays on the device. The model is
// downloaded once and then cached by the browser. Whisper works on whole segments,
// so captions arrive one sentence at a time, a little after the speaker pauses.
// There are no interim words.
//
// Handlers: onFinal(text, at), onStatus(message), onError(message).

import { createSegmenter } from './segmenter.js';
import { cleanWhisperText } from '../transcript.js';

// Pinned. 4.3.2 was published 2026-10-27, more than two weeks before this was written.
export const TRANSFORMERS_URL = 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.3.2/dist/transformers.web.js';
export const DEFAULT_MODEL = 'onnx-community/whisper-base';
export const DEFAULT_DTYPE = 'q8';
const MAX_BACKLOG = 4; // segments waiting to be transcribed before we warn

// BCP-47 tag → Whisper's language name. Unknown tags fall back to English.
const WHISPER_LANGUAGE = {
  en: 'english', fr: 'french', es: 'spanish', pt: 'portuguese', de: 'german',
};
export function whisperLanguage(bcp47) {
  return WHISPER_LANGUAGE[String(bcp47 || 'en').split('-')[0].toLowerCase()] || 'english';
}

// Runs in the audio thread: forwards each block of microphone samples.
const CAPTURE_WORKLET = `
  class Capture extends AudioWorkletProcessor {
    process(inputs) {
      const channel = inputs[0] && inputs[0][0];
      if (channel) this.port.postMessage(channel.slice(0));
      return true;
    }
  }
  registerProcessor('caption-capture', Capture);
`;

const defaultWorker = () => new Worker(new URL('./whisper-worker.js', import.meta.url), { type: 'module' });

export function createWhisperEngine(handlers, {
  modelId = DEFAULT_MODEL,
  dtype = DEFAULT_DTYPE,
  makeWorker = defaultWorker,
  getMicrophone = () => navigator.mediaDevices.getUserMedia({
    audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
  }),
  makeAudioContext = () => new AudioContext({ sampleRate: 16000 }),
} = {}) {
  let lang = 'en-US';
  let running = false;
  let worker = null;
  let modelReady = false;
  let loading = null;       // promise for the model load in progress, if any
  let resolveLoad = null;
  let rejectLoad = null;
  let nextId = 1;
  const waiting = new Map(); // segment id → at-time, for segments sent to the worker
  let stream = null;
  let ctx = null;
  let node = null;
  let segmenter = null;
  let backlog = 0;

  function ensureWorker() {
    if (worker) return worker;
    worker = makeWorker();
    worker.onmessage = (event) => onWorkerMessage(event.data);
    worker.onerror = (event) => {
      const message = event.message || 'the speech worker stopped';
      if (rejectLoad) rejectLoad(new Error(message));
      else handlers.onStatus(`Could not transcribe: ${message}`);
    };
    return worker;
  }

  function onWorkerMessage(msg) {
    if (msg.type === 'progress') {
      handlers.onStatus(`Downloading the speech model: ${Math.round(msg.progress)}%. This happens once.`);
    } else if (msg.type === 'loaded') {
      modelReady = true;
      loading = null;
      if (resolveLoad) resolveLoad();
    } else if (msg.type === 'error') {
      loading = null;
      if (rejectLoad) rejectLoad(new Error(msg.message));
    } else if (msg.type === 'result') {
      const at = waiting.get(msg.id);
      waiting.delete(msg.id);
      backlog = Math.max(0, backlog - 1);
      const text = cleanWhisperText(msg.text);
      if (text && at !== undefined) handlers.onFinal(text, at, null);
      if (running && backlog === 0) handlers.onStatus('Listening. Captions appear after each pause.');
    } else if (msg.type === 'segment-error') {
      waiting.delete(msg.id);
      backlog = Math.max(0, backlog - 1);
      handlers.onStatus(`Could not transcribe a segment: ${msg.message}`);
    }
  }

  // Resolves once the worker has the model. Loads once; a failed load can be retried.
  function loadModel() {
    if (modelReady) return Promise.resolve();
    if (!loading) {
      loading = new Promise((resolve, reject) => {
        resolveLoad = resolve;
        rejectLoad = reject;
      });
      handlers.onStatus('Loading the speech model…');
      ensureWorker().postMessage({ type: 'load', modelId, dtype, transformersUrl: TRANSFORMERS_URL });
    }
    return loading;
  }

  function transcribeSegment(samples) {
    backlog += 1;
    if (backlog > MAX_BACKLOG) {
      handlers.onStatus('This computer is slower than the speech. Captions are running behind.');
    }
    const id = nextId;
    nextId += 1;
    waiting.set(id, Date.now());
    // Transfer the buffer to the worker instead of copying it.
    ensureWorker().postMessage({ type: 'transcribe', id, audio: samples, language: whisperLanguage(lang) }, [samples.buffer]);
  }

  async function openMicrophone() {
    stream = await getMicrophone();
    ctx = makeAudioContext();
    const moduleUrl = URL.createObjectURL(new Blob([CAPTURE_WORKLET], { type: 'text/javascript' }));
    try {
      await ctx.audioWorklet.addModule(moduleUrl);
    } finally {
      URL.revokeObjectURL(moduleUrl);
    }
    const source = ctx.createMediaStreamSource(stream);
    node = new AudioWorkletNode(ctx, 'caption-capture');
    segmenter = createSegmenter({ sampleRate: ctx.sampleRate });
    node.port.onmessage = (event) => {
      if (!running) return;
      for (const segment of segmenter.feed(event.data)) transcribeSegment(segment);
    };
    source.connect(node);
  }

  function closeMicrophone() {
    if (node) { node.port.onmessage = null; node.disconnect(); node = null; }
    if (stream) { stream.getTracks().forEach((t) => t.stop()); stream = null; }
    if (ctx) { ctx.close().catch(() => {}); ctx = null; }
  }

  function describeMicError(err) {
    if (err && (err.name === 'NotAllowedError' || err.name === 'SecurityError')) {
      return 'Microphone access was blocked. Allow the microphone for this page in your browser settings, then press Start captions.';
    }
    if (err && err.name === 'NotFoundError') return 'No microphone was found.';
    if (err && err.name === 'NotReadableError') return 'The microphone is in use by another app.';
    return `Could not start the microphone: ${err && err.message ? err.message : err}`;
  }

  return {
    get running() { return running; },
    // Whisper is multilingual; the language is read per segment, so changing it needs no restart.
    setLanguage(newLang) { lang = newLang; },
    async start() {
      if (running) return;
      running = true;
      try {
        await loadModel();
      } catch (err) {
        running = false;
        handlers.onError(`The speech model could not load: ${err && err.message ? err.message : err}`);
        return;
      }
      if (!running) return; // stopped while the model was loading
      try {
        await openMicrophone();
      } catch (err) {
        running = false;
        closeMicrophone();
        handlers.onError(describeMicError(err));
        return;
      }
      if (!running) { closeMicrophone(); return; } // stopped while the microphone was opening
      handlers.onStatus('Listening. Captions appear after each pause.');
    },
    stop() {
      if (!running) return;
      running = false;
      // Whatever was being said when stop was pressed still gets transcribed.
      const tail = segmenter ? segmenter.flush() : [];
      closeMicrophone();
      for (const segment of tail) transcribeSegment(segment);
    },
  };
}
