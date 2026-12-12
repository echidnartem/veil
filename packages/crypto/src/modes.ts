import type { BlockCipher } from './index.js';

export type ModeId = 'ecb' | 'cbc' | 'pcbc' | 'cfb' | 'ofb' | 'ctr' | 'random-delta';

const counterBytes = 4;
const counterLimit = 2 ** (8 * counterBytes);

export function encryptMode(
  mode: ModeId,
  cipher: BlockCipher,
  data: Uint8Array,
  iv?: Uint8Array,
): Uint8Array<ArrayBuffer> {
  return transform(mode, cipher, data, iv, false);
}

export function decryptMode(
  mode: ModeId,
  cipher: BlockCipher,
  data: Uint8Array,
  iv?: Uint8Array,
): Uint8Array<ArrayBuffer> {
  return transform(mode, cipher, data, iv, true);
}

function transform(
  mode: ModeId,
  cipher: BlockCipher,
  data: Uint8Array,
  iv: Uint8Array | undefined,
  decrypt: boolean,
): Uint8Array<ArrayBuffer> {
  const { blockSize } = cipher;
  if (!Number.isSafeInteger(blockSize) || blockSize < 1) {
    throw new RangeError('Invalid cipher block size');
  }

  if (mode === 'ecb') {
    if (iv !== undefined) {
      throw new RangeError('ECB does not accept an IV');
    }
    requireAligned(data, blockSize);
    const output = new Uint8Array(data.length);
    for (let offset = 0; offset < data.length; offset += blockSize) {
      const block = data.subarray(offset, offset + blockSize);
      output.set(decrypt ? cipher.decryptBlock(block) : cipher.encryptBlock(block), offset);
    }
    return output;
  }

  if (iv?.length !== blockSize) {
    throw new RangeError(`The IV must be exactly ${blockSize} bytes`);
  }

  switch (mode) {
    case 'cbc':
    case 'pcbc':
      requireAligned(data, blockSize);
      return transformChainedBlocks(mode, cipher, data, iv, decrypt);
    case 'cfb':
    case 'ofb':
      return transformFeedback(mode, cipher, data, iv, decrypt);
    case 'ctr':
      return transformCounter(cipher, data, iv);
    case 'random-delta':
      return transformRandomDelta(cipher, data, iv);
    default:
      throw new RangeError('Unsupported block cipher mode');
  }
}

function requireAligned(data: Uint8Array, blockSize: number): void {
  if (data.length % blockSize !== 0) {
    throw new RangeError('This mode requires complete blocks');
  }
}

function xorInto(output: Uint8Array, offset: number, input: Uint8Array, mask: Uint8Array): void {
  for (let i = 0; i < input.length; i++) {
    output[offset + i] = input[i] ^ mask[i];
  }
}

function transformChainedBlocks(
  mode: 'cbc' | 'pcbc',
  cipher: BlockCipher,
  data: Uint8Array,
  iv: Uint8Array,
  decrypt: boolean,
) {
  const { blockSize } = cipher;
  const output = new Uint8Array(data.length);
  const scratch = new Uint8Array(blockSize);
  let feedback = iv;

  for (let offset = 0; offset < data.length; offset += blockSize) {
    const block = data.subarray(offset, offset + blockSize);
    let plain: Uint8Array;
    let encrypted: Uint8Array;
    if (decrypt) {
      const decoded = cipher.decryptBlock(block);
      xorInto(output, offset, decoded, feedback);
      plain = output.subarray(offset, offset + blockSize);
      encrypted = block;
    } else {
      xorInto(scratch, 0, block, feedback);
      plain = block;
      encrypted = cipher.encryptBlock(scratch);
      output.set(encrypted, offset);
    }

    if (mode === 'pcbc') {
      xorInto(scratch, 0, plain, encrypted);
      feedback = scratch;
    } else {
      feedback = encrypted;
    }
  }
  return output;
}

function transformFeedback(
  mode: 'cfb' | 'ofb',
  cipher: BlockCipher,
  data: Uint8Array,
  iv: Uint8Array,
  decrypt: boolean,
) {
  const { blockSize } = cipher;
  const output = new Uint8Array(data.length);
  let feedback = iv;

  for (let offset = 0; offset < data.length; offset += blockSize) {
    const input = data.subarray(offset, offset + blockSize);
    const mask = cipher.encryptBlock(feedback);
    xorInto(output, offset, input, mask);

    if (mode === 'ofb') {
      feedback = mask;
    } else {
      feedback = decrypt ? input : output.subarray(offset, offset + input.length);
    }
  }
  return output;
}

function transformCounter(cipher: BlockCipher, data: Uint8Array, iv: Uint8Array) {
  const { blockSize } = cipher;
  if (blockSize <= counterBytes) {
    throw new RangeError('CTR requires room for a nonce prefix and a 32-bit counter');
  }

  const counter = new Uint8Array(iv);
  const view = new DataView(counter.buffer);
  const counterOffset = blockSize - counterBytes;
  const initial = view.getUint32(counterOffset, false);
  const blocks = Math.ceil(data.length / blockSize);
  if (blocks > counterLimit - initial) {
    throw new RangeError('CTR counter would wrap');
  }

  const output = new Uint8Array(data.length);
  for (let index = 0; index < blocks; index++) {
    view.setUint32(counterOffset, initial + index, false);
    const offset = index * blockSize;
    const input = data.subarray(offset, offset + blockSize);
    xorInto(output, offset, input, cipher.encryptBlock(counter));
  }
  return output;
}

function transformRandomDelta(cipher: BlockCipher, data: Uint8Array, iv: Uint8Array) {
  const { blockSize } = cipher;
  if (blockSize % 2 !== 0) {
    throw new RangeError('Random Delta requires a block size with two equal byte halves');
  }
  const half = blockSize / 2;
  const counterBlock = new Uint8Array(iv);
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
  const blocks = Math.ceil(data.length / blockSize);
  if (BigInt(blocks) > period) {
    throw new RangeError('Random Delta counter would repeat');
  }

  const output = new Uint8Array(data.length);
  for (let offset = 0; offset < data.length; offset += blockSize) {
    let value = counter;
    for (let i = half - 1; i >= 0; i--) {
      counterBlock[i] = Number(value & 0xffn);
      value >>= 8n;
    }
    const input = data.subarray(offset, offset + blockSize);
    xorInto(output, offset, input, cipher.encryptBlock(counterBlock));
    counter = (counter + delta) & (period - 1n);
  }
  return output;
}
