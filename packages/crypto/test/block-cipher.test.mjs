import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createBlockCipher, createRc5, createRc6 } from '@veil/crypto';

const ciphers = [
  { id: 'rc5', create: createRc5, defaultBlockSize: 8, customBlockSize: 16 },
  { id: 'rc6', create: createRc6, defaultBlockSize: 16, customBlockSize: 32 },
];

for (const { id, create, defaultBlockSize, customBlockSize } of ciphers) {
  test(`createBlockCipher selects ${id} with its default or a custom profile`, () => {
    const profiles = [
      { profile: undefined, blockSize: defaultBlockSize, keyLength: 16 },
      { profile: { w: 64, r: 24, b: 24 }, blockSize: customBlockSize, keyLength: 24 },
    ];

    for (const { profile, blockSize, keyLength } of profiles) {
      const key = Uint8Array.from({ length: keyLength }, (_, index) => index);
      const plaintext = Uint8Array.from({ length: blockSize }, (_, index) => index + 1);
      const cipher = createBlockCipher(id, key, profile);

      assert.equal(cipher.blockSize, blockSize);
      const ciphertext = cipher.encryptBlock(plaintext);
      assert.deepEqual(ciphertext, create(key, profile).encryptBlock(plaintext));
      assert.deepEqual(cipher.decryptBlock(ciphertext), plaintext);
    }
  });

  test(`${id} through the factory preserves inputs and returns fresh buffers`, () => {
    const key = new Uint8Array(16).fill(7);
    const originalKey = key.slice();
    const cipher = createBlockCipher(id, key);
    assert.deepEqual(key, originalKey);

    const input = new Uint8Array(cipher.blockSize).fill(42);
    const originalInput = input.slice();
    const encrypted = cipher.encryptBlock(input);
    const originalEncrypted = encrypted.slice();
    const secondInput = new Uint8Array(cipher.blockSize).fill(43);
    const secondEncrypted = cipher.encryptBlock(secondInput);
    assert.notEqual(secondEncrypted.buffer, encrypted.buffer);

    const decrypted = cipher.decryptBlock(encrypted);
    const secondDecrypted = cipher.decryptBlock(secondEncrypted);
    assert.notEqual(secondDecrypted.buffer, decrypted.buffer);
    assert.deepEqual(decrypted, originalInput);
    assert.deepEqual(secondDecrypted, secondInput);

    assert.deepEqual(input, originalInput);
    assert.deepEqual(encrypted, originalEncrypted);
    assert.notEqual(encrypted.buffer, input.buffer);
    assert.notEqual(decrypted.buffer, encrypted.buffer);
    assert.notEqual(decrypted.buffer, input.buffer);
  });

  test(`createBlockCipher rejects invalid ${id} profiles and lengths`, () => {
    const key = new Uint8Array(16);
    assert.throws(() => createBlockCipher(id, key, { w: 16, r: 20, b: 16 }), RangeError);
    assert.throws(() => createBlockCipher(id, key, { w: 32, r: 11, b: 16 }), RangeError);
    assert.throws(() => createBlockCipher(id, key, { w: 32, r: 20, b: 15 }), RangeError);
    assert.throws(() => createBlockCipher(id, new Uint8Array(15)), RangeError);

    const cipher = createBlockCipher(id, key);
    assert.throws(() => cipher.encryptBlock(new Uint8Array(cipher.blockSize - 1)), RangeError);
    assert.throws(() => cipher.decryptBlock(new Uint8Array(cipher.blockSize + 1)), RangeError);
  });
}

test('createBlockCipher rejects an unsupported cipher ID', () => {
  assert.throws(() => createBlockCipher('aes', new Uint8Array(16)), RangeError);
});
