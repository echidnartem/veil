import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createRc6 } from '@veil/crypto';
import { testBlockCipherVectors } from './block-cipher-vectors.mjs';

// https://datatracker.ietf.org/doc/html/draft-krovetz-rc6-rc5-vectors-00#section-3
const vectors = [
  {
    name: 'RC6-32/20/16 (default)',
    key: '000102030405060708090a0b0c0d0e0f',
    plaintext: '000102030405060708090a0b0c0d0e0f',
    ciphertext: '3a96f9c7f6755cfe46f00e3dcd5d2a3c',
  },
  {
    name: 'RC6-64/24/24',
    profile: { w: 64, r: 24, b: 24 },
    key: '000102030405060708090a0b0c0d0e0f1011121314151617',
    plaintext: '000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f',
    ciphertext: 'c002de050bd55e5d36864ab9853338e6dc4a1326c6bdaaeb1bc9e4fd67886617',
  },
];

testBlockCipherVectors(createRc6, vectors);

test('RC6 rejects invalid key and block lengths', () => {
  assert.throws(() => createRc6(new Uint8Array(15)), RangeError);
  const cipher = createRc6(new Uint8Array(16));
  assert.throws(() => cipher.encryptBlock(new Uint8Array(15)), RangeError);
  assert.throws(() => cipher.decryptBlock(new Uint8Array(17)), RangeError);
});
