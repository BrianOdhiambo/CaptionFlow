// Cuts a stream of mono audio into speech segments for a batch recognizer such
// as Whisper. Pure: no audio API, so it can be tested with synthetic samples.
//
// Audio is measured in 100 ms frames. A segment starts at the first voiced frame
// (with a short lead-in kept) and ends after a pause, or at a maximum length.
// Segments with too little speech are dropped, so silence and hum are never sent.

export function createSegmenter({
  sampleRate = 16000,
  frameMs = 100,
  threshold = 0.015,      // RMS level that counts as voice
  silenceMs = 700,        // pause that ends a segment
  minSpeechMs = 600,      // least voiced audio worth transcribing
  maxSegmentMs = 15000,   // cut long speech so results keep coming
  leadInMs = 300,         // audio kept before the first voiced frame
} = {}) {
  const frameLen = Math.round((sampleRate * frameMs) / 1000);
  const leadInFrames = Math.max(1, Math.round(leadInMs / frameMs));

  let pending = [];         // samples not yet forming a full frame
  let leadIn = [];          // recent silent frames, kept as lead-in
  let frames = null;        // frames of the segment in progress, or null
  let speechMs = 0;
  let silentMs = 0;

  function rms(samples) {
    let sum = 0;
    for (let i = 0; i < samples.length; i += 1) sum += samples[i] * samples[i];
    return Math.sqrt(sum / samples.length);
  }

  function joinFrames(list) {
    const out = new Float32Array(list.reduce((n, f) => n + f.length, 0));
    let offset = 0;
    for (const f of list) {
      out.set(f, offset);
      offset += f.length;
    }
    return out;
  }

  function reset() {
    frames = null;
    speechMs = 0;
    silentMs = 0;
  }

  // Returns the segment being finished, or null if it had too little speech.
  function finish() {
    const done = speechMs >= minSpeechMs ? joinFrames(frames) : null;
    reset();
    return done;
  }

  function onFrame(frame) {
    const voiced = rms(frame) >= threshold;
    if (frames === null) {
      if (!voiced) {
        leadIn.push(frame);
        if (leadIn.length > leadInFrames) leadIn.shift();
        return null;
      }
      frames = [...leadIn, frame];
      leadIn = [];
      speechMs = frameMs;
      silentMs = 0;
      return null;
    }

    frames.push(frame);
    if (voiced) {
      speechMs += frameMs;
      silentMs = 0;
    } else {
      silentMs += frameMs;
    }
    const lengthMs = frames.length * frameMs;
    if ((silentMs >= silenceMs) || lengthMs >= maxSegmentMs) {
      // The short pause after the speech stays in the segment, which helps Whisper
      // finish its last word. The next segment starts with a fresh lead-in.
      leadIn = [];
      return finish();
    }
    return null;
  }

  return {
    // Feed samples as they arrive. Returns an array of finished segments.
    feed(samples) {
      const out = [];
      let data = samples;
      if (pending.length) {
        const merged = new Float32Array(pending.reduce((n, p) => n + p.length, 0) + samples.length);
        let o = 0;
        for (const p of pending) { merged.set(p, o); o += p.length; }
        merged.set(samples, o);
        data = merged;
        pending = [];
      }
      let i = 0;
      for (; i + frameLen <= data.length; i += frameLen) {
        const seg = onFrame(data.subarray(i, i + frameLen));
        if (seg) out.push(seg);
      }
      if (i < data.length) pending.push(data.slice(i));
      return out;
    },
    // Finish whatever is in progress, e.g. when the person stops captions.
    flush() {
      if (pending.length) {
        // A partial frame still counts as audio: judge it like a frame.
        const tail = joinFrames(pending);
        pending = [];
        if (frames !== null) frames.push(tail);
      }
      if (frames === null) return [];
      const seg = finish();
      return seg ? [seg] : [];
    },
  };
}
