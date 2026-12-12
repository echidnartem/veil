export type PaddingScheme = 'zeros' | 'ansi-x923' | 'pkcs7' | 'iso10126';

export function validatePaddingParameters(blockSize: number, scheme: PaddingScheme): void {
  if (!Number.isSafeInteger(blockSize) || blockSize < 1 || blockSize > 255) {
    throw new RangeError('Padding block size must be an integer from 1 to 255 bytes');
  }
  if (scheme !== 'zeros' && scheme !== 'ansi-x923' && scheme !== 'pkcs7' && scheme !== 'iso10126') {
    throw new RangeError('Unsupported padding scheme');
  }
}

function fillRandomBytes(bytes: Uint8Array<ArrayBuffer>): void {
  const { crypto } = globalThis as typeof globalThis & {
    crypto?: { getRandomValues(bytes: Uint8Array<ArrayBuffer>): Uint8Array<ArrayBuffer> };
  };
  if (!crypto) {
    throw new Error('ISO 10126 padding requires Web Crypto');
  }
  crypto.getRandomValues(bytes);
}

export function pad(
  data: Uint8Array,
  blockSize: number,
  scheme: PaddingScheme,
): Uint8Array<ArrayBuffer> {
  validatePaddingParameters(blockSize, scheme);
  const remainder = data.length % blockSize;
  const count = scheme === 'zeros' && remainder === 0 ? 0 : blockSize - remainder;
  const output = new Uint8Array(data.length + count);
  output.set(data);

  if (scheme === 'pkcs7') {
    output.fill(count, data.length);
  } else if (scheme !== 'zeros') {
    if (scheme === 'iso10126' && count > 1) {
      fillRandomBytes(output.subarray(data.length, output.length - 1));
    }
    output[output.length - 1] = count;
  }
  return output;
}

export function unpad(
  data: Uint8Array,
  blockSize: number,
  scheme: 'zeros',
  originalLength: number,
): Uint8Array<ArrayBuffer>;
export function unpad(
  data: Uint8Array,
  blockSize: number,
  scheme: Exclude<PaddingScheme, 'zeros'>,
): Uint8Array<ArrayBuffer>;
export function unpad(
  data: Uint8Array,
  blockSize: number,
  scheme: PaddingScheme,
  originalLength?: number,
): Uint8Array<ArrayBuffer> {
  validatePaddingParameters(blockSize, scheme);
  if (data.length % blockSize !== 0) {
    throw new RangeError('Invalid padding');
  }

  if (scheme === 'zeros') {
    if (
      originalLength === undefined ||
      !Number.isSafeInteger(originalLength) ||
      originalLength < 0 ||
      originalLength > data.length ||
      data.length - originalLength >= blockSize
    ) {
      throw new RangeError('Invalid padding');
    }
    validateFill(data, originalLength, data.length, 0);
    return new Uint8Array(data.subarray(0, originalLength));
  }

  const count = data[data.length - 1];
  if (data.length === 0 || count < 1 || count > blockSize) {
    throw new RangeError('Invalid padding');
  }
  const end = data.length - count;
  if (scheme !== 'iso10126') {
    validateFill(data, end, data.length - 1, scheme === 'pkcs7' ? count : 0);
  }
  return new Uint8Array(data.subarray(0, end));
}

function validateFill(data: Uint8Array, start: number, end: number, expected: number): void {
  let mismatch = 0;
  for (let i = start; i < end; i++) {
    mismatch |= data[i] ^ expected;
  }
  if (mismatch !== 0) {
    throw new RangeError('Invalid padding');
  }
}
