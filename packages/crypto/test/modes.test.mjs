import assert from 'node:assert/strict';
import { createCipheriv, createDecipheriv } from 'node:crypto';
import { test } from 'node:test';

import { createBlockCipher, decryptMode, encryptMode } from '@veil/crypto';

const fromHex = (hex) => Uint8Array.from(Buffer.from(hex, 'hex'));
const key = fromHex('2b7e151628aed2a6abf7158809cf4f3c');
const plaintext = fromHex('6bc1bee22e409f96e93d7e117393172aae2d8a571e03ac9c9eb76fac45af8e51');
const iv = fromHex('000102030405060708090a0b0c0d0e0f');
const initialCounter = fromHex('f0f1f2f3f4f5f6f7f8f9fafbfcfdfeff');

function aesBlock(block, factory) {
  const context = factory('aes-128-ecb', key, null);
  context.setAutoPadding(false);
  return Uint8Array.from(Buffer.concat([context.update(block), context.final()]));
}

const aes = {
  blockSize: 16,
  encryptBlock: (block) => aesBlock(block, createCipheriv),
  decryptBlock: (block) => aesBlock(block, createDecipheriv),
};

// First two blocks from NIST SP 800-38A, Appendix F.
// PCBC uses a separate fixture computed with OpenSSL AES from C[i] = E(P[i] XOR feedback),
// with feedback = IV for the first block and P[i-1] XOR C[i-1] thereafter.
const vectors = [
  ['ecb', undefined, '3ad77bb40d7a3660a89ecaf32466ef97f5d3d58503b9699de785895a96fdbaaf'],
  ['cbc', iv, '7649abac8119b246cee98e9b12e9197d5086cb9b507219ee95db113a917678b2'],
  ['pcbc', iv, '7649abac8119b246cee98e9b12e9197d9e8baff12ad5270a0d1eef93d7037994'],
  ['cfb', iv, '3b3fd92eb72dad20333449f8e83cfb4ac8a64537a0b3a93fcde3cdad9f1ce58b'],
  ['ofb', iv, '3b3fd92eb72dad20333449f8e83cfb4a7789508d16918f03f53c52dac54ed825'],
  ['ctr', initialCounter, '874d6191b620e3261bef6864990db6ce9806f66b7970fdff8617187bb9fffdff'],
];

for (const [mode, modeIv, hexCiphertext] of vectors) {
  const ciphertext = fromHex(hexCiphertext);
  const requiresBlocks = ['ecb', 'cbc', 'pcbc'].includes(mode);

  test(`${mode} matches its expected output in both directions`, () => {
    const inputView = Uint8Array.of(0, ...plaintext).subarray(1);
    const ivView = modeIv && Uint8Array.of(0, ...modeIv).subarray(1);
    assert.deepEqual(encryptMode(mode, aes, inputView, ivView), ciphertext);
    assert.deepEqual(decryptMode(mode, aes, ciphertext, ivView), plaintext);
    assert.deepEqual(inputView, plaintext);
    assert.deepEqual(ivView, modeIv);
  });

  test(`${mode} enforces its IV and alignment rules`, () => {
    for (const transform of [encryptMode, decryptMode]) {
      if (mode === 'ecb') {
        assert.throws(() => transform(mode, aes, plaintext, iv), RangeError);
      } else {
        assert.throws(() => transform(mode, aes, plaintext), RangeError);
        assert.throws(() => transform(mode, aes, plaintext, iv.subarray(1)), RangeError);
      }
      assert.deepEqual(transform(mode, aes, new Uint8Array(), modeIv), new Uint8Array());
    }

    const partial = plaintext.subarray(0, 21);
    const partialCiphertext = ciphertext.subarray(0, 21);
    if (requiresBlocks) {
      assert.throws(() => encryptMode(mode, aes, partial, modeIv), RangeError);
      assert.throws(() => decryptMode(mode, aes, partialCiphertext, modeIv), RangeError);
    } else {
      assert.deepEqual(encryptMode(mode, aes, partial, modeIv), partialCiphertext);
      assert.deepEqual(decryptMode(mode, aes, partialCiphertext, modeIv), partial);
    }
  });
}

test('CTR consumes the last counter once and rejects wraparound for RC5 and RC6', () => {
  for (const id of ['rc5', 'rc6']) {
    const cipher = createBlockCipher(id, key);
    const { blockSize } = cipher;
    const lastCounter = new Uint8Array(blockSize).fill(0xff, blockSize - 4);
    const lastMask = cipher.encryptBlock(lastCounter);
    assert.deepEqual(encryptMode('ctr', cipher, new Uint8Array(blockSize), lastCounter), lastMask);
    for (const transform of [encryptMode, decryptMode]) {
      assert.throws(() => transform('ctr', cipher, new Uint8Array(blockSize + 1), lastCounter), /wrap/);
    }
  }
});

test('all six modes work with both Veil ciphers and use their block size', () => {
  for (const id of ['rc5', 'rc6']) {
    const cipher = createBlockCipher(id, key);
    const input = Uint8Array.from({ length: 3 * cipher.blockSize }, (_, i) => i + 1);
    for (const [mode] of vectors) {
      const modeIv = mode === 'ecb' ? undefined : new Uint8Array(cipher.blockSize).fill(3);
      const encrypted = encryptMode(mode, cipher, input, modeIv);
      assert.deepEqual(decryptMode(mode, cipher, encrypted, modeIv), input);
    }
  }
});

test('unknown modes are rejected', () => {
  assert.throws(() => encryptMode('unknown', aes, plaintext, iv), RangeError);
});
