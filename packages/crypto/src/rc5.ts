import type { BlockCipher, CipherProfile } from './index.js';
import { expandKey, validateProfile, words32, words64, type WordOperations } from './cipher-words.js';

const defaultProfile: CipherProfile = { w: 32, r: 20, b: 16 };

export function createRc5(
  key: Uint8Array,
  profile: CipherProfile = defaultProfile,
): BlockCipher {
  validateProfile('RC5', key, profile);
  return profile.w === 32
    ? createCipher(key, profile.r, words32)
    : createCipher(key, profile.r, words64);
}

function createCipher<T>(
  key: Uint8Array,
  rounds: number,
  words: WordOperations<T>,
): BlockCipher {
  const subkeys = expandKey(key, 2 * rounds + 2, words);
  const blockSize = 2 * words.bytes;

  function readBlock(block: Uint8Array): [T, T] {
    if (block.length !== blockSize) {
      throw new RangeError(`RC5 block must be exactly ${blockSize} bytes`);
    }
    const view = new DataView(block.buffer, block.byteOffset, block.byteLength);
    return [words.read(view, 0), words.read(view, words.bytes)];
  }

  function writeBlock(a: T, b: T) {
    const block = new Uint8Array(blockSize);
    const view = new DataView(block.buffer);
    words.write(view, 0, a);
    words.write(view, words.bytes, b);
    return block;
  }

  return {
    blockSize,
    encryptBlock(block) {
      let [a, b] = readBlock(block);
      a = words.add(a, subkeys[0]);
      b = words.add(b, subkeys[1]);
      for (let i = 1; i <= rounds; i++) {
        a = words.add(words.rotateLeft(words.xor(a, b), words.rotationDistance(b)), subkeys[2 * i]);
        b = words.add(words.rotateLeft(words.xor(b, a), words.rotationDistance(a)), subkeys[2 * i + 1]);
      }
      return writeBlock(a, b);
    },
    decryptBlock(block) {
      let [a, b] = readBlock(block);
      for (let i = rounds; i >= 1; i--) {
        b = words.xor(words.rotateRight(words.subtract(b, subkeys[2 * i + 1]), words.rotationDistance(a)), a);
        a = words.xor(words.rotateRight(words.subtract(a, subkeys[2 * i]), words.rotationDistance(b)), b);
      }
      return writeBlock(words.subtract(a, subkeys[0]), words.subtract(b, subkeys[1]));
    },
  };
}
