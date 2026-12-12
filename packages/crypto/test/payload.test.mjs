import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createBlockCipher, decryptPayload, encryptPayload } from '@veil/crypto';

const blockModes = ['ecb', 'cbc', 'pcbc'];
const partialModes = ['cfb', 'ofb', 'ctr', 'random-delta'];
const paddings = ['zeros', 'ansi-x923', 'pkcs7', 'iso10126'];

function ivFor(mode, blockSize) {
  if (mode === 'ecb') return undefined;
  // The final byte also makes the Random Delta step odd.
  return Uint8Array.from({ length: blockSize }, (_, index) => index + 2);
}

function frameWithLength(data) {
  // A test frame format only. The message protocol will define its own header.
  const frame = new Uint8Array(4 + data.length);
  new DataView(frame.buffer).setUint32(0, frame.length);
  frame.set(data, 4);
  return frame;
}

function readFrameLength(frame) {
  return new DataView(frame.buffer, frame.byteOffset, frame.byteLength).getUint32(0);
}

for (const id of ['rc5', 'rc6']) {
  const cipher = createBlockCipher(id, new Uint8Array(16));
  const { blockSize } = cipher;

  for (const mode of [...blockModes, ...partialModes]) {
    const usesPadding = blockModes.includes(mode);
    const iv = ivFor(mode, blockSize);
    for (const padding of usesPadding ? paddings : [undefined]) {
      test(`${id} / ${mode} / ${padding ?? 'no padding'} round trips through the payload API`, () => {
        const options = { mode, iv, padding };
        const headerSize = padding === 'zeros' ? 4 : 0;
        const lengthReader = padding === 'zeros' ? readFrameLength : undefined;

        for (const length of [0, 2 * blockSize - headerSize, 2 * blockSize + 3 - headerSize]) {
          const bytes = Uint8Array.from({ length }, (_, i) => i + 1);
          if (length > 0) bytes.fill(0, length - 2);
          const data = padding === 'zeros' ? frameWithLength(bytes) : bytes;
          const ciphertext = encryptPayload(cipher, data, options);
          const remaining = data.length % blockSize;
          const expectedLength = padding === undefined
            ? data.length
            : data.length + (padding === 'zeros' && remaining === 0 ? 0 : blockSize - remaining);
          assert.equal(ciphertext.length, expectedLength);
          assert.deepEqual(decryptPayload(cipher, ciphertext, options, lengthReader), data);
        }
      });
    }

    test(`${id} / ${mode} rejects unsupported padding choices`, () => {
      const data = new Uint8Array(blockSize);
      for (const padding of usesPadding ? [undefined] : paddings) {
        const options = { mode, iv, padding };
        assert.throws(() => encryptPayload(cipher, data, options), RangeError);
        assert.throws(() => decryptPayload(cipher, data, options), RangeError);
      }
    });
  }

  test(`${id} / Zeros requires the decrypted frame length`, () => {
    const data = frameWithLength(Uint8Array.of(1, 0, 0));
    const options = { mode: 'ecb', padding: 'zeros' };
    const encrypted = encryptPayload(cipher, data, options);
    assert.throws(() => decryptPayload(cipher, encrypted, options), /frame length reader/);
    assert.throws(() => decryptPayload(cipher, encrypted, options, () => data.length + 10), RangeError);
  });
}
