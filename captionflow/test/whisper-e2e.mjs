// Real Whisper check. Run: node captionflow/test/whisper-e2e.mjs
// Downloads the speech model (about 90 MB, cached after the first run) and a short
// speech sample. Chrome reads the sample as its microphone. Needs internet access
// and a Chrome build that supports fake media devices (Chrome, Chromium, or Playwright's).
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { existsSync, createWriteStream } from 'node:fs';
import { readFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { get } from 'node:https';
import { chromium } from 'playwright';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css' };
const SAMPLE_URL = 'https://huggingface.co/datasets/Xenova/transformers.js-docs/resolve/main/jfk.wav';

// The sample is fetched once into the OS temp directory. Set SPEECH_WAV to use your own.
async function sampleFile() {
  if (process.env.SPEECH_WAV) return process.env.SPEECH_WAV;
  const dir = join(tmpdir(), 'captionflow-test');
  const file = join(dir, 'jfk.wav');
  if (existsSync(file)) return file;
  await mkdir(dir, { recursive: true });
  const download = (url) => new Promise((resolve, reject) => {
    get(url, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        return resolve(download(new URL(res.headers.location, url).toString()));
      }
      if (res.statusCode !== 200) return reject(new Error(`sample download: HTTP ${res.statusCode}`));
      const out = createWriteStream(file);
      res.pipe(out);
      out.on('finish', () => resolve(file));
      out.on('error', reject);
    }).on('error', reject);
  });
  return download(SAMPLE_URL);
}

const server = createServer(async (req, res) => {
  const path = normalize(new URL(req.url, 'http://x').pathname).replace(/^\/+/, '') || 'index.html';
  try {
    const body = await readFile(join(root, path));
    res.writeHead(200, { 'content-type': TYPES[extname(path)] || 'application/octet-stream' });
    res.end(body);
  } catch {
    res.writeHead(404).end();
  }
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}/`;

const wav = await sampleFile();
const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.CHROME_PATH || undefined,
  args: [
    '--use-fake-ui-for-media-stream',
    '--use-fake-device-for-media-stream',
    `--use-file-for-fake-audio-capture=${wav}`,
    '--autoplay-policy=no-user-gesture-required',
  ],
});
const context = await browser.newContext();
const page = await context.newPage();
const problems = [];
page.on('pageerror', (e) => problems.push(e.message));

try {
  await page.goto(base);
  await page.selectOption('#engine', 'whisper');
  await page.click('#toggle');
  assert.equal(await page.getAttribute('#toggle', 'aria-pressed'), 'true');

  // Wait for a finished caption line that mentions words from the sample.
  const deadline = Date.now() + 15 * 60 * 1000;
  let line = '';
  while (Date.now() < deadline) {
    line = await page.evaluate(() => [...document.querySelectorAll('#log .line')]
      .map((p) => p.textContent).join('\n'));
    if (/country/i.test(line)) break;
    if (problems.length) break;
    await page.waitForTimeout(2000);
  }
  console.log(`status: ${await page.textContent('#status')}`);
  console.log(`transcript:\n${line}`);
  assert.deepEqual(problems, [], 'no page errors');
  assert.match(line, /country/i, 'the sample was transcribed');

  await page.click('#toggle');
  assert.equal(await page.getAttribute('#toggle', 'aria-pressed'), 'false');
  console.log('\nok - on-device Whisper transcribes a real speech sample');
} finally {
  await browser.close();
  server.close();
}
