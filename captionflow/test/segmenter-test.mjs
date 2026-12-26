// Tests for the Whisper segmenter and its helpers. Run: node captionflow/test/segmenter-test.mjs
import assert from 'node:assert/strict';
import { createSegmenter } from '../engines/segmenter.js';
import { cleanWhisperText, addFinal, setInterim, createTranscript } from '../transcript.js';
import { whisperLanguage } from '../engines/whisper.js';

const RATE = 16000;
const FRAME = RATE / 10; // 100 ms
// Silence and speech as constant-amplitude blocks (RMS equals the amplitude).
const silence = (ms) => new Float32Array((RATE * ms) / 1000);
const speech = (ms, amp = 0.2) => new Float32Array((RATE * ms) / 1000).fill(amp);
const run = (segmenter, ...parts) => parts.flatMap((p) => segmenter.feed(p));

let passed = 0;
const test = (name, fn) => {
  fn();
  passed += 1;
  console.log(`ok - ${name}`);
};

test('silence alone produces no segments', () => {
  const seg = createSegmenter();
  assert.deepEqual(run(seg, silence(5000)), []);
  assert.deepEqual(seg.flush(), []);
});

test('a pause after speech ends the segment, with the lead-in kept', () => {
  const seg = createSegmenter();
  const out = run(seg, silence(500), speech(1500), silence(1000));
  assert.equal(out.length, 1);
  // 300 ms lead-in (3 frames) + 1500 ms speech + the 700 ms pause that closed it.
  assert.equal(out[0].length, RATE * (300 + 1500 + 700) / 1000);
});

test('a short blip below the minimum speech time is dropped', () => {
  const seg = createSegmenter({ minSpeechMs: 600 });
  assert.deepEqual(run(seg, speech(200), silence(1000)), []);
});

test('very long speech is cut at the maximum length', () => {
  const seg = createSegmenter({ maxSegmentMs: 15000 });
  const out = run(seg, speech(16000));
  assert.equal(out.length, 1);
  assert.equal(out[0].length, RATE * 15);
});

test('input split into odd-sized pieces gives the same segments as one block', () => {
  const audio = [silence(400), speech(1200), silence(900), speech(800), silence(900)];
  const whole = createSegmenter();
  const wholeOut = run(whole, ...audio);
  const joined = new Float32Array(audio.reduce((n, a) => n + a.length, 0));
  let o = 0;
  for (const a of audio) { joined.set(a, o); o += a.length; }
  const pieces = createSegmenter();
  const out = [];
  for (let i = 0; i < joined.length; i += 1777) out.push(...pieces.feed(joined.subarray(i, i + 1777)));
  assert.equal(out.length, wholeOut.length);
  assert.deepEqual(out.map((s) => s.length), wholeOut.map((s) => s.length));
});

test('flush returns speech still in progress when captions stop', () => {
  const seg = createSegmenter();
  assert.deepEqual(run(seg, speech(1200)), []);
  const tail = seg.flush();
  assert.equal(tail.length, 1);
  assert.ok(tail[0].length >= RATE);
  assert.deepEqual(seg.flush(), []);
});

test('flush drops a tail that is too short to be speech', () => {
  const seg = createSegmenter();
  run(seg, speech(200));
  assert.deepEqual(seg.flush(), []);
});

test('cleanWhisperText drops tags, stock phrases and empty text', () => {
  assert.equal(cleanWhisperText('  [BLANK_AUDIO] '), '');
  assert.equal(cleanWhisperText('(music)'), '');
  assert.equal(cleanWhisperText('Thank you.'), '');
  assert.equal(cleanWhisperText('   '), '');
  assert.equal(cleanWhisperText(' Please   sit down. '), 'Please sit down.');
});

test('addFinal keeps the text and clears interim; empty text only clears interim', () => {
  let s = setInterim(createTranscript(), 'half a sen');
  s = addFinal(s, 'a full sentence', 1000, 0.8);
  assert.deepEqual(s.lines.map((l) => [l.text, l.confidence]), [['a full sentence', 0.8]]);
  assert.equal(s.interim, '');
  const t = addFinal(s, '   ', 2000);
  assert.equal(t.lines.length, 1);
  assert.equal(t.nextId, s.nextId);
});

test('whisperLanguage maps BCP-47 tags to Whisper names, defaulting to English', () => {
  assert.equal(whisperLanguage('en-KE'), 'english');
  assert.equal(whisperLanguage('fr-FR'), 'french');
  assert.equal(whisperLanguage('pt-BR'), 'portuguese');
  assert.equal(whisperLanguage('xx-YY'), 'english');
  assert.equal(whisperLanguage(undefined), 'english');
});

console.log(`\n${passed} tests passed`);
