import {
  counterIvForRange,
  createBlockCipher,
  createPayloadDecryptor,
  createPayloadEncryptor,
  decryptMode,
  encryptMode,
  type PayloadOptions,
} from '@veil/crypto';

import { chunkSize, lengthBytes, type ChunkRequest, type ChunkResult, type FileJob } from './protocol';

async function read(source: Blob, start: number, end: number) {
  return new Uint8Array(await source.slice(start, end).arrayBuffer());
}

function readFrameLength(block: Uint8Array): number {
  const view = new DataView(block.buffer, block.byteOffset, block.byteLength);
  const length = Number(view.getBigUint64(0, false));
  if (!Number.isSafeInteger(length) || length < lengthBytes) {
    throw new RangeError('Invalid file frame length');
  }
  return length;
}

async function rangeOptions(
  { source, payload }: FileJob,
  offset: number,
  size: number,
  blockSize: number,
): Promise<PayloadOptions> {
  switch (payload.mode) {
    case 'ecb':
      return payload;
    case 'cbc':
    case 'cfb':
      // Only decryption can use the preceding ciphertext as independent feedback.
      return { ...payload, iv: await read(source, offset - blockSize, offset) };
    case 'ctr':
    case 'random-delta': {
      const iv = counterIvForRange(payload.mode, payload.iv, offset / blockSize, Math.ceil(size / blockSize));
      return { ...payload, iv };
    }
    default:
      throw new Error('This mode requires sequential chunks');
  }
}

function createProcessor(job: FileJob) {
  const { source, payload, decrypt, parallel } = job;
  const cipher = createBlockCipher(job.algorithm, job.key, job.profile);
  const { blockSize } = cipher;
  const stream = decrypt
    ? createPayloadDecryptor(cipher, payload, readFrameLength)
    : createPayloadEncryptor(cipher, payload);
  if (decrypt && payload.padding !== undefined && source.size % blockSize !== 0) {
    throw new RangeError('Ciphertext must contain complete blocks');
  }
  if (payload.mode === 'ctr' || payload.mode === 'random-delta') {
    counterIvForRange(payload.mode, payload.iv, 0, Math.ceil(source.size / blockSize));
  }

  return async (offset: number) => {
    const data = await read(source, offset, offset + chunkSize);
    const last = offset + data.length === source.size;
    const options = parallel && offset > 0
      ? await rangeOptions(job, offset, data.length, blockSize)
      : payload;

    // Independent interior ranges contain complete blocks and never receive padding.
    if (parallel && !last) {
      const apply = decrypt ? decryptMode : encryptMode;
      return [apply(options.mode, cipher, data, options.iv)];
    }

    let active = stream;
    if (parallel) {
      // The worker handling the tail may never have seen the first block.
      let remaining = 0;
      if (decrypt && payload.padding === 'zeros') {
        const first = await read(source, 0, blockSize);
        const header = decryptMode(payload.mode, cipher, first, payload.iv);
        remaining = readFrameLength(header) - offset;
      }
      active = decrypt
        ? createPayloadDecryptor(cipher, options, () => remaining)
        : createPayloadEncryptor(cipher, options);
    }
    const parts = [active.update(data)];
    if (last) parts.push(active.final());
    return parts;
  };
}

let processChunk: ReturnType<typeof createProcessor>;
let stripHeader = false;

self.onmessage = async ({ data }: MessageEvent<ChunkRequest>) => {
  try {
    if (data.job) {
      processChunk = createProcessor(data.job);
      stripHeader = data.job.decrypt && data.job.payload.padding === 'zeros';
    }
    const output = await processChunk(data.offset);
    if (stripHeader && data.offset === 0) {
      // Short frames can fit entirely in the bytes returned by final().
      const first = output.findIndex((part) => part.length > 0);
      output[first] = output[first].subarray(lengthBytes);
    }
    const parts = output.filter((part) => part.length > 0);
    const result: ChunkResult = { parts };
    self.postMessage(result, { transfer: parts.map((part) => part.buffer) });
  } catch (error) {
    const result: ChunkResult = { error: error instanceof Error ? error : new Error(String(error)) };
    self.postMessage(result);
  }
};
