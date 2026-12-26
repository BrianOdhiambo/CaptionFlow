// Engine 1: the browser's SpeechRecognition (Chrome, Edge). Recognition runs in the
// browser's speech service, which in Chrome and Edge means the audio goes to the cloud.
//
// Handlers: onInterim(text), onFinal(text, at, confidence), onStatus(message),
// onError(message), where onError means captions have stopped.

export const FATAL_MESSAGES = {
  'not-allowed': 'Microphone access was blocked. Allow the microphone for this page in your browser settings, then press Start captions.',
  'service-not-allowed': 'This browser does not allow speech recognition on this page. Try Chrome or Edge on https or localhost.',
  'audio-capture': 'No microphone was found, or another app is using it.',
  'language-not-supported': 'This browser does not support the selected language. Choose another.',
};
const MAX_QUICK_FAILURES = 5; // sessions that end almost at once, with no speech heard
const QUICK_SESSION_MS = 1500;

export function createWebSpeechEngine(handlers, SpeechRecognitionImpl = globalThis.SpeechRecognition || globalThis.webkitSpeechRecognition) {
  let recognition = null;
  let running = false;
  let lang = 'en-US';
  let restartTimer = null;
  let sessionStartedAt = 0;
  let sessionHeardSpeech = false;
  let quickFailures = 0;

  function makeRecognition() {
    const r = new SpeechRecognitionImpl();
    r.continuous = true;
    r.interimResults = true;
    r.maxAlternatives = 1;
    r.lang = lang;

    r.onresult = (event) => {
      sessionHeardSpeech = true;
      quickFailures = 0;
      for (let i = event.resultIndex ?? 0; i < event.results.length; i += 1) {
        const result = event.results[i];
        const alternative = result[0] || {};
        if (result.isFinal) {
          handlers.onFinal(alternative.transcript, Date.now(),
            typeof alternative.confidence === 'number' ? alternative.confidence : null);
        } else {
          handlers.onInterim(alternative.transcript || '');
        }
      }
    };

    r.onerror = (event) => {
      if (event.error === 'no-speech' || event.error === 'aborted') return; // onend handles these
      if (FATAL_MESSAGES[event.error]) {
        fail(FATAL_MESSAGES[event.error]);
        return;
      }
      handlers.onStatus(`Speech service problem (${event.error}). Trying again…`);
    };

    r.onend = () => {
      // Browsers end a session by themselves after silence or a time limit.
      // While captions are on, start a new session.
      if (!running) return;
      if (!sessionHeardSpeech && Date.now() - sessionStartedAt < QUICK_SESSION_MS) {
        quickFailures += 1;
      }
      if (quickFailures >= MAX_QUICK_FAILURES) {
        fail('Captions stopped: the browser keeps ending the session. Check the microphone, then press Start captions.');
        return;
      }
      restartTimer = setTimeout(() => {
        if (running) launch();
      }, 250);
    };

    return r;
  }

  function fail(message) {
    running = false;
    clearTimeout(restartTimer);
    handlers.onError(message);
  }

  function launch() {
    sessionStartedAt = Date.now();
    sessionHeardSpeech = false;
    try {
      recognition.start();
      handlers.onStatus('Listening. Speak normally; captions appear below.');
    } catch (err) {
      // start() throws if a session is still open.
      handlers.onStatus('Could not start listening. Press Stop captions, then Start captions again.');
    }
  }

  return {
    get running() { return running; },
    start() {
      if (running) return;
      running = true;
      quickFailures = 0;
      recognition = makeRecognition();
      launch();
    },
    stop() {
      running = false;
      clearTimeout(restartTimer);
      if (recognition) recognition.stop();
    },
    setLanguage(newLang) {
      lang = newLang;
      if (!running) return;
      // A recognizer keeps its language, so replace it.
      clearTimeout(restartTimer);
      recognition.onend = null;
      recognition.abort();
      recognition = makeRecognition();
      quickFailures = 0;
      launch();
    },
  };
}
