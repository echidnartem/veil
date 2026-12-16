import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  createBlockCipher,
  createPayloadDecryptor,
  createPayloadEncryptor,
  encryptPayload,
} from '@veil/crypto';

const cipher = createBlockCipher('rc6', new Uint8Array(16));
const { blockSize } = cipher;
const empty = new Uint8Array();

test('complete blocks are emitted as they arrive and only final handles padding', (t) => {
  const random = t.mock.method(globalThis.crypto, 'getRandomValues', (bytes) => bytes.fill(0xa5));
  const options = { mode: 'cbc', iv: new Uint8Array(blockSize), padding: 'iso10126' };
  const input = new Uint8Array(3 * blockSize).fill(5);
  const encryptor = createPayloadEncryptor(cipher, options);
  assert.deepEqual(encryptor.update(input.subarray(0, 3)), empty);
  const body = encryptor.update(input.subarray(3));
  assert.equal(body.length, input.length);
  assert.equal(random.mock.callCount(), 0);
  const tail = encryptor.final();
  assert.equal(tail.length, blockSize);
  assert.equal(random.mock.callCount(), 1);
  assert.throws(() => encryptor.update(empty), /closed/);
  assert.throws(() => encryptor.final(), /closed/);

  const decryptor = createPayloadDecryptor(cipher, options);
  assert.deepEqual(decryptor.update(body), input.subarray(0, 2 * blockSize));
  assert.deepEqual(decryptor.update(tail), input.subarray(2 * blockSize));
  assert.deepEqual(decryptor.final(), empty);
});

test('callers can reuse IV, input and output buffers between updates', () => {
  for (const mode of ['cbc', 'pcbc', 'cfb', 'ofb', 'ctr', 'random-delta']) {
    const iv = new Uint8Array(blockSize).fill(7);
    const padding = mode === 'cbc' || mode === 'pcbc' ? 'pkcs7' : undefined;
    const options = { mode, iv, padding };
    const data = Uint8Array.from({ length: 4 * blockSize + 3 }, (_, i) => i + 1);
    const ciphertext = encryptPayload(cipher, data, options);
    const encryptor = createPayloadEncryptor(cipher, options);
    const decryptor = createPayloadDecryptor(cipher, options);
    iv.fill(0);

    for (const [transform, input, expected] of [
      [encryptor, data, ciphertext],
      [decryptor, ciphertext, data],
    ]) {
      const split = 2 * blockSize + 1;
      const chunk = input.slice(0, split);
      const first = transform.update(chunk);
      assert.deepEqual(chunk, input.subarray(0, split));
      assert.deepEqual(first, expected.subarray(0, first.length));
      chunk.fill(0);
      first.fill(0);
      const second = transform.update(input.subarray(split));
      assert.deepEqual(second, expected.subarray(first.length, first.length + second.length));
      assert.deepEqual(transform.final(), expected.subarray(first.length + second.length));
    }
  }
});

test('Zeros reads the length once from the first decrypted block, even for short frames', () => {
  const options = { mode: 'ecb', padding: 'zeros' };
  assert.throws(() => createPayloadDecryptor(cipher, options), /frame length reader/);
  for (const length of [0, 5, blockSize, 3 * blockSize + 2]) {
    const data = new Uint8Array(length);
    if (length > 0) data[0] = length;
    const encrypted = encryptPayload(cipher, data, options);
    let reads = 0;
    const decryptor = createPayloadDecryptor(cipher, options, (firstBlock) => {
      reads++;
      assert.equal(firstBlock.length, length === 0 ? 0 : blockSize);
      return firstBlock[0] ?? 0;
    });
    const body = decryptor.update(encrypted);
    const tail = decryptor.final();
    assert.deepEqual(body, data.subarray(0, body.length));
    assert.deepEqual(tail, data.subarray(body.length));
    assert.equal(reads, 1);
  }
});

test('Zeros rejects inconsistent frame lengths and nonzero fill after earlier updates', () => {
  const options = { mode: 'ecb', padding: 'zeros' };
  const data = new Uint8Array(2 * blockSize + 3).fill(9);
  const encrypted = encryptPayload(cipher, data, options);
  for (const length of [NaN, -1, 1.5, blockSize, data.length - 1, encrypted.length + 1]) {
    const decryptor = createPayloadDecryptor(cipher, options, () => length);
    assert.throws(() => {
      decryptor.update(encrypted);
      decryptor.final();
    }, /Invalid padding/);
  }
});

test('final rejects missing, truncated and incorrectly padded ciphertext and closes the transform', () => {
  const options = { mode: 'ecb', padding: 'pkcs7' };
  const badBlock = cipher.encryptBlock(new Uint8Array(blockSize));
  for (const data of [empty, badBlock.subarray(1), badBlock]) {
    const decryptor = createPayloadDecryptor(cipher, options);
    assert.deepEqual(decryptor.update(data), empty);
    assert.throws(() => decryptor.final(), RangeError);
    assert.throws(() => decryptor.update(empty), /closed/);
    assert.throws(() => decryptor.final(), /closed/);
  }
});

test('counter limits span updates and allow the remaining bytes of the last mask', () => {
  for (const [mode, iv, capacity, error] of [
    ['ctr', new Uint8Array(8).fill(0xff), 8, /wrap/],
    ['random-delta', Uint8Array.of(10, 7), 512, /repeat/],
  ]) {
    for (const create of [createPayloadEncryptor, createPayloadDecryptor]) {
      let blocks = 0;
      const identity = {
        blockSize: iv.length,
        encryptBlock(block) {
          blocks++;
          return block.slice();
        },
      };
      const transform = create(identity, { mode, iv });
      assert.equal(transform.update(new Uint8Array(capacity - 1)).length, capacity - 1);
      assert.equal(transform.update(Uint8Array.of(0)).length, 1);
      assert.deepEqual(transform.update(empty), empty);
      assert.equal(blocks, capacity / iv.length);
      assert.throws(() => transform.update(Uint8Array.of(0)), error);
      assert.throws(() => transform.final(), /closed/);

      const oversized = create(identity, { mode, iv });
      assert.throws(() => oversized.update(new Uint8Array(capacity + 1)), error);
      assert.equal(blocks, capacity / iv.length);
    }
  }
});
