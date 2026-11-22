import assert from 'node:assert/strict';
import { test } from 'node:test';

export function fromHex(hex) {
  return Uint8Array.from(hex.match(/../g), (byte) => Number.parseInt(byte, 16));
}

export function testBlockCipherVectors(createCipher, vectors) {
  for (const { name, profile, key, plaintext, ciphertext } of vectors) {
    test(`${name} matches the reference vector in both directions`, () => {
      const cipher = createCipher(fromHex(key), profile);
      const input = fromHex(plaintext);
      const expected = fromHex(ciphertext);

      assert.equal(cipher.blockSize, input.length);
      assert.deepEqual(cipher.encryptBlock(input), expected);
      assert.deepEqual(cipher.decryptBlock(expected), input);
    });

    test(`${name} uses only the bytes in each view and preserves caller buffers`, () => {
      const keyBuffer = fromHex(`ff${key}ee`);
      const keyView = keyBuffer.subarray(1, -1);
      const cipher = createCipher(keyView, profile);
      assert.deepEqual(keyBuffer, fromHex(`ff${key}ee`));
      keyView.fill(0);

      const inputBuffer = fromHex(`ff${plaintext}ee`);
      const encrypted = cipher.encryptBlock(inputBuffer.subarray(1, -1));
      assert.deepEqual(encrypted, fromHex(ciphertext));
      assert.notEqual(encrypted.buffer, inputBuffer.buffer);
      assert.deepEqual(inputBuffer, fromHex(`ff${plaintext}ee`));

      const ciphertextBuffer = fromHex(`ff${ciphertext}ee`);
      const decrypted = cipher.decryptBlock(ciphertextBuffer.subarray(1, -1));
      assert.deepEqual(decrypted, fromHex(plaintext));
      assert.notEqual(decrypted.buffer, ciphertextBuffer.buffer);
      assert.notEqual(decrypted.buffer, encrypted.buffer);
      assert.deepEqual(ciphertextBuffer, fromHex(`ff${ciphertext}ee`));
    });
  }
}
