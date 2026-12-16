import type { BlockCipher } from './index.js';

export type ModeId = 'ecb' | 'cbc' | 'pcbc' | 'cfb' | 'ofb' | 'ctr' | 'random-delta';

const counterBytes = 4;
const counterLimit = 2 ** (8 * counterBytes);

export function counterIvForRange(
  mode: 'ctr' | 'random-delta',
  iv: Uint8Array,
  blockOffset: number,
  blockCount: number,
): Uint8Array<ArrayBuffer> {
  if (
    !Number.isSafeInteger(blockOffset) || blockOffset < 0 ||
    !Number.isSafeInteger(blockCount) || blockCount < 0
  ) {
    throw new RangeError('Block offset and count must be nonnegative safe integers');
  }

  const counter = createCounter(mode, iv, blockOffset);
  // Even an empty range must start at a valid counter.
  if (counter.capacity <= 0n || BigInt(blockCount) > counter.capacity) {
    throw new RangeError(counter.error);
  }
  return counter.nextBlock();
}

export function encryptMode(
  mode: ModeId,
  cipher: BlockCipher,
  data: Uint8Array,
  iv?: Uint8Array,
): Uint8Array<ArrayBuffer> {
  return createModeTransform(mode, cipher, iv, false).copy(data);
}

export function decryptMode(
  mode: ModeId,
  cipher: BlockCipher,
  data: Uint8Array,
  iv?: Uint8Array,
): Uint8Array<ArrayBuffer> {
  return createModeTransform(mode, cipher, iv, true).copy(data);
}

type InPlaceTransform = (data: Uint8Array) => void;

interface ModeTransform {
  copy(data: Uint8Array): Uint8Array<ArrayBuffer>;
  inPlace(data: Uint8Array<ArrayBuffer>): Uint8Array<ArrayBuffer>;
}

function createBufferTransform(
  apply: InPlaceTransform,
  beforeTransform?: (length: number) => void,
): ModeTransform {
  return {
    copy(data) {
      beforeTransform?.(data.length);
      const output = new Uint8Array(data);
      apply(output);
      return output;
    },
    inPlace(data) {
      beforeTransform?.(data.length);
      apply(data);
      return data;
    },
  };
}

export function createModeTransform(
  mode: ModeId,
  cipher: BlockCipher,
  iv: Uint8Array | undefined,
  decrypt: boolean,
): ModeTransform {
  const { blockSize } = cipher;
  if (!Number.isSafeInteger(blockSize) || blockSize < 1) {
    throw new RangeError('Invalid cipher block size');
  }

  if (mode === 'ecb') {
    if (iv !== undefined) {
      throw new RangeError('ECB does not accept an IV');
    }
    return transformBlocks(blockSize, (block) => {
      block.set(decrypt ? cipher.decryptBlock(block) : cipher.encryptBlock(block));
    });
  }

  if (iv?.length !== blockSize) {
    throw new RangeError(`The IV must be exactly ${blockSize} bytes`);
  }

  switch (mode) {
    case 'cbc':
    case 'pcbc':
      return createChainedTransform(mode, cipher, iv, decrypt);
    case 'cfb': {
      const feedback = new Uint8Array(iv);
      const transform = createMaskTransform(() => cipher.encryptBlock(feedback), feedback, decrypt);
      return createBufferTransform(transform);
    }
    case 'ofb': {
      let feedback = new Uint8Array(iv);
      const transform = createMaskTransform(() => {
        feedback = cipher.encryptBlock(feedback);
        return feedback;
      });
      return createBufferTransform(transform);
    }
    case 'ctr':
    case 'random-delta': {
      const counter = createCounter(mode, iv, 0);
      const transform = createMaskTransform(() => cipher.encryptBlock(counter.nextBlock()));
      return limitCounterBytes(transform, counter.capacity * BigInt(blockSize), counter.error);
    }
    default:
      throw new RangeError('Unsupported block cipher mode');
  }
}

function transformBlocks(blockSize: number, transformBlock: InPlaceTransform): ModeTransform {
  function requireAligned(length: number): void {
    if (length % blockSize !== 0) {
      throw new RangeError('This mode requires complete blocks');
    }
  }

  return createBufferTransform((data) => {
    for (let offset = 0; offset < data.length; offset += blockSize) {
      transformBlock(data.subarray(offset, offset + blockSize));
    }
  }, requireAligned);
}

function xorInto(block: Uint8Array, mask: Uint8Array): void {
  for (let i = 0; i < block.length; i++) {
    block[i] ^= mask[i];
  }
}

function createChainedTransform(
  mode: 'cbc' | 'pcbc',
  cipher: BlockCipher,
  iv: Uint8Array,
  decrypt: boolean,
): ModeTransform {
  const feedback = new Uint8Array(iv);
  return transformBlocks(cipher.blockSize, (block) => {
    let result: Uint8Array;
    if (decrypt) {
      result = cipher.decryptBlock(block);
      xorInto(result, feedback);
    } else {
      xorInto(feedback, block);
      result = cipher.encryptBlock(feedback);
    }

    const plaintext = decrypt ? result : block;
    const ciphertext = decrypt ? block : result;
    feedback.set(ciphertext);
    if (mode === 'pcbc') xorInto(feedback, plaintext);
    block.set(result);
  });
}

function createMaskTransform(
  nextMask: () => Uint8Array,
  cfbFeedback?: Uint8Array,
  decrypt = false,
): InPlaceTransform {
  let mask: Uint8Array = new Uint8Array();
  let position = 0;
  return (data) => {
    for (let i = 0; i < data.length; i++) {
      if (position === mask.length) {
        mask = nextMask();
        position = 0;
      }
      const input = data[i];
      data[i] ^= mask[position];
      if (cfbFeedback) cfbFeedback[position] = decrypt ? input : data[i];
      position++;
    }
  };
}

function limitCounterBytes(transform: InPlaceTransform, remaining: bigint, error: string): ModeTransform {
  // Count bytes so a split block can still use the rest of the last mask.
  return createBufferTransform(transform, (length) => {
    const bytes = BigInt(length);
    if (bytes > remaining) throw new RangeError(error);
    remaining -= bytes;
  });
}

function createCounter(mode: 'ctr' | 'random-delta', iv: Uint8Array, blockOffset: number) {
  const counterBlock = new Uint8Array(iv);
  const blockSize = counterBlock.length;
  if (mode === 'ctr') {
    if (blockSize <= counterBytes) {
      throw new RangeError('CTR requires room for a nonce prefix and a 32-bit counter');
    }
    const view = new DataView(counterBlock.buffer);
    const counterOffset = blockSize - counterBytes;
    let value = view.getUint32(counterOffset, false) + blockOffset;
    return {
      capacity: BigInt(counterLimit - value),
      error: 'CTR counter would wrap',
      nextBlock() {
        view.setUint32(counterOffset, value, false);
        value++;
        return counterBlock;
      },
    };
  }

  if (mode !== 'random-delta') throw new RangeError('Unsupported counter mode');
  if (blockSize === 0 || blockSize % 2 !== 0) {
    throw new RangeError('Random Delta requires a block size with two equal byte halves');
  }
  const half = blockSize / 2;
  let counter = 0n;
  let delta = 0n;
  for (let i = 0; i < half; i++) {
    counter = (counter << 8n) | BigInt(counterBlock[i]);
    delta = (delta << 8n) | BigInt(counterBlock[half + i]);
  }
  if ((delta & 1n) === 0n) {
    throw new RangeError('Random Delta requires an odd step');
  }

  const period = 1n << (8n * BigInt(half));
  counter = (counter + BigInt(blockOffset) * delta) & (period - 1n);
  return {
    capacity: period - BigInt(blockOffset),
    error: 'Random Delta counter would repeat',
    nextBlock() {
      let value = counter;
      for (let i = half - 1; i >= 0; i--) {
        counterBlock[i] = Number(value & 0xffn);
        value >>= 8n;
      }
      counter = (counter + delta) & (period - 1n);
      return counterBlock;
    },
  };
}
