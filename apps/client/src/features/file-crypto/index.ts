import {
  chunkSize,
  lengthBytes,
  type ChunkRequest,
  type ChunkResult,
  type FileCipher,
  type FileJob,
} from './protocol';

export interface FileCryptoOptions extends FileCipher {
  signal?: AbortSignal;
  onProgress?: (processedBytes: number, totalBytes: number) => void;
}

type FileDestination = WritableStream<Uint8Array<ArrayBuffer>>;

export function encryptFile(file: Blob, destination: FileDestination, options: FileCryptoOptions) {
  return processFile(file, destination, options, false);
}

export function decryptFile(file: Blob, destination: FileDestination, options: FileCryptoOptions) {
  return processFile(file, destination, options, true);
}

function frameWithLength(file: Blob): Blob {
  const header = new ArrayBuffer(lengthBytes);
  new DataView(header).setBigUint64(0, BigInt(file.size + lengthBytes), false);
  return new Blob([header, file]);
}

function workerCount(mode: FileCipher['payload']['mode'], decrypt: boolean, chunks: number) {
  const independent = mode === 'ecb' || mode === 'ctr' || mode === 'random-delta'
    || (decrypt && (mode === 'cbc' || mode === 'cfb'));
  return independent ? Math.min(chunks, 4, navigator.hardwareConcurrency || 1) : 1;
}

function runChunk(worker: Worker, request: ChunkRequest): Promise<Uint8Array<ArrayBuffer>[]> {
  return new Promise((resolve, reject) => {
    worker.onmessage = ({ data }: MessageEvent<ChunkResult>) => {
      if ('error' in data) reject(data.error);
      else resolve(data.parts);
    };
    worker.onerror = (event) => reject(new Error(event.message));
    worker.onmessageerror = () => reject(new Error('Cannot read the file worker response'));
    worker.postMessage(request);
  });
}

function waitFor<T>(work: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return work;
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    if (signal.aborted) onAbort();
    else signal.addEventListener('abort', onAbort, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort));
  });
}

async function processFile(
  file: Blob,
  destination: FileDestination,
  options: FileCryptoOptions,
  decrypt: boolean,
): Promise<void> {
  const { signal, onProgress, algorithm, key, profile, payload } = options;
  const writer = destination.getWriter();
  const workers: Worker[] = [];
  try {
    signal?.throwIfAborted();
    const source = !decrypt && payload.padding === 'zeros' ? frameWithLength(file) : file;
    const prefix = source.size - file.size;
    const chunks = Math.max(1, Math.ceil(source.size / chunkSize));
    const count = workerCount(payload.mode, decrypt, chunks);
    // A view may share its backing buffer with much more data than the key or IV.
    const job: FileJob = {
      algorithm,
      key: new Uint8Array(key),
      profile,
      payload: payload.iv === undefined ? payload : { ...payload, iv: new Uint8Array(payload.iv) },
      source,
      decrypt,
      parallel: count > 1,
    };
    for (let i = 0; i < count; i++) {
      workers.push(new Worker(new URL('./file.worker.ts', import.meta.url), { type: 'module' }));
    }

    // Send the immutable Blob and cipher settings once per worker. Only offsets follow.
    for (let start = 0; start < chunks; start += count) {
      signal?.throwIfAborted();
      const batch = workers.slice(0, chunks - start).map((worker, i) =>
        runChunk(worker, { offset: (start + i) * chunkSize, job: start === 0 ? job : undefined }),
      );
      // Wait for the sink before reading another batch. Promise.all preserves input order.
      const results = await waitFor(Promise.all(batch), signal);
      for (const [i, parts] of results.entries()) {
        signal?.throwIfAborted();
        for (const part of parts) {
          await waitFor(writer.write(part), signal);
          signal?.throwIfAborted();
        }
        const processed = Math.min(file.size, (start + i + 1) * chunkSize - prefix);
        onProgress?.(processed, file.size);
      }
    }
    signal?.throwIfAborted();
    await writer.close();
  } catch (error) {
    // Aborting a stream can itself wait for the pending write to finish.
    await waitFor(writer.abort(error), signal).catch(() => {});
    throw error;
  } finally {
    for (const worker of workers) worker.terminate();
    writer.releaseLock();
  }
}
