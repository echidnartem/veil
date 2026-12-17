import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { chromium } from 'playwright';
import { build, preview } from 'vite';

let server;
let browser;
let page;

before(async () => {
  const config = {
    configFile: false,
    logLevel: 'warn',
    build: {
      outDir: 'dist/browser-test',
      rolldownOptions: { input: 'test/file-crypto.html' },
    },
  };
  await build(config);
  server = await preview({ ...config, preview: { host: '127.0.0.1', port: 0 } });
  browser = await chromium.launch({
    channel: existsSync(chromium.executablePath()) ? undefined : 'chrome',
  });
  page = await browser.newPage();
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'hardwareConcurrency', { value: 4 });
  });
  await page.goto(new URL('test/file-crypto.html', server.resolvedUrls.local[0]).href);
});

after(async () => {
  await browser?.close();
  await server?.close();
});

test('encrypted message frames preserve Unicode text and binary attachments across both ciphers and all modes', async () => {
  await page.evaluate(() => window.fileTests.testMessageFrames());
});

test('CTR nonces and Random Delta steps stay distinct across messages and directions', async () => {
  await page.evaluate(() => window.fileTests.testDirectionSeparation());
});

test('message frames enforce byte limits and reject malformed headers, lengths and UTF-8', async () => {
  await page.evaluate(() => window.fileTests.testFrameValidation());
});

test('worker results match whole payloads across block and file chunk boundaries', async () => {
  await page.evaluate(() => window.fileTests.testCompatibility());
});

test('large files round trip with multiple workers and a responsive main thread', async () => {
  let started = 0;
  const count = () => { started++; };
  page.on('worker', count);
  await page.evaluate(() => window.fileTests.testLargeFile());
  page.off('worker', count);
  assert.equal(started, 8);
});

test('invalid input and cancellation abort the destination', async () => {
  await page.evaluate(() => window.fileTests.testErrors());
});

test('cancellation interrupts a pending write', { timeout: 5000 }, async () => {
  await page.evaluate(() => window.fileTests.testPendingWriteCancellation());
});
