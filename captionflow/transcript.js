// Pure transcript logic. No DOM and no speech API: it turns recognition
// events into lines of text, so it can be tested in Node.

export function createTranscript() {
  return { lines: [], interim: '', nextId: 1 };
}

export function normalizeText(text) {
  return String(text ?? '').replace(/\s+/g, ' ').trim();
}

// Apply one SpeechRecognition `result` event and return a new state.
// Browsers send only the results that changed, starting at `resultIndex`.
// Final results become permanent lines. The last non-final result is the
// interim text, which is still changing and is replaced on every event.
export function applyRecognitionEvent(state, event, now) {
  const lines = state.lines.slice();
  let interim = state.interim;
  let nextId = state.nextId;
  const results = event.results || [];

  for (let i = event.resultIndex ?? 0; i < results.length; i += 1) {
    const result = results[i];
    const alternative = result[0] || {};
    const text = normalizeText(alternative.transcript);

    if (result.isFinal) {
      if (text) {
        lines.push({
          id: nextId,
          text,
          at: now,
          confidence: typeof alternative.confidence === 'number' ? alternative.confidence : null,
        });
        nextId += 1;
      }
      interim = '';
    } else {
      interim = text;
    }
  }

  return { lines, interim, nextId };
}

// Engine-neutral updates, used by every speech engine.
export function addFinal(state, text, now, confidence = null) {
  const clean = normalizeText(text);
  if (!clean) return { ...state, interim: '' };
  return {
    lines: [...state.lines, { id: state.nextId, text: clean, at: now, confidence }],
    interim: '',
    nextId: state.nextId + 1,
  };
}

export function setInterim(state, text) {
  return { ...state, interim: normalizeText(text) };
}

// Whisper sometimes writes tags for silence or noise, or a stock phrase when it
// hears nothing. Those are not speech, so they are dropped.
const STOCK_PHRASES = new Set([
  'thank you.', 'thanks for watching.', 'thank you for watching.', 'you', 'bye.', '.',
]);
export function cleanWhisperText(text) {
  const clean = normalizeText(text);
  if (!clean) return '';
  if (/^\[.*\]$/.test(clean) || /^\(.*\)$/.test(clean) || /^\*.*\*$/.test(clean)) return '';
  if (STOCK_PHRASES.has(clean.toLowerCase())) return '';
  return clean;
}

export function newLinesSince(state, count) {
  return state.lines.slice(count);
}

export function formatClock(at) {
  const d = new Date(at);
  const pad = (n) => String(n).padStart(2, '0');
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

export function toPlainText(state) {
  if (state.lines.length === 0) return '';
  return state.lines.map((line) => `[${formatClock(line.at)}] ${line.text}`).join('\n') + '\n';
}
