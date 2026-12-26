# CaptionFlow: live room captions

CaptionFlow shows what is being said in a room as live text on a screen. It is a
single web page with no build step. It has two speech engines you can choose
between on the page.

**Status:** an active research project, pre-alpha, a technology probe. The captions
can be wrong, especially with several people talking at once, background noise, or
unfamiliar accents. It is not a replacement for assistive technology, a human
captioner, or a sign language interpreter. It is not tested for medical, legal, or
safety-critical use.

## Engines

| Engine | Where the audio goes | Needs | Captions |
| --- | --- | --- | --- |
| **Browser speech** (default) | The browser's speech service. In Chrome and Edge that is a cloud service. | Chrome or Edge, nothing to download | Words appear as they are spoken, with a revised line underneath |
| **On-device Whisper** | Nowhere: it runs on this computer | About 90 MB downloaded once, then cached by the browser | One finished sentence after each pause, a second or two late |

Whisper runs with [transformers.js](https://huggingface.co/docs/transformers.js)
4.3.2, loaded from jsDelivr, with the `onnx-community/whisper-base` model at `q8`
quantization. It runs on the CPU (WebAssembly) in a Web Worker, so the page stays
responsive while it works. A slow computer will fall behind on long speech, and the
page says so. On the test machine, the sample was transcribed but the page reported
falling behind, so expect a delay of several seconds per sentence on a laptop.

## Privacy

Browser speech sends the room's audio to a speech service. Whisper keeps it on the
device, though the page itself and the model are fetched from the internet. Either
way, tell everyone in the room that they are being transcribed, and get their
agreement first.

## Run it

Both engines need a secure page, so serve it on localhost. Opening the file
directly is not enough.

```bash
cd captionflow
npm start          # python3 -m http.server 8080
```

Then open <http://localhost:8080>, choose an engine, press **Start captions**, and
allow the microphone.

Firefox has no browser speech API, so use On-device Whisper there.

## What it does

- Finished sentences stay on screen with the time they were finished.
- Language selection. Browser speech restarts its recognizer when you change it;
  Whisper applies it to the next sentence.
- Text size control.
- "Read new lines to screen readers" is off by default, so a screen reader does not
  read out every sentence unless the person turns it on.
- Download the transcript as a `.txt` file, with a timestamp for each line.
- Browser speech: the browser ends its listening session after silence or a time
  limit. CaptionFlow starts a new session automatically, and stops with a message if
  the browser keeps ending sessions before anyone speaks.
- Whisper: the microphone is cut into speech segments at pauses (`engines/segmenter.js`).
  Quiet stretches are never sent to the model. Whisper's known stock phrases and
  bracketed tags such as `[BLANK_AUDIO]` are removed.

## Files

| File | Role |
| --- | --- |
| `index.html` | Page layout and styles (light and dark themes, large touch targets). |
| `app.js` | Page logic: buttons, transcript display, download, engine choice. |
| `engines/web-speech.js` | Browser speech engine: sessions, restarts, error messages. |
| `engines/whisper.js` | On-device Whisper engine: model loading, microphone, transcription queue. |
| `engines/segmenter.js` | Pure: splits audio into speech segments at pauses. |
| `transcript.js` | Pure: transcript state, time-stamped lines, text export, Whisper text cleanup. |

## Tests

```bash
npm test               # unit tests: transcript and segmenter (no browser)
npm run test:e2e       # page in headless Chrome, with a fake browser speech engine
npm run test:whisper   # real Whisper on a speech sample (downloads the model once)
```

Set `CHROME_PATH=/usr/bin/google-chrome` if Playwright's bundled Chromium is not
installed. `test:whisper` downloads a 2 MB speech sample into the OS temp directory,
or uses `SPEECH_WAV=/path/to/file.wav` if set. Chrome reads that file as its
microphone.

## Known limits and next steps

- **Speaker labels:** neither engine says who is speaking. In a room with several
  people, the transcript is one stream of text.
- **Room audio:** both engines work best with one speaker close to the microphone.
  Distant speakers and echo lower accuracy.
- **Whisper speed:** the `base` model on the CPU is a compromise. WebGPU or a
  smaller or larger model are the next things to try, and each needs a measurement
  on real hardware first.
- **Real microphone, real room:** the tests use fake audio and a recorded sample.
  A manual check in a room is still needed.
