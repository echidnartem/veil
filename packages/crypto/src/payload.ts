import type { BlockCipher } from './index.js';
import { decryptMode, encryptMode, type ModeId } from './modes.js';
import { pad, unpad, validatePaddingParameters, type PaddingScheme } from './padding.js';

export type PayloadOptions =
  | { readonly mode: 'ecb'; readonly padding: PaddingScheme; readonly iv?: never }
  | { readonly mode: 'cbc' | 'pcbc'; readonly padding: PaddingScheme; readonly iv: Uint8Array }
  | {
      readonly mode: Exclude<ModeId, 'ecb' | 'cbc' | 'pcbc'>;
      readonly padding?: never;
      readonly iv: Uint8Array;
    };

function validatePadding({ mode, padding }: PayloadOptions): void {
  const requiresPadding = mode === 'ecb' || mode === 'cbc' || mode === 'pcbc';
  if (requiresPadding && padding === undefined) {
    throw new RangeError(`${mode} requires a padding scheme`);
  }
  if (!requiresPadding && padding !== undefined) {
    throw new RangeError(`${mode} does not accept padding`);
  }
}

export function encryptPayload(
  cipher: BlockCipher,
  data: Uint8Array,
  options: PayloadOptions,
): Uint8Array<ArrayBuffer> {
  validatePadding(options);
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
  validatePadding(options);
  const { mode, iv, padding } = options;
  if (padding !== undefined) {
    validatePaddingParameters(cipher.blockSize, padding);
  }
  if (padding === 'zeros') {
    if (readOriginalLength === undefined) {
      throw new RangeError('Zeros padding requires a frame length reader');
    }
    const frame = decryptMode(mode, cipher, data, iv);
    return unpad(frame, cipher.blockSize, padding, readOriginalLength(frame));
  }

  const frame = decryptMode(mode, cipher, data, iv);
  return padding === undefined ? frame : unpad(frame, cipher.blockSize, padding);
}
