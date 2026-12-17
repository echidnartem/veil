import assert from 'node:assert/strict';
import { on } from 'node:events';
import { WebSocket } from 'ws';

import { parseChatCommand } from '../dist/chats/chat-command.js';

const timeout = { timeout: 15_000 };
const full = Buffer.alloc(49_152, 0xac).toString('base64');

function fragment(exchangeId, transferId = 1, index = 0) {
  return {
    type: 'fragment', exchangeId, transferId, index, totalBytes: 49_153,
    iv: transferId.toString(16).padStart(24, '0') + '00000000',
    data: index === 0 ? full : 'AQ==',
  };
}

function single(exchangeId, transferId = 1) {
  return { ...fragment(exchangeId, transferId), totalBytes: 1, data: 'AQ==' };
}

function ack({ exchangeId, transferId, index }) {
  return { type: 'fragment-ack', exchangeId, transferId, index };
}

async function relay(sender, peer, command) {
  sender.send(command);
  assert.deepEqual(await peer.next(), { ...command, userId: sender.id });
}

async function confirm(sender, peer, fragment) {
  peer.send(ack(fragment));
  assert.deepEqual(await sender.next(), ack(fragment));
}

async function rejected(client, command, code) {
  client.send(command);
  assert.deepEqual(await client.next(), { type: 'error', code });
}

export async function testTransfers(t, api, alice, bob, outsider) {
  await t.test('the IV encoding matches the selected cipher and mode', () => {
    const sample = single(crypto.randomUUID());
    for (const cipher of ['rc5', 'rc6']) {
      const iv = '0'.repeat(cipher === 'rc5' ? 16 : 32);
      const parse = (mode, iv) => parseChatCommand(JSON.stringify({ ...sample, iv }), { cipher, mode });
      assert.equal(parse('ecb', null).iv, null);
      assert.equal(parse('ecb', iv), undefined);
      assert.equal(parse('ctr', iv).iv, iv);
      assert.equal(parse('ctr', null), undefined);
      assert.equal(parse('random-delta', iv), undefined);
      assert.ok(parse('random-delta', iv.slice(1) + 'f'));
    }
  });

  async function createChat(t, checkPending = false) {
    const response = await api.request(alice, 'POST', '/chats', {
      contactId: bob.id, cipher: 'rc6', mode: 'ctr',
    });
    assert.equal(response.status, 201);
    const { id } = await response.json();
    const url = new URL(`/ws/chats/${id}`, api.baseUrl);
    url.protocol = 'ws:';

    function join(actor) {
      const socket = new WebSocket(url, {
        headers: { cookie: actor.cookie }, origin: 'https://veil.example', handshakeTimeout: 4000,
      });
      t.after(() => socket.terminate());
      // Queue every event so an unexpected echo or duplicate cannot go unnoticed between assertions.
      const events = on(socket, 'message', { close: ['close'] });
      return {
        id: actor.id,
        send: (command) => socket.send(JSON.stringify(command)),
        async next() {
          const { value, done } = await events.next();
          assert.ok(!done, 'Socket closed before the expected event');
          return JSON.parse(value[0].toString());
        },
      };
    }

    const sender = join(alice);
    assert.equal((await sender.next()).exchangeId, null);
    async function connectPeer() {
      const peer = join(bob);
      const presence = await sender.next();
      assert.equal(presence.type, 'presence');
      assert.deepEqual(await peer.next(), presence);
      const { exchangeId } = presence;
      const share = (value) => ({ type: 'key-exchange', exchangeId, publicValue: value.padStart(768, '0') });
      if (checkPending) await rejected(sender, fragment(exchangeId), 'exchange_pending');
      await relay(sender, peer, share('2'));
      if (checkPending) await rejected(sender, fragment(exchangeId), 'exchange_pending');
      await relay(peer, sender, share('4'));
      return { sender, peer, exchangeId, connectPeer };
    }
    return connectPeer();
  }

  await t.test('fragments require both public values and strictly encoded fields', timeout, async (t) => {
    const { sender, peer, exchangeId } = await createChat(t, true);
    const one = single(exchangeId);
    for (const changes of [
      { userId: outsider.id }, { transferId: 0 }, { transferId: 2 ** 53 }, { index: -1 },
      { totalBytes: -1 }, { totalBytes: 2 ** 32 + 1 }, { iv: 'x'.repeat(32) }, { iv: '00' },
      { data: 'AQ' }, { data: 'AR==' }, { data: 'AQI=' }, { data: '' },
    ]) {
      await rejected(sender, { ...one, ...changes }, 'invalid_command');
    }
    await relay(sender, peer, one);
    await rejected(peer, { ...ack(one), userId: alice.id }, 'invalid_command');
    await confirm(sender, peer, one);
    const empty = { ...fragment(exchangeId, 2), totalBytes: 0, data: '' };
    await relay(sender, peer, empty);
    await confirm(sender, peer, empty);
  });

  await t.test('only the receiver can acknowledge ordered fragments and retries', timeout, async (t) => {
    const { sender, peer, exchangeId } = await createChat(t);
    const first = fragment(exchangeId);
    const last = fragment(exchangeId, 1, 1);
    await rejected(sender, last, 'unexpected_index');
    await relay(sender, peer, first);
    await rejected(sender, ack(first), 'invalid_ack');
    await rejected(sender, { ...first, data: 'AAAA' + full.slice(4) }, 'fragment_conflict');
    await relay(sender, peer, first);
    await confirm(sender, peer, first);
    sender.send(first);
    assert.deepEqual(await sender.next(), ack(first));
    await relay(sender, peer, last);
    await confirm(sender, peer, last);
    sender.send(last);
    assert.deepEqual(await sender.next(), ack(last));
    const next = single(exchangeId, 2);
    await relay(sender, peer, next);
    await confirm(sender, peer, next);
  });

  await t.test('cancellation targets one direction when both users send the same transfer ID', timeout, async (t) => {
    const { sender, peer, exchangeId } = await createChat(t);
    const first = fragment(exchangeId);
    const other = { ...first, iv: 'a'.repeat(24) + '00000000' };
    await relay(sender, peer, first);
    await relay(peer, sender, other);
    for (const direction of ['outgoing', 'incoming']) {
      sender.send({ type: 'cancel-transfer', exchangeId, transferId: 1, direction });
      const event = { type: 'transfer-cancelled', exchangeId, transferId: 1, direction, reason: 'cancelled' };
      assert.deepEqual(await sender.next(), event);
      assert.deepEqual(await peer.next(), { ...event, direction: direction === 'outgoing' ? 'incoming' : 'outgoing' });
    }
    await rejected(sender, first, 'stale_transfer');
    await rejected(peer, other, 'stale_transfer');
    const retry = single(exchangeId, 2);
    await relay(sender, peer, retry);
    await confirm(sender, peer, retry);
  });

  await t.test('a rejoin discards pending fragments and rejects old frames and acknowledgments', timeout, async (t) => {
    const { sender, peer, exchangeId, connectPeer } = await createChat(t);
    const old = fragment(exchangeId);
    await relay(sender, peer, old);
    peer.send({ type: 'leave' });
    assert.equal((await sender.next()).exchangeId, null);
    const replacement = await connectPeer();
    assert.notEqual(replacement.exchangeId, exchangeId);
    await rejected(sender, old, 'stale_exchange');
    const current = single(replacement.exchangeId);
    await relay(sender, replacement.peer, current);
    await rejected(replacement.peer, ack(old), 'stale_exchange');
    await confirm(sender, replacement.peer, current);
  });
}
