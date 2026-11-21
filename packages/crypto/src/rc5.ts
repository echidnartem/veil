import type { BlockCipher, CipherProfile } from './index.js';

const defaultProfile: CipherProfile = { w: 32, r: 20, b: 16 };
const wordMask64 = 0xffffffffffffffffn;

interface WordOperations<T> {
  readonly bytes: number;
  readonly zero: T;
  readonly three: T;
  readonly p: T;
  readonly q: T;
  add(a: T, b: T): T;
  subtract(a: T, b: T): T;
  xor(a: T, b: T): T;
  rotateLeft(word: T, distance: T): T;
  rotateRight(word: T, distance: T): T;
  read(view: DataView, offset: number): T;
  write(view: DataView, offset: number, word: T): void;
}

function rotateLeft32(word: number, distance: number): number {
  const shift = distance & 31;
  return ((word << shift) | (word >>> (32 - shift))) >>> 0;
}

function rotateLeft64(word: bigint, distance: bigint): bigint {
  const shift = distance & 63n;
  return ((word << shift) | (word >> (64n - shift))) & wordMask64;
}

const words32: WordOperations<number> = {
  bytes: 4,
  zero: 0,
  three: 3,
  p: 0xb7e15163,
  q: 0x9e3779b9,
  add: (a, b) => (a + b) >>> 0,
  subtract: (a, b) => (a - b) >>> 0,
  xor: (a, b) => (a ^ b) >>> 0,
  rotateLeft: rotateLeft32,
  rotateRight: (word, distance) => rotateLeft32(word, -distance),
  read: (view, offset) => view.getUint32(offset, true),
  write: (view, offset, word) => view.setUint32(offset, word, true),
};

const words64: WordOperations<bigint> = {
  bytes: 8,
  zero: 0n,
  three: 3n,
  p: 0xb7e151628aed2a6bn,
  q: 0x9e3779b97f4a7c15n,
  add: (a, b) => (a + b) & wordMask64,
  subtract: (a, b) => (a - b) & wordMask64,
  xor: (a, b) => a ^ b,
  rotateLeft: rotateLeft64,
  rotateRight: (word, distance) => rotateLeft64(word, -distance),
  read: (view, offset) => view.getBigUint64(offset, true),
  write: (view, offset, word) => view.setBigUint64(offset, word, true),
};

export function createRc5(
  key: Uint8Array,
  profile: CipherProfile = defaultProfile,
): BlockCipher {
  const { w, r, b } = profile;
  if (w !== 32 && w !== 64) {
    throw new RangeError('RC5 word size must be 32 or 64 bits');
  }
  if (!Number.isInteger(r) || r < 12 || r > 32) {
    throw new RangeError('RC5 round count must be an integer from 12 to 32');
  }
  if (!Number.isInteger(b) || b < 16 || b > 32) {
    throw new RangeError('RC5 key size must be an integer from 16 to 32 bytes');
  }
  if (key.length !== b) {
    throw new RangeError(`RC5 key must be exactly ${b} bytes`);
  }

  return w === 32
    ? createCipher(r, words32, expandKey(key, r, words32))
    : createCipher(r, words64, expandKey(key, r, words64));
}

function expandKey<T>(key: Uint8Array, rounds: number, words: WordOperations<T>): T[] {
  const keyWordCount = Math.max(1, Math.ceil(key.length / words.bytes));
  const paddedKey = new Uint8Array(keyWordCount * words.bytes);
  paddedKey.set(key);
  const keyView = new DataView(paddedKey.buffer);
  const keyWords = Array.from({ length: keyWordCount }, (_, i) =>
    words.read(keyView, i * words.bytes),
  );

  const subkeyCount = 2 * rounds + 2;
  const subkeys = [words.p];
  for (let i = 1; i < subkeyCount; i++) {
    subkeys.push(words.add(subkeys[i - 1], words.q));
  }

  let a = words.zero;
  let b = words.zero;
  let i = 0;
  let j = 0;
  const steps = 3 * Math.max(subkeyCount, keyWordCount);
  for (let step = 0; step < steps; step++) {
    a = words.rotateLeft(words.add(subkeys[i], words.add(a, b)), words.three);
    subkeys[i] = a;
    const distance = words.add(a, b);
    b = words.rotateLeft(words.add(keyWords[j], distance), distance);
    keyWords[j] = b;
    i = (i + 1) % subkeyCount;
    j = (j + 1) % keyWordCount;
  }

  return subkeys;
}

function createCipher<T>(
  rounds: number,
  words: WordOperations<T>,
  subkeys: readonly T[],
): BlockCipher {
  const blockSize = 2 * words.bytes;

  function readBlock(block: Uint8Array): DataView {
    if (block.length !== blockSize) {
      throw new RangeError(`RC5 block must be exactly ${blockSize} bytes`);
    }
    return new DataView(block.buffer, block.byteOffset, block.byteLength);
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
      const input = readBlock(block);
      let a = words.add(words.read(input, 0), subkeys[0]);
      let b = words.add(words.read(input, words.bytes), subkeys[1]);
      for (let i = 1; i <= rounds; i++) {
        a = words.add(words.rotateLeft(words.xor(a, b), b), subkeys[2 * i]);
        b = words.add(words.rotateLeft(words.xor(b, a), a), subkeys[2 * i + 1]);
      }
      return writeBlock(a, b);
    },
    decryptBlock(block) {
      const input = readBlock(block);
      let a = words.read(input, 0);
      let b = words.read(input, words.bytes);
      for (let i = rounds; i >= 1; i--) {
        b = words.xor(words.rotateRight(words.subtract(b, subkeys[2 * i + 1]), a), a);
        a = words.xor(words.rotateRight(words.subtract(a, subkeys[2 * i]), b), b);
      }
      return writeBlock(words.subtract(a, subkeys[0]), words.subtract(b, subkeys[1]));
    },
  };
}
