// Tests for the transcript logic. Run: node captionflow/test/transcript-test.mjs
import assert from 'node:assert/strict';
import {
  createTranscript,
  applyRecognitionEvent,
  newLinesSince,
  toPlainText,
  normalizeText,
} from '../transcript.js';

// Build an event shaped like a SpeechRecognitionEvent.
const res = (transcript, isFinal, confidence = 0.9) => {
  const r = [{ transcript, confidence }];
  r.isFinal = isFinal;
  return r;
};
const event = (resultIndex, results) => ({ resultIndex, results });
const T = new Date(2026, 0, 1, 9, 5, 7).getTime(); // local time, to match formatClock

let passed = 0;
const test = (name, fn) => {
  fn();
  passed += 1;
  console.log(`ok - ${name}`);
};

test('final results become lines and interim is cleared', () => {
  let s = createTranscript();
  s = applyRecognitionEvent(s, event(0, [res('hello there', true)]), T);
  assert.equal(s.lines.length, 1);
  assert.equal(s.lines[0].text, 'hello there');
  assert.equal(s.lines[0].id, 1);
  assert.equal(s.interim, '');
});

test('interim text is replaced, not appended, until it becomes final', () => {
  let s = createTranscript();
  s = applyRecognitionEvent(s, event(0, [res('how are', false)]), T);
  assert.equal(s.interim, 'how are');
  s = applyRecognitionEvent(s, event(0, [res('how are you', false)]), T);
  assert.equal(s.interim, 'how are you');
  s = applyRecognitionEvent(s, event(0, [res('how are you today', true)]), T);
  assert.equal(s.interim, '');
  assert.deepEqual(s.lines.map((l) => l.text), ['how are you today']);
});

test('resultIndex skips results that were already finalised', () => {
  let s = createTranscript();
  s = applyRecognitionEvent(s, event(0, [res('first', true)]), T);
  // The next event only carries the changed result, at index 1.
  s = applyRecognitionEvent(s, event(1, [res('first', true), res('second', false)]), T + 1000);
  assert.deepEqual(s.lines.map((l) => l.text), ['first']);
  assert.equal(s.interim, 'second');
});

test('empty and whitespace-only finals are ignored; text is normalised', () => {
  let s = createTranscript();
  s = applyRecognitionEvent(s, event(0, [res('   ', true)]), T);
  assert.equal(s.lines.length, 0);
  s = applyRecognitionEvent(s, event(0, [res('  many\n\n  spaces\there  ', true)]), T);
  assert.equal(s.lines[0].text, 'many spaces here');
  assert.equal(s.lines[0].id, 1, 'ids only advance for kept lines');
});

test('applying an event does not mutate the previous state', () => {
  const before = applyRecognitionEvent(createTranscript(), event(0, [res('one', true)]), T);
  const after = applyRecognitionEvent(before, event(1, [res('one', true), res('two', true)]), T);
  assert.equal(before.lines.length, 1);
  assert.equal(after.lines.length, 2);
});

test('newLinesSince returns only lines the view has not rendered yet', () => {
  let s = createTranscript();
  s = applyRecognitionEvent(s, event(0, [res('a', true), res('b', true)]), T);
  assert.deepEqual(newLinesSince(s, 0).map((l) => l.text), ['a', 'b']);
  assert.deepEqual(newLinesSince(s, 2), []);
});

test('toPlainText writes one timestamped line per final result', () => {
  let s = createTranscript();
  s = applyRecognitionEvent(s, event(0, [res('good morning', true)]), T);
  s = applyRecognitionEvent(s, event(1, [res('good morning', true), res('everyone', true)]), T + 61000);
  assert.equal(toPlainText(s), '[09:05:07] good morning\n[09:06:08] everyone\n');
});

test('toPlainText of an empty transcript is an empty string', () => {
  assert.equal(toPlainText(createTranscript()), '');
});

test('confidence is kept when the browser gives a number, else null', () => {
  const s = applyRecognitionEvent(createTranscript(), event(0, [res('x', true, 0.75)]), T);
  assert.equal(s.lines[0].confidence, 0.75);
  const noConf = { isFinal: true, 0: { transcript: 'y' } };
  const s2 = applyRecognitionEvent(createTranscript(), event(0, [noConf]), T);
  assert.equal(s2.lines[0].confidence, null);
});

test('normalizeText handles null and undefined', () => {
  assert.equal(normalizeText(undefined), '');
  assert.equal(normalizeText(null), '');
});

console.log(`\n${passed} tests passed`);
