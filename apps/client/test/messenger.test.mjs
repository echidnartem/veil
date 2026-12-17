import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { chromium } from 'playwright';
import { build } from 'vite';

import { withServer } from '../../server/test/app.mjs';
import { freePort, migrate, startPostgres } from '../../server/test/postgres.mjs';
import { startRabbit } from '../../server/test/rabbitmq.mjs';

const password = 'a browser test password';
const file = {
  name: 'samples.bin', mimeType: 'application/octet-stream',
  buffer: Buffer.alloc(120_003).map((_, index) => index % 251),
};
const image = {
  name: 'pixel.png', mimeType: 'image/png',
  buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64'),
};

const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const messages = (page) => page.getByRole('log', { name: 'Messages' });
const encrypted = (page) => page.getByText('Encrypted', { exact: true });

async function open(browser, url) {
  const context = await browser.newContext({ acceptDownloads: true });
  await context.addInitScript(() => { delete window.showSaveFilePicker; });
  const page = await context.newPage();
  page.setDefaultTimeout(15_000);
  await page.goto(url);
  return page;
}

async function authenticate(page, login, action, secret = password) {
  if (action === 'Create account') await button(page, action).click();
  await page.getByLabel('Login', { exact: true }).fill(login);
  await page.getByLabel('Password', { exact: true }).fill(secret);
  await button(page, action).click();
}

async function requestContact(page, login) {
  await button(page, 'Add contact').click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Login').fill(login);
  await button(dialog, 'Send request').click();
  await dialog.waitFor({ state: 'hidden' });
}

async function join(page, peer) {
  await button(page, 'Chats').click();
  await page.getByRole('button', { name: new RegExp(`\\b${peer}\\b`, 'i') }).click();
}

async function action(page, name) {
  await button(page, 'Chat actions').click();
  await button(page, name).click();
}

async function sendText(sender, peer, text) {
  await sender.getByRole('textbox', { name: 'Message' }).fill(text);
  await button(sender, 'Send').click();
  for (const page of [sender, peer]) await messages(page).getByText(text, { exact: true }).waitFor();
}

async function attach(page, attachment) {
  await page.locator('input[type=file]').setInputFiles(attachment);
  await button(page, 'Send').click();
}

async function save(page, attachment) {
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    button(messages(page), `Save ${attachment.name}`).click(),
  ]);
  assert.equal(download.suggestedFilename(), attachment.name);
  assert.ok((await readFile(await download.path())).equals(attachment.buffer), attachment.name);
}

async function holdReceipts(peer) {
  // Hold receipts until the user cancels so even a fast local broker leaves time to click.
  await peer.evaluate(() => {
    const send = WebSocket.prototype.send;
    WebSocket.prototype.send = function (data) {
      if (JSON.parse(data).type !== 'fragment-ack') send.call(this, data);
    };
    window.resumeReceipts = () => { WebSocket.prototype.send = send; };
  });
}

async function pauseWorker(page) {
  await page.evaluate(() => {
    const post = Worker.prototype.postMessage;
    const waiting = [];
    Worker.prototype.postMessage = function (...args) { waiting.push(() => post.apply(this, args)); };
    window.resumeWorker = () => {
      Worker.prototype.postMessage = post;
      for (const run of waiting.splice(0)) run();
    };
  });
}

async function receiveAcrossRejoin(sender, peer) {
  await pauseWorker(peer);
  const texts = ['Already received', 'Queued for decryption'];
  for (const text of texts) {
    await sender.getByRole('textbox', { name: 'Message' }).fill(text);
    await button(sender, 'Send').click();
    await messages(sender).getByText(text, { exact: true }).waitFor();
  }
  await holdReceipts(peer);
  await attach(sender, file);
  await button(peer, 'Cancel receiving').waitFor();
  assert.ok(await button(peer, 'Cancel decrypting').isVisible());
  await button(peer, 'Cancel receiving').click();
  await button(sender, 'Cancel sending').waitFor({ state: 'hidden' });
  await peer.evaluate(() => window.resumeReceipts());
  await action(sender, 'Leave chat');
  await peer.getByText('Waiting for peer').waitFor();
  assert.ok(await button(peer, 'Cancel decrypting').isVisible());

  await join(sender, 'bob');
  await Promise.all([encrypted(sender).waitFor(), encrypted(peer).waitFor()]);
  await peer.evaluate(() => window.resumeWorker());
  for (const text of texts) await messages(peer).getByText(text, { exact: true }).waitFor();
}

async function rejectDisconnect(creator, peer) {
  // Simulate the server rejecting a command that belongs to the previous exchange.
  await creator.evaluate(() => {
    const send = WebSocket.prototype.send;
    WebSocket.prototype.send = function (data) {
      if (JSON.parse(data).type !== 'disconnect') return send.call(this, data);
      WebSocket.prototype.send = send;
      this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ type: 'error', code: 'stale_exchange' }) }));
    };
  });
  await action(creator, 'Disconnect both');
  await action(peer, 'Leave chat');
  await creator.getByText('Waiting for peer').waitFor();
  await join(peer, 'alice');
  await Promise.all([encrypted(creator).waitFor(), encrypted(peer).waitFor()]);
  await sendText(creator, peer, 'Still connected after a rejected disconnect');
}

async function cancelAndRetry(sender, peer) {
  await pauseWorker(sender);
  await attach(sender, file);
  await button(sender, 'Cancel encrypting').click();
  await sender.evaluate(() => window.resumeWorker());
  for (const [page, stage] of [[sender, 'sending'], [peer, 'receiving']]) {
    await holdReceipts(peer);
    await button(sender, 'Send').click();
    await button(peer, 'Cancel receiving').waitFor();
    await button(page, 'Cancel ' + stage).click();
    await button(peer, 'Cancel receiving').waitFor({ state: 'hidden' });
    await button(sender, 'Cancel sending').waitFor({ state: 'hidden' });
    await peer.evaluate(() => window.resumeReceipts());
    assert.equal(await button(messages(peer), `Save ${file.name}`).count(), 0);
  }
  await button(sender, 'Send').click();
  await save(peer, file);
}

async function retryWithoutReceipt(sender, peer, text) {
  // The peer has already decrypted this one-fragment message when the sender retries.
  await holdReceipts(peer);
  await sender.getByRole('textbox', { name: 'Message' }).fill(text);
  await button(sender, 'Send').click();
  await messages(peer).getByText(text, { exact: true }).waitFor();
  await button(sender, 'Cancel sending').click();
  await peer.evaluate(() => window.resumeReceipts());
  await button(sender, 'Send').click();
  await messages(sender).getByText(text, { exact: true }).waitFor();
}

async function saveWithPicker(page, attachment) {
  // A native dialog cannot be operated in headless Chromium. Exercise its writable stream.
  await page.evaluate(() => {
    window.showSaveFilePicker = async function ({ suggestedName }) {
      const parts = [];
      return {
        createWritable: () => new WritableStream({
          write(chunk) { parts.push(chunk); },
          async close() {
            window.saved = { name: suggestedName, bytes: [...new Uint8Array(await new Blob(parts).arrayBuffer())] };
          },
        }),
      };
    };
  });
  await button(messages(page), `Save ${attachment.name}`).click();
  await page.waitForFunction(() => !!window.saved);
  const saved = await page.evaluate(() => window.saved);
  assert.equal(saved.name, attachment.name);
  assert.deepEqual(Buffer.from(saved.bytes), attachment.buffer);
}

async function recoverSession(page, url) {
  await authenticate(page, 'carol', 'Create account');
  await button(page, 'Contacts').waitFor();
  // Rotate the session but leave the browser with the cookie from before rotation.
  const previous = await page.context().cookies(url);
  const login = await page.request.post(url + '/auth/login', { data: { login: 'carol', password } });
  assert.equal(login.status(), 200);
  await page.context().addCookies(previous);
  await page.reload();
  await authenticate(page, 'carol', 'Sign in');
  await button(page, 'Clear session and sign in').click();
  await button(page, 'Contacts').waitFor();

  // Another tab may restore the cookie while the recovery prompt is visible.
  const active = await page.context().cookies(url);
  await page.context().addCookies(previous);
  await page.reload();
  await authenticate(page, 'carol', 'Sign in');
  const recover = button(page, 'Clear session and sign in');
  await recover.waitFor();
  await page.context().addCookies(active);
  await recover.click();
  await button(page, 'Contacts').waitFor();
  const current = await page.context().cookies(url);
  assert.ok(current[0].value === active[0].value, 'recovery must preserve the active session');
}

async function createAfterRefresh(page, alice, bob) {
  await button(page, 'Contacts').click();
  await requestContact(page, 'alice');
  await requestContact(page, 'bob');
  for (const contact of [alice, bob]) await button(contact, 'Accept').click();
  await button(page, 'Remove bob').waitFor();
  await button(page.locator('.person').filter({ hasText: 'alice' }), 'Start chat').click();
  const dialog = page.getByRole('dialog');
  const contact = dialog.locator('select[name=contactId]');
  assert.equal(await contact.locator('option:checked').innerText(), 'alice');
  await button(alice, 'Remove carol').click();
  await button(alice.getByRole('dialog'), 'Remove contact').click();
  await contact.getByText('alice', { exact: true }).waitFor({ state: 'detached' });
  assert.equal(await contact.inputValue(), '');
  assert.ok(await button(dialog, 'Create chat').isDisabled());
  await contact.selectOption({ label: 'bob' });

  // The request finishes after a different dialog has opened.
  const resume = Promise.withResolvers();
  await page.route('**/chats', async (route) => {
    if (route.request().method() === 'POST') await resume.promise;
    await route.continue();
  });
  const created = page.waitForResponse((r) => r.url().endsWith('/chats') && r.request().method() === 'POST');
  try {
    await button(dialog, 'Create chat').click();
    await button(dialog, 'Cancel').click();
    await button(page, 'Add contact').click();
    await dialog.getByLabel('Login').fill('draft');
  } finally {
    resume.resolve();
  }
  assert.equal((await created).status(), 201);
  await page.getByText('Select a conversation').waitFor();
  assert.equal(await dialog.getByLabel('Login').inputValue(), 'draft');
  assert.equal(await button(page, 'Chat actions').count(), 0);
  await button(dialog, 'Cancel').click();
  await page.unroute('**/chats');
}

async function checkHistoryPosition(page, url) {
  const [chat] = await (await page.request.get(url + '/chats')).json();
  await join(page, 'bob');
  await messages(page).getByText('No messages yet').waitFor();
  // Put an image just beyond the first page of local history.
  await page.evaluate(async ({ id, creatorId, contactId }) => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 300;
    const file = new File([await new Promise((done) => canvas.toBlob(done))], 'history.png', { type: 'image/png' });
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open('veil-history');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const tx = db.transaction('messages', 'readwrite');
    const store = tx.objectStore('messages');
    for (let i = 0; i <= 40; i++) {
      store.add({
        accountId: creatorId, chatId: id, senderId: contactId, createdAt: 1700000000000 + i, id: crypto.randomUUID(),
        ...(i ? { kind: 'text', text: 'Earlier message ' + i } : { kind: 'file', file }),
      });
    }
    await new Promise((resolve, reject) => {
      tx.oncomplete = resolve;
      tx.onabort = () => reject(tx.error);
    });
    db.close();
  }, chat);
  await page.reload();
  const older = button(page, 'Load earlier messages');
  await older.waitFor();
  await messages(page).evaluate((list) => { list.scrollTop = 0; });
  const anchor = messages(page).getByText('Earlier message 1', { exact: true });
  const before = (await anchor.boundingBox()).y;
  await older.click();
  await messages(page).getByRole('img', { name: 'history.png' }).evaluate((image) => image.decode());
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  assert.ok(Math.abs((await anchor.boundingBox()).y - before) < 2);
}

test('messenger UI', async (t) => {
  const staticDir = resolve('dist/messenger-test');
  await build({ logLevel: 'warn', build: { outDir: staticDir } });
  const postgres = await startPostgres(t);
  const broker = await startRabbit(t);
  const port = await freePort();
  const original = process.env;
  t.after(() => { process.env = original; });
  process.env = {
    ...original, HOST: '127.0.0.1', WEB_ORIGIN: `http://127.0.0.1:${port}`, DATABASE_URL: postgres.url,
    RABBITMQ_URL: broker,
  };
  migrate();
  const browser = await chromium.launch({
    channel: existsSync(chromium.executablePath()) ? undefined : 'chrome',
  });
  t.after(() => browser.close());
  await withServer(async (url) => {
    const [alice, bob] = await Promise.all([open(browser, url), open(browser, url)]);
    await authenticate(alice, 'alice', 'Create account');
    await button(alice, 'Contacts').click();
    await authenticate(bob, 'alice', 'Sign in', 'an incorrect password');
    await bob.getByRole('alert').waitFor();
    await authenticate(bob, 'bob', 'Create account');
    await button(bob, 'Contacts').click();

    await requestContact(alice, 'bob');
    await button(bob, 'Reject').click();
    await button(bob, 'Reject').waitFor({ state: 'hidden' });
    await requestContact(alice, 'bob');
    await button(bob, 'Accept').click();
    await button(alice, 'Start chat').click();
    const settings = alice.getByRole('dialog');
    assert.equal(await settings.getByLabel('Cipher').inputValue(), 'rc6');
    assert.equal(await settings.getByLabel('Mode').inputValue(), 'ctr');
    await settings.getByLabel('Mode').selectOption('cbc');
    await settings.getByLabel('Padding').selectOption('zeros');
    await settings.getByLabel('Mode').selectOption('ctr');
    assert.equal(await settings.getByLabel('Padding').count(), 0);
    await button(settings, 'Create chat').click();
    await alice.getByText('Waiting for peer').waitFor();
    await alice.getByRole('textbox', { name: 'Message' }).fill('Waiting for the key');
    assert.ok(await button(alice, 'Send').isDisabled());
    await join(bob, 'alice');
    await Promise.all([encrypted(alice).waitFor(), encrypted(bob).waitFor()]);

    await t.test('receiving and decryption are independent across a key change', () => receiveAcrossRejoin(alice, bob));
    await t.test('a rejected disconnect keeps the chat usable', () => rejectDisconnect(alice, bob));

    const sent = 'Are you getting this?';
    const reply = 'Yes, loud and clear.';
    await pauseWorker(bob);
    await alice.getByRole('textbox', { name: 'Message' }).fill('Cancel decryption');
    await button(alice, 'Send').click();
    await button(bob, 'Cancel decrypting').click();
    await button(bob, 'Cancel decrypting').waitFor({ state: 'hidden' });
    await bob.evaluate(() => window.resumeWorker());
    await retryWithoutReceipt(alice, bob, sent);
    await sendText(bob, alice, reply);
    await cancelAndRetry(alice, bob);
    await attach(bob, image);
    await messages(alice).getByRole('img', { name: image.name }).evaluate((img) => img.decode());
    await save(alice, image);
    await saveWithPicker(alice, image);

    await bob.reload();
    await encrypted(bob).waitFor();
    await save(bob, file);
    await save(bob, image);
    assert.equal(await messages(bob).getByText('Cancel decryption').count(), 0);
    for (const text of [sent, reply]) {
      assert.equal(await messages(bob).getByText(text, { exact: true }).count(), 1);
    }
    await button(bob, 'Chat actions').click();
    assert.equal(await button(bob, 'Disconnect peer').count(), 0);
    await button(bob, 'Leave chat').click();
    await encrypted(alice).waitFor({ state: 'hidden' });
    await join(bob, 'alice');
    await Promise.all([encrypted(alice).waitFor(), encrypted(bob).waitFor()]);
    await action(alice, 'Disconnect peer');
    await alice.getByText('Waiting for peer').waitFor();
    await button(bob, 'Chat actions').waitFor({ state: 'hidden' });
    await join(bob, 'alice');
    await Promise.all([encrypted(alice).waitFor(), encrypted(bob).waitFor()]);
    await action(alice, 'Disconnect both');
    for (const page of [alice, bob]) await button(page, 'Chat actions').waitFor({ state: 'hidden' });

    // Swap accounts without clearing either browser's IndexedDB.
    for (const page of [alice, bob]) {
      await button(page, 'Sign out').click();
      await button(page, 'Sign in').waitFor();
    }
    await authenticate(alice, 'bob', 'Sign in');
    await authenticate(bob, 'alice', 'Sign in');
    await Promise.all([join(alice, 'alice'), join(bob, 'bob')]);
    await Promise.all([encrypted(alice).waitFor(), encrypted(bob).waitFor()]);
    await sendText(bob, alice, 'Back on another device.');
    for (const page of [alice, bob]) {
      assert.equal(await messages(page).getByText(sent, { exact: true }).count(), 0);
      assert.equal(await messages(page).getByRole('button', { name: /^Save / }).count(), 0);
    }

    await action(bob, 'Close chat');
    await button(bob.getByRole('dialog'), 'Close chat').click();
    for (const page of [alice, bob]) await button(page, 'Chat actions').waitFor({ state: 'hidden' });
    await button(bob, 'Contacts').click();
    await button(bob, 'Remove bob').click();
    await button(bob.getByRole('dialog'), 'Remove contact').click();
    await button(alice, 'Contacts').click();
    for (const page of [alice, bob]) await page.getByText('No contacts yet').waitFor();

    const carol = await open(browser, url);
    await t.test('login can recover a stale cookie and preserves a restored session', () => recoverSession(carol, url));
    // The first two browser contexts still have their accounts swapped.
    await t.test('contact changes and late responses preserve the active dialog', () => createAfterRefresh(carol, bob, alice));
    await t.test('loading earlier images preserves the reading position', () => checkHistoryPosition(carol, url));
  }, { port, staticDir });
});
