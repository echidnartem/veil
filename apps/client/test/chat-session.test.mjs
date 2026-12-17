import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { chromium } from 'playwright';
import { build } from 'vite';

import { withServer } from '../../server/test/app.mjs';
import { freePort, migrate, startPostgres } from '../../server/test/postgres.mjs';
import { startRabbit } from '../../server/test/rabbitmq.mjs';

async function post(page, path, data) {
  const response = await page.request.post(new URL(path, page.url()).href, { data });
  assert.ok(response.ok(), `${path} returned ${response.status()}`);
  if (response.status() !== 204) return response.json();
}

async function register(browser, url, login) {
  const page = await browser.newPage();
  page.setDefaultTimeout(8000);
  await page.goto(new URL('/test/chat-session.html', url).href);
  const credentials = { login, password: 'a browser test password' };
  await post(page, '/auth/register', credentials);
  const { id } = await post(page, '/auth/login', credentials);
  const frames = [];
  page.on('websocket', (socket) => {
    socket.on('framesent', ({ payload }) => frames.push(JSON.parse(payload)));
  });
  return {
    page, id, login, frames,
    join: (chat) => page.evaluate(([chat, id]) => window.joinChat(chat, id), [chat, id]),
    async proof() {
      const result = await page.waitForFunction(() => window.session.proof);
      return result.jsonValue();
    },
    async cleared() {
      await page.waitForFunction(() => window.session.cleared && !window.session.proof);
    },
  };
}

async function verifyExchange(alice, bob) {
  const [a, b] = await Promise.all([alice.proof(), bob.proof()]);
  assert.deepEqual(a, b);
  for (const client of [alice, bob]) {
    assert.equal(client.frames.length, 1);
    const [frame] = client.frames;
    assert.deepEqual(Object.keys(frame).sort(), ['exchangeId', 'publicValue', 'type']);
    assert.equal(frame.type, 'key-exchange');
    assert.match(frame.publicValue, /^[0-9a-f]{768}$/);
  }
  assert.equal(alice.frames[0].exchangeId, bob.frames[0].exchangeId);
  assert.notEqual(alice.frames[0].publicValue, bob.frames[0].publicValue);
  alice.frames.length = bob.frames.length = 0;
  return a;
}

async function delayKey(page) {
  await page.evaluate(() => {
    window.releaseKey = undefined;
    const derive = crypto.subtle.deriveBits.bind(crypto.subtle);
    crypto.subtle.deriveBits = async (...args) => {
      crypto.subtle.deriveBits = derive;
      const bits = await derive(...args);
      window.lateKey = new Uint8Array(bits);
      await new Promise((resolve) => { window.releaseKey = resolve; });
      return bits;
    };
  });
}

test('two independent browsers agree on fresh chat keys through the real gateway', async (t) => {
  const staticDir = resolve('dist/session-test');
  await build({
    configFile: false, logLevel: 'warn',
    build: { outDir: staticDir, rolldownOptions: { input: 'test/chat-session.html' } },
  });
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
    const alice = await register(browser, url, 'alice');
    const bob = await register(browser, url, 'bob');
    const request = await post(alice.page, '/contacts/requests', { login: bob.login });
    await post(bob.page, `/contacts/requests/${request.id}/accept`);

    for (const cipher of ['rc5', 'rc6']) {
      const chat = await post(alice.page, '/chats', { contactId: bob.id, cipher, mode: 'ctr' });
      await alice.join(chat);
      await bob.join(chat);
      const first = await verifyExchange(alice, bob);
      await bob.page.evaluate(() => window.session.socket.close());
      await Promise.all([alice.cleared(), bob.cleared()]);
      await bob.join(chat);
      const second = await verifyExchange(alice, bob);
      assert.notDeepEqual(second, first);
      await post(alice.page, `/chats/${chat.id}/close`);
      await Promise.all([alice.cleared(), bob.cleared()]);
    }

    await t.test('a late HKDF result cannot replace a new session key', async () => {
      const chat = await post(alice.page, '/chats', { contactId: bob.id, cipher: 'rc5', mode: 'cbc', padding: 'pkcs7' });
      await delayKey(alice.page);
      await alice.join(chat);
      await bob.join(chat);
      await alice.page.waitForFunction(() => window.releaseKey !== undefined);
      await bob.proof();
      await bob.page.evaluate(() => window.session.socket.close());
      await Promise.all([alice.cleared(), bob.cleared()]);
      alice.frames.length = bob.frames.length = 0;
      await bob.join(chat);
      const current = await verifyExchange(alice, bob);
      await alice.page.evaluate(() => window.releaseKey());
      await alice.page.waitForFunction(() => window.lateKey.every((byte) => byte === 0));
      assert.deepEqual(await alice.proof(), current);
      await post(alice.page, `/chats/${chat.id}/close`);
      await Promise.all([alice.cleared(), bob.cleared()]);
    });

    await t.test('a lost receipt triggers a retry without duplicating ciphertext at the receiver', async () => {
      const chat = await post(alice.page, '/chats', { contactId: bob.id, cipher: 'rc6', mode: 'ctr' });
      await alice.join(chat);
      await bob.join(chat);
      await verifyExchange(alice, bob);
      await bob.page.evaluate(() => {
        const { socket } = window.session;
        const send = socket.send.bind(socket);
        socket.send = (text) => {
          if (JSON.parse(text).type !== 'fragment-ack') return send(text);
          socket.send = send;
        };
      });
      const progress = await alice.page.evaluate(() => window.session.send(100_000));
      assert.deepEqual(progress, [49_152, 98_304, 100_000]);
      assert.deepEqual(alice.frames.map((frame) => frame.index), [0, 0, 1, 2]);
      assert.deepEqual(alice.frames[0], alice.frames[1]);
      assert.notEqual(alice.frames[0].data.slice(0, 8), 'AAECAwQF');
      await bob.page.waitForFunction(() => window.session.received.length === 1);
      assert.deepEqual(await bob.page.evaluate(() => window.session.received), [100_000]);
      assert.deepEqual(await bob.page.evaluate(() => window.session.progress), progress);
      await post(alice.page, `/chats/${chat.id}/close`);
      await Promise.all([alice.cleared(), bob.cleared()]);
      alice.frames.length = bob.frames.length = 0;
    });

    await t.test('either client can cancel and a new exchange discards partial transfers', async () => {
      const chat = await post(alice.page, '/chats', { contactId: bob.id, cipher: 'rc5', mode: 'ctr' });
      await alice.join(chat);
      await bob.join(chat);
      await verifyExchange(alice, bob);
      assert.equal(await alice.page.evaluate(() => window.session.send(100_000, true)), 'AbortError');
      for (const action of ['cancel', 'disconnect']) {
        await bob.page.evaluate((value) => { window.session.interrupt = value; }, action);
        assert.equal(await alice.page.evaluate(() => window.session.send(100_000)), 'AbortError');
        assert.deepEqual(await bob.page.evaluate(() => window.session.received), []);
      }
      await Promise.all([alice.cleared(), bob.cleared()]);
      alice.frames.length = bob.frames.length = 0;
      await bob.join(chat);
      await verifyExchange(alice, bob);
      assert.deepEqual(await alice.page.evaluate(() => window.session.send(49_153)), [49_152, 49_153]);
      await bob.page.waitForFunction(() => window.session.received.length === 1);
      assert.deepEqual(await bob.page.evaluate(() => window.session.received), [49_153]);
      await post(alice.page, `/chats/${chat.id}/close`);
      await Promise.all([alice.cleared(), bob.cleared()]);
    });

    await t.test('the first fragment waits for the receiving client to derive its key', async () => {
      const chat = await post(alice.page, '/chats', { contactId: bob.id, cipher: 'rc6', mode: 'ctr' });
      await delayKey(bob.page);
      await alice.join(chat);
      await bob.join(chat);
      await alice.proof();
      await bob.page.waitForFunction(() => window.releaseKey !== undefined);
      bob.frames.length = 0;
      await bob.page.evaluate(() => {
        window.session.arrivals = 0;
        window.session.socket.addEventListener('message', ({ data }) => {
          if (JSON.parse(data).type === 'fragment') window.session.arrivals++;
        });
      });
      await alice.page.evaluate(() => { window.sending = window.session.send(3); });
      await bob.page.waitForFunction(() => window.session.arrivals === 1);
      await bob.page.evaluate(() => window.session.cancelIncoming());
      assert.equal(await alice.page.evaluate(() => window.sending), 'AbortError');

      await alice.page.evaluate(() => { window.sending = window.session.send(7); });
      await bob.page.waitForFunction(() => window.session.arrivals === 2);
      assert.deepEqual(await bob.page.evaluate(() => window.session.progress), []);
      assert.ok(!bob.frames.some((frame) => frame.type === 'fragment-ack'));
      await bob.page.evaluate(() => window.releaseKey());
      assert.deepEqual(await alice.page.evaluate(() => window.sending), [7]);
      await bob.page.waitForFunction(() => window.session.received.length === 1);
      assert.deepEqual(await bob.page.evaluate(() => window.session.received), [7]);
      await post(alice.page, `/chats/${chat.id}/close`);
    });

    await t.test('aborting from final progress cannot cancel an acknowledged transfer', async () => {
      const chat = await post(alice.page, '/chats', { contactId: bob.id, cipher: 'rc5', mode: 'ctr' });
      await alice.join(chat);
      await bob.join(chat);
      await Promise.all([alice.proof(), bob.proof()]);
      alice.frames.length = 0;
      assert.deepEqual(await alice.page.evaluate(() => window.session.send(1, true)), [1]);
      await bob.page.waitForFunction(() => window.session.received.length === 1);
      assert.deepEqual(await bob.page.evaluate(() => window.session.received), [1]);
      assert.deepEqual(alice.frames.map((frame) => frame.type), ['fragment']);
      await post(alice.page, `/chats/${chat.id}/close`);
    });

    await t.test('send distinguishes cancellation, timeout and unavailable delivery', async () => {
      const chat = await post(alice.page, '/chats', { contactId: bob.id, cipher: 'rc5', mode: 'ctr' });
      await alice.join(chat);
      await bob.join(chat);
      await Promise.all([alice.proof(), bob.proof()]);
      const errors = await alice.page.evaluate(async () => {
        const { socket, send } = window.session;
        const errors = [];
        for (const reason of ['cancelled', 'timeout', 'unavailable']) {
          socket.send = (text) => {
            const { exchangeId, transferId } = JSON.parse(text);
            const event = { type: 'transfer-cancelled', direction: 'outgoing', exchangeId, transferId, reason };
            socket.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(event) }));
          };
          errors.push(await send(1));
        }
        return errors;
      });
      assert.deepEqual(errors, ['AbortError', 'TimeoutError', 'NetworkError']);
      await post(alice.page, `/chats/${chat.id}/close`);
    });

    // The relay can check the encoding, but the receiving client must check subgroup membership.
    const chat = await post(alice.page, '/chats', { contactId: bob.id, cipher: 'rc6', mode: 'ctr' });
    await alice.join(chat);
    await bob.page.evaluate((id) => {
      const socket = new WebSocket(`/ws/chats/${id}`);
      socket.onmessage = ({ data }) => {
        const { type, exchangeId } = JSON.parse(data);
        if (type === 'presence' && exchangeId) {
          socket.send(JSON.stringify({ type: 'key-exchange', exchangeId, publicValue: '5'.padStart(768, '0') }));
        }
      };
    }, chat.id);
    await alice.page.waitForFunction(() => window.session.closeCode === 4004);
    assert.equal(await alice.page.evaluate(() => window.session.proof), null);
    await post(bob.page, `/chats/${chat.id}/close`);
  }, { port, staticDir });
});
