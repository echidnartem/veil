import { createBlockCipher, decryptPayload, encryptPayload } from '@veil/crypto';

import { decryptFile, encryptFile } from '../src/features/file-crypto/index.ts';
import { createIvGenerator, transform } from '../src/widgets/conversation/crypto.ts';
import { decodeMessage, encodeMessage } from '../src/widgets/conversation/frame.ts';

const chunkSize = 256 * 1024;
const key = Uint8Array.from({ length: 16 }, (_, i) => i + 1);

function check(condition, message) {
  if (!condition) throw new Error(message);
}

function fixture(length, offset = 0) {
  const bytes = new Uint8Array(length);
  for (let i = 0; i < length; i++) {
    const position = offset + i;
    bytes[i] = position ^ (position >>> 8) ^ (position >>> 16);
  }
  return bytes;
}

function equalBytes(actual, expected, label) {
  check(actual.length === expected.length, `${label} length mismatch`);
  const mismatch = actual.findIndex((value, i) => value !== expected[i]);
  check(mismatch === -1, `${label} mismatch at byte ${mismatch}`);
}

export async function testMessageFrames() {
  const text = '\uFEFFПривет, 世界 👋\n\0';
  const bytes = fixture(257).fill(0, -2);
  const file = new File([bytes], 'данные.bin', { type: 'application/octet-stream' });
  const signal = new AbortController().signal;
  for (const cipher of ['rc5', 'rc6']) {
    for (const mode of ['ecb', 'cbc', 'pcbc', 'cfb', 'ofb', 'ctr', 'random-delta']) {
      const padding = { ecb: 'zeros', cbc: 'pkcs7', pcbc: 'ansi-x923' }[mode] ?? null;
      const chat = { cipher, mode, padding, creatorId: 'alice' };
      const label = `${cipher}/${mode}`;
      const iv = createIvGenerator(chat, 'alice')();
      check((iv === null) === (mode === 'ecb'), `${label} IV`);
      const content = padding ? { kind: 'file', file } : { kind: 'text', text };
      const { frame, id } = encodeMessage(content);
      let data = frame;
      for (const decrypt of [false, true]) {
        const size = data.size;
        let processed = -1;
        data = await transform(data, chat, key, iv, decrypt, signal, (done, total) => {
          check(total === size && done >= processed && done <= total, `${label} progress`);
          processed = done;
        });
        check(processed === size, `${label} missing final progress`);
      }
      const decoded = await decodeMessage(data);
      check(decoded.id === id && decoded.content.kind === content.kind, `${label} metadata`);
      if (content.kind === 'text') {
        check(decoded.content.text === text, `${label} Unicode text`);
      } else {
        const result = decoded.content.file;
        check(result.name === file.name && result.type === file.type, `${label} file metadata`);
        equalBytes(new Uint8Array(await result.arrayBuffer()), bytes, label);
      }
    }
  }
}

export function testDirectionSeparation() {
  for (const cipher of ['rc5', 'rc6']) {
    for (const mode of ['ctr', 'random-delta']) {
      const seen = new Set();
      for (const [direction, user] of ['alice', 'bob'].entries()) {
        const next = createIvGenerator({ cipher, mode, creatorId: 'alice' }, user);
        for (let i = 0; i < 8; i++) {
          const iv = next();
          check(iv.length === (cipher === 'rc5' ? 8 : 16), 'Wrong IV size');
          const nonceOrStep = mode === 'ctr' ? iv.slice(0, -4) : iv.slice(iv.length / 2);
          check(nonceOrStep[0] >>> 7 === direction, `${mode} used the wrong direction`);
          check(!seen.has(nonceOrStep.join()), `${mode} reused a nonce or step`);
          seen.add(nonceOrStep.join());
          if (mode === 'ctr') check(iv.slice(-4).every((byte) => !byte), 'Nonzero initial counter');
          else check(iv.at(-1) & 1, 'Random Delta step must be odd');
        }
      }
    }
  }
}

export async function testFrameValidation() {
  const text = 'é'.repeat(32 * 1024);
  const { frame } = encodeMessage({ kind: 'text', text });
  check((await decodeMessage(frame)).content.text === text, '64 KiB UTF-8 text rejected');
  // Reuse a single Blob without allocating a 256 MiB typed array.
  const file = new File(Array(1024).fill(new Blob([new Uint8Array(chunkSize)])), 'limit.bin');
  const attachment = encodeMessage({ kind: 'file', file });
  check((await decodeMessage(attachment.frame)).content.file.size === file.size, '256 MiB file rejected');
  const oversized = [
    { kind: 'text', text: text + 'x' },
    { kind: 'file', file: new File([file, 'x'], 'over.bin') },
  ];
  const limits = await Promise.allSettled(oversized.map(async (content) => encodeMessage(content)));
  check(limits.every((result) => result.reason instanceof RangeError), 'Expected a size error');
  const damaged = [
    new Blob([Uint8Array.of(255), frame.slice(1)]),
    new Blob([frame.slice(0, 4), '!', frame.slice(5)]),
    frame.slice(0, -1),
    new Blob([frame.slice(0, -1), Uint8Array.of(255)]),
  ];
  const results = await Promise.allSettled(damaged.map(decodeMessage));
  check(results.every((result) => result.status === 'rejected'), 'Damaged frame accepted');
}

// Only small compatibility fixtures use an in-memory sink.
async function collect(transform, data, options) {
  const chunks = [];
  let closed = false;
  const destination = new WritableStream({
    write(chunk) { chunks.push(chunk); },
    close() { closed = true; },
  });
  await transform(new Blob([data]), destination, options);
  check(closed, 'Destination was not closed');
  return new Uint8Array(await new Blob(chunks).arrayBuffer());
}

export async function testCompatibility() {
  for (const [algorithm, mode, padding, length] of [
    ['rc5', 'ecb', 'zeros', 0],
    ['rc6', 'cbc', 'pkcs7', 0],
    ['rc5', 'ctr', undefined, 0],
    ['rc5', 'ecb', 'zeros', chunkSize + 3],
    ['rc6', 'cbc', 'zeros', chunkSize + 17],
    ['rc5', 'cbc', 'pkcs7', chunkSize],
    ['rc6', 'ecb', 'iso10126', chunkSize + 3],
    ['rc6', 'pcbc', 'ansi-x923', chunkSize + 1],
    ['rc5', 'cfb', undefined, chunkSize + 7],
    ['rc6', 'ofb', undefined, chunkSize + 7],
    ['rc6', 'ctr', undefined, chunkSize + 7],
    ['rc5', 'random-delta', undefined, chunkSize + 7],
  ]) {
    const label = `${algorithm}/${mode}/${padding} (${length} bytes)`;
    const cipher = createBlockCipher(algorithm, key);
    const iv = mode === 'ecb' ? undefined : new Uint8Array(cipher.blockSize).fill(7);
    if (mode === 'random-delta') iv.fill(0xff, 0, iv.length / 2);
    const payload = { mode, padding, iv };
    const options = { algorithm, key, payload };
    const data = fixture(length);
    data.fill(0, -2);
    const encrypted = await collect(encryptFile, data, options);

    if (padding === 'iso10126') {
      equalBytes(decryptPayload(cipher, encrypted, payload), data, label);
    } else {
      let frame = data;
      if (padding === 'zeros') {
        frame = new Uint8Array(length + 8);
        new DataView(frame.buffer).setBigUint64(0, BigInt(frame.length));
        frame.set(data, 8);
      }
      equalBytes(encrypted, encryptPayload(cipher, frame, payload), label);
    }
    equalBytes(await collect(decryptFile, encrypted, options), data, label);
  }
}

export async function testLargeFile() {
  const root = await navigator.storage.getDirectory();
  const name = `veil-${crypto.randomUUID()}`;
  const directory = await root.getDirectoryHandle(name, { create: true });
  const size = 8 * 1024 * 1024 + 37;
  const payload = { mode: 'ctr', iv: new Uint8Array(16) };
  try {
    const source = await directory.getFileHandle('source', { create: true });
    const writer = await source.createWritable();
    for (let offset = 0; offset < size; offset += chunkSize) {
      await writer.write(fixture(Math.min(chunkSize, size - offset), offset));
    }
    await writer.close();

    let file = await source.getFile();
    for (const [transform, target] of [[encryptFile, 'ciphertext'], [decryptFile, 'plaintext']]) {
      const handle = await directory.getFileHandle(target, { create: true });
      const stream = await handle.createWritable();
      let previous = -1;
      let intermediate = false;
      let rendered = false;
      await transform(file, new WritableStream({
        write(bytes) {
          check(bytes.length <= chunkSize, 'Write exceeded the chunk size');
          return stream.write(bytes);
        },
        close() { return stream.close(); },
        abort(reason) { return stream.abort(reason); },
      }), {
        algorithm: 'rc6', key, payload,
        onProgress(done, total) {
          check(total === size && done >= previous && done <= total, 'Invalid progress');
          if (!intermediate && done > 0 && done < total) {
            intermediate = true;
            requestAnimationFrame(() => { rendered = true; });
          }
          previous = done;
        },
      });
      check(intermediate && previous === size, 'Expected intermediate and final progress');
      check(rendered, 'The main thread did not render between progress updates');
      file = await handle.getFile();
      check(file.size === size, `Unexpected ${target} size`);
    }
    for (let offset = 0; offset < size; offset += chunkSize) {
      const bytes = await file.slice(offset, offset + chunkSize).arrayBuffer();
      equalBytes(new Uint8Array(bytes), fixture(bytes.byteLength, offset), `Offset ${offset}`);
    }
  } finally {
    await root.removeEntry(name, { recursive: true });
  }
}

async function expectAbort(transform, input, options, label, expectedWrites = 0) {
  let aborted = false;
  let writes = 0;
  const destination = new WritableStream({
    write() { writes++; },
    abort() { aborted = true; },
  });
  try {
    await transform(new Blob([input]), destination, { algorithm: 'rc5', key, ...options });
  } catch (error) {
    check(aborted, `${label} left the destination open`);
    check(writes === expectedWrites, `${label} made ${writes} unexpected writes`);
    return error;
  }
  throw new Error(`${label} should have failed`);
}

export async function testErrors() {
  const cipher = createBlockCipher('rc5', key);
  const invalid = cipher.encryptBlock(new Uint8Array(cipher.blockSize));
  for (const padding of ['pkcs7', 'zeros']) {
    await expectAbort(decryptFile, invalid, { payload: { mode: 'ecb', padding } }, padding);
  }
  const iv = new Uint8Array(cipher.blockSize).fill(0xff);
  await expectAbort(encryptFile, new Uint8Array(9), { payload: { mode: 'ctr', iv } }, 'CTR wrap');

  // The incomplete block falls outside the first batch of four workers.
  const truncated = new Uint8Array(4 * chunkSize + 1);
  for (const mode of ['ecb', 'cbc', 'pcbc']) {
    const payload = { mode, padding: 'pkcs7', iv: mode === 'ecb' ? undefined : iv };
    const error = await expectAbort(decryptFile, truncated, { payload }, `Truncated ${mode}`);
    check(error instanceof RangeError, `Expected a size error for ${mode}`);
  }

  const controller = new AbortController();
  const error = await expectAbort(encryptFile, fixture(2 * chunkSize + 1), {
    payload: { mode: 'ofb', iv },
    signal: controller.signal,
    onProgress(done) { if (done > 0) controller.abort(); },
  }, 'Cancellation', 1);
  check(error.name === 'AbortError', 'Expected AbortError on cancellation');

  const duringWrite = new AbortController();
  let writes = 0;
  const sink = new WritableStream({
    write() {
      writes++;
      duringWrite.abort();
    },
  });
  try {
    await encryptFile(new Blob([fixture(16)]), sink, {
      algorithm: 'rc5', key, payload: { mode: 'ecb', padding: 'pkcs7' }, signal: duringWrite.signal,
    });
    throw new Error('Expected cancellation during the first write');
  } catch (error) {
    check(error.name === 'AbortError' && writes === 1, 'Wrote padding after cancellation');
  }
}

export async function testPendingWriteCancellation() {
  const controller = new AbortController();
  let sinkSignal;
  let finishWrite;
  const sink = new WritableStream({
    write(_, stream) {
      sinkSignal = stream.signal;
      queueMicrotask(() => controller.abort());
      return new Promise((resolve) => { finishWrite = resolve; });
    },
  });
  try {
    await encryptFile(new Blob([fixture(16)]), sink, {
      algorithm: 'rc5', key, payload: { mode: 'ecb', padding: 'pkcs7' }, signal: controller.signal,
    });
    throw new Error('Expected cancellation during the pending write');
  } catch (error) {
    check(error === controller.signal.reason, 'Lost the cancellation reason');
    check(sinkSignal.aborted, 'The pending write received no abort signal');
    check(!sink.locked, 'The destination is still locked');
  } finally {
    finishWrite?.();
  }
}
