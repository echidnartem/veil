import type { CipherProfile } from './index.js';

const wordMask64 = 0xffffffffffffffffn;

export interface WordOperations<T> {
  readonly bytes: number;
  readonly zero: T;
  readonly logWordBits: number;
  readonly p: T;
  readonly q: T;
  add(a: T, b: T): T;
  subtract(a: T, b: T): T;
  xor(a: T, b: T): T;
  multiply(a: T, b: T): T;
  rotationDistance(word: T): number;
  rotateLeft(word: T, distance: number): T;
  rotateRight(word: T, distance: number): T;
  read(view: DataView, offset: number): T;
  write(view: DataView, offset: number, word: T): void;
}

function rotateLeft32(word: number, distance: number): number {
  const shift = distance & 31;
  return ((word << shift) | (word >>> (32 - shift))) >>> 0;
}

function rotateLeft64(word: bigint, distance: number): bigint {
  const shift = BigInt(distance & 63);
  return ((word << shift) | (word >> (64n - shift))) & wordMask64;
}

export const words32: WordOperations<number> = {
  bytes: 4,
  zero: 0,
  logWordBits: 5,
  p: 0xb7e15163,
  q: 0x9e3779b9,
  add: (a, b) => (a + b) >>> 0,
  subtract: (a, b) => (a - b) >>> 0,
  xor: (a, b) => (a ^ b) >>> 0,
  multiply: (a, b) => Math.imul(a, b) >>> 0,
  rotationDistance: (word) => word & 31,
  rotateLeft: rotateLeft32,
  rotateRight: (word, distance) => rotateLeft32(word, -distance),
  read: (view, offset) => view.getUint32(offset, true),
  write: (view, offset, word) => view.setUint32(offset, word, true),
};

export const words64: WordOperations<bigint> = {
  bytes: 8,
  zero: 0n,
  logWordBits: 6,
  p: 0xb7e151628aed2a6bn,
  q: 0x9e3779b97f4a7c15n,
  add: (a, b) => (a + b) & wordMask64,
  subtract: (a, b) => (a - b) & wordMask64,
  xor: (a, b) => a ^ b,
  multiply: (a, b) => (a * b) & wordMask64,
  rotationDistance: (word) => Number(word & 63n),
  rotateLeft: rotateLeft64,
  rotateRight: (word, distance) => rotateLeft64(word, -distance),
  read: (view, offset) => view.getBigUint64(offset, true),
  write: (view, offset, word) => view.setBigUint64(offset, word, true),
};

export function validateProfile(algorithm: string, key: Uint8Array, profile: CipherProfile): void {
  const { w, r, b } = profile;
  if (w !== 32 && w !== 64) {
    throw new RangeError(`${algorithm} word size must be 32 or 64 bits`);
  }
  if (!Number.isSafeInteger(r) || r < 12 || r > 32) {
    throw new RangeError(`${algorithm} round count must be an integer from 12 to 32`);
  }
  if (!Number.isSafeInteger(b) || b < 16 || b > 32) {
    throw new RangeError(`${algorithm} key size must be an integer from 16 to 32 bytes`);
  }
  if (key.length !== b) {
    throw new RangeError(`${algorithm} key must be exactly ${b} bytes`);
  }
}

export function expandKey<T>(key: Uint8Array, subkeyCount: number, words: WordOperations<T>): T[] {
  const keyWordCount = Math.max(1, Math.ceil(key.length / words.bytes));
  const paddedKey = new Uint8Array(keyWordCount * words.bytes);
  paddedKey.set(key);
  const keyView = new DataView(paddedKey.buffer);
  const keyWords = Array.from({ length: keyWordCount }, (_, i) =>
    words.read(keyView, i * words.bytes),
  );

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
    a = words.rotateLeft(words.add(subkeys[i], words.add(a, b)), 3);
    subkeys[i] = a;
    const distance = words.add(a, b);
    b = words.rotateLeft(words.add(keyWords[j], distance), words.rotationDistance(distance));
    keyWords[j] = b;
    i = (i + 1) % subkeyCount;
    j = (j + 1) % keyWordCount;
  }

  return subkeys;
}
