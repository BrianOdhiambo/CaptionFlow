// CaptionFlow page: shows the transcript from whichever speech engine is selected.
import {
  createTranscript,
  addFinal,
  setInterim,
  newLinesSince,
  formatClock,
  toPlainText,
} from './transcript.js';
import { createWebSpeechEngine } from './engines/web-speech.js';
import { createWhisperEngine } from './engines/whisper.js';

const SpeechRecognitionImpl = window.SpeechRecognition || window.webkitSpeechRecognition;

const $ = (id) => document.getElementById(id);
const ui = {
  toggle: $('toggle'),
  engine: $('engine'),
  lang: $('lang'),
  announce: $('announce'),
  status: $('status'),
  caption: $('caption'),
  empty: $('empty'),
  log: $('log'),
  interim: $('interim'),
  smaller: $('smaller'),
  bigger: $('bigger'),
  download: $('download'),
  clear: $('clear'),
  unsupported: $('unsupported'),
};

const TEXT_SIZES = [1, 1.25, 1.5, 1.75, 2, 2.5, 3];

let state = createTranscript();
let renderedCount = 0;
let running = false; // the person wants captions on
let sizeIndex = 2;

const handlers = {
  onInterim(text) {
    state = setInterim(state, text);
    render();
  },
  onFinal(text, at, confidence) {
    state = addFinal(state, text, at, confidence);
    render();
  },
  onStatus(message) {
    setStatus(message);
  },
  onError(message) {
    running = false;
    setStatus(message);
    updateButton();
    ui.engine.disabled = false;
  },
};

// One engine per kind, created on first use. Each keeps its own model or session.
const engines = {};
function engineFor(kind) {
  if (!engines[kind]) {
    engines[kind] = kind === 'whisper'
      ? createWhisperEngine(handlers)
      : createWebSpeechEngine(handlers, SpeechRecognitionImpl);
  }
  return engines[kind];
}

function setStatus(message) {
  ui.status.textContent = message;
}

function updateButton() {
  ui.toggle.textContent = running ? 'Stop captions' : 'Start captions';
  ui.toggle.setAttribute('aria-pressed', String(running));
}

function render() {
  const fresh = newLinesSince(state, renderedCount);
  for (const line of fresh) {
    const p = document.createElement('p');
    p.className = 'line';
    const time = document.createElement('time');
    time.dateTime = new Date(line.at).toISOString();
    time.textContent = formatClock(line.at);
    p.append(time, line.text);
    ui.log.append(p);
  }
  renderedCount = state.lines.length;
  ui.empty.hidden = state.lines.length > 0 || state.interim !== '';
  ui.interim.textContent = state.interim;
  ui.caption.scrollTop = ui.caption.scrollHeight;
}

function start() {
  if (running) return;
  const kind = ui.engine.value;
  if (kind === 'web-speech' && !SpeechRecognitionImpl) return;
  running = true;
  updateButton();
  ui.engine.disabled = true;
  const engine = engineFor(kind);
  engine.setLanguage(ui.lang.value);
  engine.start();
}

function stop() {
  if (!running) return;
  running = false;
  engineFor(ui.engine.value).stop();
  ui.engine.disabled = false;
  setStatus('Stopped. Press Start captions to continue this transcript.');
  updateButton();
}

ui.toggle.addEventListener('click', () => (running ? stop() : start()));

ui.lang.addEventListener('change', () => {
  // Engines apply a new language themselves: Web Speech restarts, Whisper reads it per segment.
  engineFor(ui.engine.value).setLanguage(ui.lang.value);
});

ui.engine.addEventListener('change', () => {
  const webSpeechOnly = ui.engine.value === 'web-speech';
  ui.toggle.disabled = webSpeechOnly && !SpeechRecognitionImpl;
  ui.unsupported.hidden = !(webSpeechOnly && !SpeechRecognitionImpl);
  setStatus(ui.engine.value === 'whisper'
    ? 'On-device Whisper: audio stays on this computer. The model downloads once, about 90 MB.'
    : 'Browser speech: in Chrome and Edge the audio is sent to the browser’s speech service.');
});

ui.announce.addEventListener('change', () => {
  ui.log.setAttribute('aria-live', ui.announce.checked ? 'polite' : 'off');
});

function applySize() {
  ui.caption.style.fontSize = `${TEXT_SIZES[sizeIndex]}rem`;
  ui.smaller.disabled = sizeIndex === 0;
  ui.bigger.disabled = sizeIndex === TEXT_SIZES.length - 1;
}
ui.smaller.addEventListener('click', () => {
  sizeIndex = Math.max(0, sizeIndex - 1);
  applySize();
});
ui.bigger.addEventListener('click', () => {
  sizeIndex = Math.min(TEXT_SIZES.length - 1, sizeIndex + 1);
  applySize();
});

ui.download.addEventListener('click', () => {
  const text = toPlainText(state);
  if (!text) {
    setStatus('Nothing to download yet.');
    return;
  }
  const now = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  const stamp = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}`;
  const url = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = `captionflow-${stamp}.txt`;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
});

ui.clear.addEventListener('click', () => {
  if (state.lines.length && !confirm('Clear the whole transcript? This cannot be undone.')) return;
  state = createTranscript();
  renderedCount = 0;
  ui.log.replaceChildren();
  render();
});

if (!SpeechRecognitionImpl) {
  // Browser speech is unavailable; the Whisper engine still works.
  ui.unsupported.hidden = ui.engine.value !== 'web-speech';
  if (ui.engine.value === 'web-speech') {
    ui.toggle.disabled = true;
    setStatus('Browser speech is not available in this browser. Choose On-device Whisper.');
  }
}
applySize();
updateButton();
