import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createRc5 } from '@veil/crypto';
import { fromHex, testBlockCipherVectors } from './block-cipher-vectors.mjs';

const vectors = [
  // https://datatracker.ietf.org/doc/html/draft-krovetz-rc6-rc5-vectors-00#section-4
  {
    name: 'RC5-32/20/16 (default)',
    key: '000102030405060708090a0b0c0d0e0f',
    plaintext: '0001020304050607',
    ciphertext: '2a0edc0e9431ff73',
  },
  // https://www.rfc-editor.org/rfc/rfc2040#section-9.3
  // For the one-block CBC vector, the block cipher input is plaintext XOR IV.
  {
    name: 'RC5-32/12/16',
    profile: { w: 32, r: 12, b: 16 },
    key: '01020304050607081020304050607080',
    plaintext: '1122334455667788',
    ciphertext: '294ddb46b3278d60',
  },
  // https://datatracker.ietf.org/doc/html/draft-krovetz-rc6-rc5-vectors-00#section-4
  {
    name: 'RC5-64/24/24',
    profile: { w: 64, r: 24, b: 24 },
    key: '000102030405060708090a0b0c0d0e0f1011121314151617',
    plaintext: '000102030405060708090a0b0c0d0e0f',
    ciphertext: 'a46772820edbce0235abea32ae7178da',
  },
];

testBlockCipherVectors(createRc5, vectors);

test('RC5 zero extends a partial word in the key schedule', () => {
  const key = fromHex('000102030405060708090a0b0c0d0e0ff1');
  for (const w of [32, 64]) {
    const paddedKey = new Uint8Array(w === 32 ? 20 : 24);
    paddedKey.set(key);
    const profile = { w, r: 32, b: key.length };
    const cipher = createRc5(key, profile);
    const paddedCipher = createRc5(paddedKey, { ...profile, b: paddedKey.length });
    const block = new Uint8Array(cipher.blockSize);
    assert.deepEqual(cipher.encryptBlock(block), paddedCipher.encryptBlock(block));
  }
});

test('RC5 rejects invalid profile values, keys, and block lengths', () => {
  const key = new Uint8Array(16);
  const profile = { w: 32, r: 20, b: 16 };
  for (const overrides of [{ w: 16 }, { r: 11 }, { r: 33 }, { r: 20.5 }, { b: 15 }, { b: 33 }, { b: 16.5 }]) {
    assert.throws(() => createRc5(key, { ...profile, ...overrides }), RangeError);
  }
  assert.throws(() => createRc5(new Uint8Array(15)), RangeError);
  assert.throws(() => createRc5(new Uint8Array(17)), RangeError);

  for (const w of [32, 64]) {
    const cipher = createRc5(key, { ...profile, w });
    for (const length of [cipher.blockSize - 1, cipher.blockSize + 1]) {
      const block = new Uint8Array(length);
      assert.throws(() => cipher.encryptBlock(block), RangeError);
      assert.throws(() => cipher.decryptBlock(block), RangeError);
    }
  }
});
