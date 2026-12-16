import type { BlockCipher } from './index.js';
import { createModeTransform, decryptMode, encryptMode, type ModeId } from './modes.js';
import { pad, unpad, validatePaddingParameters, type PaddingScheme } from './padding.js';

export type PayloadOptions =
  | { readonly mode: 'ecb'; readonly padding: PaddingScheme; readonly iv?: never }
  | { readonly mode: 'cbc' | 'pcbc'; readonly padding: PaddingScheme; readonly iv: Uint8Array }
  | {
      readonly mode: Exclude<ModeId, 'ecb' | 'cbc' | 'pcbc'>;
      readonly padding?: never;
      readonly iv: Uint8Array;
    };

export interface PayloadTransform {
  update(chunk: Uint8Array): Uint8Array<ArrayBuffer>;
  final(): Uint8Array<ArrayBuffer>;
}

function validatePadding({ mode, padding }: PayloadOptions, blockSize: number): void {
  const requiresPadding = mode === 'ecb' || mode === 'cbc' || mode === 'pcbc';
  if (requiresPadding && padding === undefined) {
    throw new RangeError(`${mode} requires a padding scheme`);
  }
  if (!requiresPadding && padding !== undefined) {
    throw new RangeError(`${mode} does not accept padding`);
  }
  if (padding !== undefined) validatePaddingParameters(blockSize, padding);
}

function requireLengthReader(
  reader?: (frame: Uint8Array) => number,
): (frame: Uint8Array) => number {
  if (typeof reader !== 'function') {
    throw new RangeError('Zeros padding requires a frame length reader');
  }
  return reader;
}

export function encryptPayload(
  cipher: BlockCipher,
  data: Uint8Array,
  options: PayloadOptions,
): Uint8Array<ArrayBuffer> {
  validatePadding(options, cipher.blockSize);
  const { mode, iv, padding } = options;
  const input = padding === undefined ? data : pad(data, cipher.blockSize, padding);
  return encryptMode(mode, cipher, input, iv);
}

export function decryptPayload(
  cipher: BlockCipher,
  data: Uint8Array,
  options: PayloadOptions,
  readOriginalLength?: (frame: Uint8Array) => number,
): Uint8Array<ArrayBuffer> {
  validatePadding(options, cipher.blockSize);
  const { mode, iv, padding } = options;
  if (padding === 'zeros') {
    const readLength = requireLengthReader(readOriginalLength);
    const frame = decryptMode(mode, cipher, data, iv);
    return unpad(frame, cipher.blockSize, padding, readLength(frame));
  }

  const frame = decryptMode(mode, cipher, data, iv);
  return padding === undefined ? frame : unpad(frame, cipher.blockSize, padding);
}

export function createPayloadEncryptor(
  cipher: BlockCipher,
  options: PayloadOptions,
): PayloadTransform {
  return createPayloadTransform(cipher, options, false);
}

export function createPayloadDecryptor(
  cipher: BlockCipher,
  options: PayloadOptions,
  readOriginalLength?: (firstBlock: Uint8Array) => number,
): PayloadTransform {
  return createPayloadTransform(cipher, options, true, readOriginalLength);
}

function createPayloadTransform(
  cipher: BlockCipher,
  options: PayloadOptions,
  decrypt: boolean,
  readOriginalLength?: (firstBlock: Uint8Array) => number,
): PayloadTransform {
  const { blockSize } = cipher;
  validatePadding(options, blockSize);
  const { mode, iv, padding } = options;
  const readLength = decrypt && padding === 'zeros'
    ? requireLengthReader(readOriginalLength)
    : undefined;
  const transform = createModeTransform(mode, cipher, iv, decrypt);
  const pending = new Uint8Array(padding === undefined ? 0 : blockSize);
  let buffered = 0;
  let remainingLength: number | undefined;
  let ready = true;

  function begin(): void {
    if (!ready) throw new Error('Payload transform is closed or busy');
    // Only a successful update can reopen the transform.
    ready = false;
  }

  function takeBlocks(chunk: Uint8Array): Uint8Array<ArrayBuffer> {
    const total = buffered + chunk.length;
    if (total < blockSize || (decrypt && total === blockSize)) {
      pending.set(chunk, buffered);
      buffered = total;
      return new Uint8Array();
    }

    // On an aligned boundary the last ciphertext block may still contain padding.
    const remainder = total % blockSize;
    const keep = decrypt && remainder === 0 ? blockSize : remainder;
    const split = chunk.length - keep;
    const output = new Uint8Array(total - keep);
    output.set(pending.subarray(0, buffered));
    output.set(chunk.subarray(0, split), buffered);
    pending.set(chunk.subarray(split));
    buffered = keep;
    return output;
  }

  return {
    update(chunk) {
      begin();
      const output = padding === undefined
        ? transform.copy(chunk)
        : transform.inPlace(takeBlocks(chunk));
      if (readLength && output.length > 0) {
        remainingLength ??= readLength(output.slice(0, blockSize));
        if (!Number.isSafeInteger(remainingLength) || remainingLength < output.length) {
          throw new RangeError('Invalid padding');
        }
        remainingLength -= output.length;
      }
      ready = true;
      return output;
    },
    final() {
      begin();
      if (padding === undefined) return new Uint8Array();
      const tail = pending.subarray(0, buffered);
      if (!decrypt) {
        return transform.inPlace(pad(tail, blockSize, padding));
      }

      transform.inPlace(tail);
      if (padding === 'zeros') {
        const length = remainingLength ?? readLength!(tail.slice());
        return unpad(tail, blockSize, padding, length);
      }
      return unpad(tail, blockSize, padding);
    },
  };
}
