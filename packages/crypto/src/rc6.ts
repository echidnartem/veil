import type { BlockCipher, CipherProfile } from './index.js';
import { expandKey, validateProfile, words32, words64, type WordOperations } from './cipher-words.js';

const defaultProfile: CipherProfile = { w: 32, r: 20, b: 16 };

export function createRc6(
  key: Uint8Array,
  profile: CipherProfile = defaultProfile,
): BlockCipher {
  validateProfile('RC6', key, profile);
  return profile.w === 32
    ? createCipher(key, profile.r, words32, 1)
    : createCipher(key, profile.r, words64, 1n);
}

function createCipher<T>(
  key: Uint8Array,
  rounds: number,
  words: WordOperations<T>,
  one: T,
): BlockCipher {
  const subkeys = expandKey(key, 2 * rounds + 4, words);
  const blockSize = 4 * words.bytes;

  function readBlock(block: Uint8Array): [T, T, T, T] {
    if (block.length !== blockSize) {
      throw new RangeError(`RC6 block must be exactly ${blockSize} bytes`);
    }
    const view = new DataView(block.buffer, block.byteOffset, block.byteLength);
    return [
      words.read(view, 0),
      words.read(view, words.bytes),
      words.read(view, 2 * words.bytes),
      words.read(view, 3 * words.bytes),
    ];
  }

  function writeBlock(a: T, b: T, c: T, d: T) {
    const block = new Uint8Array(blockSize);
    const view = new DataView(block.buffer);
    words.write(view, 0, a);
    words.write(view, words.bytes, b);
    words.write(view, 2 * words.bytes, c);
    words.write(view, 3 * words.bytes, d);
    return block;
  }

  function mix(word: T): T {
    const polynomial = words.multiply(word, words.add(words.add(word, word), one));
    return words.rotateLeft(polynomial, words.logWordBits);
  }

  return {
    blockSize,
    encryptBlock(block) {
      let [a, b, c, d] = readBlock(block);
      b = words.add(b, subkeys[0]);
      d = words.add(d, subkeys[1]);
      for (let i = 1; i <= rounds; i++) {
        const t = mix(b);
        const u = mix(d);
        a = words.add(words.rotateLeft(words.xor(a, t), words.rotationDistance(u)), subkeys[2 * i]);
        c = words.add(words.rotateLeft(words.xor(c, u), words.rotationDistance(t)), subkeys[2 * i + 1]);
        [a, b, c, d] = [b, c, d, a];
      }
      a = words.add(a, subkeys[2 * rounds + 2]);
      c = words.add(c, subkeys[2 * rounds + 3]);
      return writeBlock(a, b, c, d);
    },
    decryptBlock(block) {
      let [a, b, c, d] = readBlock(block);
      a = words.subtract(a, subkeys[2 * rounds + 2]);
      c = words.subtract(c, subkeys[2 * rounds + 3]);
      for (let i = rounds; i >= 1; i--) {
        [a, b, c, d] = [d, a, b, c];
        const t = mix(b);
        const u = mix(d);
        c = words.xor(words.rotateRight(words.subtract(c, subkeys[2 * i + 1]), words.rotationDistance(t)), u);
        a = words.xor(words.rotateRight(words.subtract(a, subkeys[2 * i]), words.rotationDistance(u)), t);
      }
      b = words.subtract(b, subkeys[0]);
      d = words.subtract(d, subkeys[1]);
      return writeBlock(a, b, c, d);
    },
  };
}
