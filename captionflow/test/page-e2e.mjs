// Browser test for the CaptionFlow page. Run: node captionflow/test/page-e2e.mjs
// Headless Chrome has no microphone or speech service, so a fake SpeechRecognition
// is injected. The test fires results, session ends and errors by hand.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { dirname, extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css' };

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

const FAKE_SR = `
  class FakeSpeechRecognition {
    constructor() {
      this.continuous = false; this.interimResults = false; this.lang = ''; this.maxAlternatives = 1;
      this.started = false; this.onresult = null; this.onend = null; this.onerror = null;
      window.__sr.push(this);
    }
    start() {
      if (this.started) throw new DOMException('already started', 'InvalidStateError');
      this.started = true;
      window.__starts += 1;
    }
    stop() { this.started = false; }
    abort() { this.started = false; }
  }
  window.__sr = [];
  window.__starts = 0;
  window.SpeechRecognition = FakeSpeechRecognition;
  window.webkitSpeechRecognition = FakeSpeechRecognition;
`;

// Uses CHROME_PATH if set, else the bundled Playwright Chromium.
const executablePath = process.env.CHROME_PATH || undefined;
const browser = await chromium.launch({ headless: true, executablePath });
const results = [];
async function scenario(name, fn) {
  const context = await browser.newContext({ acceptDownloads: true });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  try {
    await fn(page);
    assert.deepEqual(errors, [], 'no page errors');
    results.push(`ok - ${name}`);
  } catch (err) {
    results.push(`FAIL - ${name}\n    ${String(err.message).split('\n').join('\n    ')}`);
    process.exitCode = 1;
  } finally {
    await context.close();
  }
}

// Helpers that run inside the page.
const srCount = (page) => page.evaluate(() => window.__sr.length);
const lastStarted = (page) => page.evaluate(() => window.__sr.at(-1).started);
const lastLang = (page) => page.evaluate(() => window.__sr.at(-1).lang);
// The page restarts the same recognizer with start(), so count start() calls.
const startCount = (page) => page.evaluate(() => window.__starts);
const waitForRestart = (page, before) =>
  page.waitForFunction((n) => window.__starts > n, before, { timeout: 3000 });
const fire = (page, transcript, isFinal, resultIndex = 0) =>
  page.evaluate(
    ({ transcript, isFinal, resultIndex }) => {
      const r = [{ transcript, confidence: isFinal ? 0.9 : 0 }];
      r.isFinal = isFinal;
      const results = [];
      // Keep earlier results in place so resultIndex works as in a real session.
      for (let i = 0; i < resultIndex; i += 1) results.push(window.__results[i]);
      results.push(r);
      window.__results = results;
      window.__sr.at(-1).onresult({ resultIndex, results });
    },
    { transcript, isFinal, resultIndex },
  );
const endSession = (page) => page.evaluate(() => { const s = window.__sr.at(-1); s.started = false; s.onend(); });
const fatal = (page, error) => page.evaluate((error) => window.__sr.at(-1).onerror({ error }), error);

async function open(page, { fake = true } = {}) {
  if (fake) await page.addInitScript(FAKE_SR);
  await page.goto(base);
}

await scenario('start sets the button state and starts a session in the chosen language', async (page) => {
  await open(page);
  await page.selectOption('#lang', 'fr-FR');
  await page.click('#toggle');
  assert.equal(await page.getAttribute('#toggle', 'aria-pressed'), 'true');
  assert.equal(await page.textContent('#toggle'), 'Stop captions');
  assert.equal(await lastStarted(page), true);
  assert.equal(await lastLang(page), 'fr-FR');
  assert.match(await page.textContent('#status'), /Listening/);
});

await scenario('interim text is shown, then the final sentence becomes a timed line', async (page) => {
  await open(page);
  await page.click('#toggle');
  await fire(page, 'hello wo', false);
  assert.equal(await page.textContent('#interim'), 'hello wo');
  await fire(page, 'hello world', true);
  assert.equal(await page.textContent('#interim'), '');
  const line = await page.textContent('#log .line');
  assert.match(line, /^\d{2}:\d{2}:\d{2}hello world$/);
  assert.equal(await page.getAttribute('#log .line time', 'datetime') !== null, true);
});

await scenario('a session ended by the browser is restarted while captions are on', async (page) => {
  await open(page);
  await page.click('#toggle');
  const before = await startCount(page);
  await endSession(page);
  await waitForRestart(page, before);
  assert.equal(await startCount(page), before + 1);
  assert.equal(await lastStarted(page), true);
});

await scenario('a fatal error (microphone blocked) stops without restarting', async (page) => {
  await open(page);
  await page.click('#toggle');
  const before = await startCount(page);
  await fatal(page, 'not-allowed');
  await endSession(page);
  await page.waitForTimeout(500);
  assert.equal(await startCount(page), before, 'no restart');
  assert.equal(await page.getAttribute('#toggle', 'aria-pressed'), 'false');
  assert.match(await page.textContent('#status'), /Microphone access was blocked/);
});

await scenario('five sessions that end before any speech stop with a message', async (page) => {
  await open(page);
  await page.click('#toggle');
  for (let i = 0; i < 5; i += 1) {
    const before = await startCount(page);
    await endSession(page);
    if (i < 4) await waitForRestart(page, before);
  }
  await page.waitForTimeout(400);
  assert.equal(await page.getAttribute('#toggle', 'aria-pressed'), 'false');
  assert.match(await page.textContent('#status'), /keeps ending the session/);
});

await scenario('changing language while running starts a new recognizer in that language', async (page) => {
  await open(page);
  await page.click('#toggle');
  const before = await srCount(page);
  await page.selectOption('#lang', 'de-DE');
  await page.waitForFunction((n) => window.__sr.length > n, before);
  assert.equal(await lastLang(page), 'de-DE');
  assert.equal(await lastStarted(page), true);
});

await scenario('stop ends captions and keeps the transcript for a new start', async (page) => {
  await open(page);
  await page.click('#toggle');
  await fire(page, 'first part', true);
  await page.click('#toggle');
  assert.equal(await page.getAttribute('#toggle', 'aria-pressed'), 'false');
  await page.click('#toggle');
  await fire(page, 'second part', true, 1);
  assert.equal(await page.locator('#log .line').count(), 2);
});

await scenario('download saves the transcript as a timestamped .txt file', async (page) => {
  await open(page);
  await page.click('#toggle');
  await fire(page, 'pass the salt', true);
  const [download] = await Promise.all([page.waitForEvent('download'), page.click('#download')]);
  assert.match(download.suggestedFilename(), /^captionflow-\d{4}-\d{2}-\d{2}-\d{4}\.txt$/);
  const path = await download.path();
  const text = await (await import('node:fs/promises')).readFile(path, 'utf8');
  assert.match(text, /^\[\d{2}:\d{2}:\d{2}\] pass the salt\n$/);
});

await scenario('clear asks first and keeps the transcript when cancelled', async (page) => {
  await open(page);
  await page.click('#toggle');
  await fire(page, 'keep me', true);
  page.once('dialog', (d) => d.dismiss());
  await page.click('#clear');
  assert.equal(await page.locator('#log .line').count(), 1);
  page.once('dialog', (d) => d.accept());
  await page.click('#clear');
  assert.equal(await page.locator('#log .line').count(), 0);
  assert.equal(await page.isVisible('#empty'), true);
});

await scenario('text size buttons change the size and disable at the limits', async (page) => {
  await open(page);
  const size = () => page.evaluate(() => getComputedStyle(document.getElementById('caption')).fontSize);
  const before = await size();
  await page.click('#bigger');
  assert.notEqual(await size(), before);
  for (let i = 0; i < 10; i += 1) await page.click('#bigger', { force: true });
  assert.equal(await page.isDisabled('#bigger'), true);
  for (let i = 0; i < 10; i += 1) await page.click('#smaller', { force: true });
  assert.equal(await page.isDisabled('#smaller'), true);
});

await scenario('without speech recognition the page says so and the start button is off', async (page) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, 'SpeechRecognition', { value: undefined });
    Object.defineProperty(window, 'webkitSpeechRecognition', { value: undefined });
  });
  await page.goto(base);
  assert.equal(await page.isVisible('#unsupported'), true);
  assert.equal(await page.isDisabled('#toggle'), true);
});

await browser.close();
server.close();
console.log(results.join('\n'));
console.log(`\n${results.filter((r) => r.startsWith('ok')).length}/${results.length} browser checks passed`);
