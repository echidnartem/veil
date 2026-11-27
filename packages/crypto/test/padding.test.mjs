import assert from 'node:assert/strict';
import { test } from 'node:test';

import { pad, unpad } from '@veil/crypto';

const bytes = Uint8Array.of.bind(Uint8Array);

test('Zeros pads to the next boundary and keeps trailing data zeros', () => {
  const data = bytes(1, 2, 0, 0, 0);
  const padded = pad(data, 8, 'zeros');
  assert.deepEqual(padded, bytes(1, 2, 0, 0, 0, 0, 0, 0));
  assert.deepEqual(unpad(padded, 8, 'zeros', 5), data);

  for (const aligned of [bytes(), new Uint8Array(8)]) {
    assert.deepEqual(pad(aligned, 8, 'zeros'), aligned);
    assert.deepEqual(unpad(aligned, 8, 'zeros', aligned.length), aligned);
  }
});

test('ANSI X.923 and PKCS7 produce their expected padding bytes', () => {
  const data = bytes(1, 2, 3, 4, 5);
  for (const [scheme, expected] of [
    ['ansi-x923', bytes(1, 2, 3, 4, 5, 0, 0, 3)],
    ['pkcs7', bytes(1, 2, 3, 4, 5, 3, 3, 3)],
  ]) {
    assert.deepEqual(pad(data, 8, scheme), expected);
    assert.deepEqual(unpad(expected, 8, scheme), data);
  }
});

test('ISO 10126 uses random bytes before the length byte', (t) => {
  const random = t.mock.method(globalThis.crypto, 'getRandomValues', (target) =>
    target.fill(0xa5),
  );
  const data = bytes(1, 2, 3, 4, 5);
  const expected = bytes(1, 2, 3, 4, 5, 0xa5, 0xa5, 3);
  assert.deepEqual(pad(data, 8, 'iso10126'), expected);
  assert.equal(random.mock.callCount(), 1);
  assert.deepEqual(unpad(expected, 8, 'iso10126'), data);
});

test('schemes with a length byte add a full block to aligned and empty input', () => {
  for (const scheme of ['ansi-x923', 'pkcs7', 'iso10126']) {
    for (const blockSize of [8, 16, 32]) {
      for (const data of [bytes(), new Uint8Array(blockSize)]) {
        const padded = pad(data, blockSize, scheme);
        assert.equal(padded.length, data.length + blockSize);
        assert.equal(padded.at(-1), blockSize);
        assert.deepEqual(unpad(padded, blockSize, scheme), data);
      }
    }
  }
});

test('unpad rejects detectable malformed padding', () => {
  for (const scheme of ['ansi-x923', 'pkcs7', 'iso10126']) {
    assert.throws(() => unpad(bytes(), 8, scheme), RangeError);
    assert.throws(() => unpad(bytes(1), 8, scheme), RangeError);
    assert.throws(() => unpad(new Uint8Array(8), 8, scheme), RangeError);
    assert.throws(() => unpad(bytes(0, 0, 0, 0, 0, 0, 0, 9), 8, scheme), RangeError);
  }
  assert.throws(() => unpad(bytes(0, 0, 0, 0, 0, 0, 1, 2), 8, 'ansi-x923'), RangeError);
  assert.throws(() => unpad(bytes(0, 0, 0, 0, 0, 0, 1, 2), 8, 'pkcs7'), RangeError);
  assert.throws(() => unpad(bytes(0, 0, 0, 0, 0, 0, 0, 1), 8, 'zeros', 7), RangeError);
  for (const length of [undefined, -1, 0, 2.5, 9]) {
    assert.throws(() => unpad(new Uint8Array(8), 8, 'zeros', length), RangeError);
  }
});

test('padding preserves input views and returns independent buffers', () => {
  const input = bytes(0xff, 1, 0, 0xee);
  const padded = pad(input.subarray(1, 3), 8, 'zeros');
  const output = unpad(padded, 8, 'zeros', 2);
  assert.notEqual(padded.buffer, input.buffer);
  assert.notEqual(output.buffer, padded.buffer);
  assert.deepEqual(input, bytes(0xff, 1, 0, 0xee));
  assert.deepEqual(output, bytes(1, 0));
});

test('padding rejects unknown schemes and invalid block sizes', () => {
  assert.throws(() => pad(bytes(), 8, 'unknown'), RangeError);
  assert.throws(() => unpad(bytes(), 8, 'unknown'), RangeError);
  for (const blockSize of [0, 1.5, 256]) {
    assert.throws(() => pad(bytes(), blockSize, 'pkcs7'), RangeError);
    assert.throws(() => unpad(bytes(), blockSize, 'pkcs7'), RangeError);
  }
});
