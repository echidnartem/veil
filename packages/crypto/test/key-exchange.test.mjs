import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';

import { createBlockCipher, createKeyExchange } from '@veil/crypto';

const chat = {
  chatId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  creatorId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
  contactId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
  exchangeId: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
  cipher: 'rc6', mode: 'ctr', padding: null,
};
const alice = { ...chat, userId: chat.creatorId };
const bob = { ...chat, userId: chat.contactId };
const hex = (value) => value.toString(16).padStart(768, '0');
const fingerprint = (value) => createHash('sha256').update(value, 'hex').digest('hex');

// Independent Python pow / HMAC-SHA256 vectors for the RFC 7919 A.2 prime.
// Only the random source is mocked. The public API never accepts a private exponent.
function fixedExponents(t) {
  let first = 0x80;
  t.mock.method(crypto, 'getRandomValues', (bytes) => {
    assert.equal(bytes.length, 40);
    bytes[0] = first;
    first = first === 0x80 ? 0xc0 : 0x80;
    for (let i = 1; i < bytes.length; i++) bytes[i] = i;
    return bytes;
  });
}

for (const [cipher, expected] of [
  ['rc5', '2328fcc76fe8ea0985571b9117cfb737'],
  ['rc6', '8db83213c2d241877aff19b11e4046d6'],
]) {
  test(`ffdhe3072 and HKDF match the ${cipher} reference vector on both clients`, async (t) => {
    fixedExponents(t);
    const a = createKeyExchange();
    const b = createKeyExchange();
    assert.equal(fingerprint(a.publicValue), '01f764e8e23e793f993d680cf9869de2410a131a04c9cc5c9f9e5e8c9932efc9');
    assert.equal(fingerprint(b.publicValue), '9aee7f4b906287b04d5b5fc341ac3758834b3f4e84a39d7ff77cfbdaf032df11');
    const key = await a.deriveKey(b.publicValue, { ...alice, cipher });
    const peerKey = await b.deriveKey(a.publicValue, { ...bob, cipher });
    assert.equal(Buffer.from(key).toString('hex'), expected);
    assert.deepEqual(key, peerKey);
    const sender = createBlockCipher(cipher, key);
    const receiver = createBlockCipher(cipher, peerKey);
    const block = new Uint8Array(sender.blockSize).fill(42);
    assert.deepEqual(receiver.decryptBlock(sender.encryptBlock(block)), block);
  });
}

test('new exchanges expose only a fresh public value and consume the secret once', async () => {
  const a = createKeyExchange();
  const b = createKeyExchange();
  assert.match(a.publicValue, /^[0-9a-f]{768}$/);
  assert.notEqual(a.publicValue, b.publicValue);
  assert.deepEqual(JSON.parse(JSON.stringify(a)), { publicValue: a.publicValue });
  const pending = a.deriveKey(b.publicValue, alice);
  await assert.rejects(a.deriveKey(b.publicValue, alice), /no longer active/);
  assert.deepEqual(await pending, await b.deriveKey(a.publicValue, bob));
  const unused = createKeyExchange();
  unused.destroy();
  await assert.rejects(unused.deriveKey(a.publicValue, alice), /no longer active/);
});

test('noncanonical, out-of-range, reflected and non-subgroup values consume the exchange', async () => {
  // 5 lies in the field but outside the order-q subgroup.
  for (const value of [null, 2, '2', '0'.repeat(769), 'A'.repeat(768), 'z'.repeat(768),
    hex(0), hex(1), hex(5), 'f'.repeat(768)]) {
    const exchange = createKeyExchange();
    await assert.rejects(exchange.deriveKey(value, alice), /peer public value/);
    await assert.rejects(exchange.deriveKey(hex(2), alice), /no longer active/);
  }
  const exchange = createKeyExchange();
  await assert.rejects(exchange.deriveKey(exchange.publicValue, alice), /peer public value/);
});

test('the key binds the exchange, chat, participants and encryption settings', async (t) => {
  fixedExponents(t);
  async function derive(overrides) {
    const exchange = createKeyExchange();
    const peer = createKeyExchange();
    peer.destroy();
    return exchange.deriveKey(peer.publicValue, { ...alice, ...overrides });
  }
  const original = await derive({});
  for (const change of [
    { exchangeId: crypto.randomUUID() }, { chatId: crypto.randomUUID() },
    { contactId: crypto.randomUUID() }, { cipher: 'rc5' }, { mode: 'ofb' },
  ]) {
    assert.notDeepEqual(await derive(change), original);
  }
  assert.notDeepEqual(await derive({ mode: 'cbc', padding: 'zeros' }),
    await derive({ mode: 'cbc', padding: 'pkcs7' }));
  for (const change of [
    { exchangeId: '' }, { userId: crypto.randomUUID() }, { contactId: alice.creatorId },
    { cipher: 'aes' }, { mode: 'cbc' }, { padding: 'pkcs7' },
  ]) {
    await assert.rejects(derive(change), RangeError);
  }
});
