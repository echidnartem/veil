import type { PayloadOptions } from '@veil/crypto';
import type { Chat } from '../../features/chat-session';
import { decryptFile, encryptFile } from '../../features/file-crypto';

export function createIvGenerator(chat: Chat, userId: string) {
  const size = chat.cipher === 'rc5' ? 8 : 16;
  const direction = userId === chat.creatorId ? 0 : 0x80;
  const used = new Set<string>();
  const start = crypto.getRandomValues(new Uint32Array(1))[0];
  let sequence = 0;

  return () => {
    if (chat.mode === 'ecb') return null;
    const iv = new Uint8Array(size);
    if (chat.mode === 'ctr') {
      if (sequence >= 2 ** 31) throw new Error('Reconnect to refresh the chat key.');
      // Split the nonce space by sender. Leave the final 32-bit block counter at zero.
      new DataView(iv.buffer).setUint32(0, (start + sequence++) & 0x7fffffff, false);
      iv[0] |= direction;
      return iv;
    }

    // For Random Delta, distinct odd steps keep the entire counter sequences disjoint.
    const unique = chat.mode === 'random-delta' ? iv.subarray(size / 2) : iv;
    for (let attempt = 0; attempt < 16; attempt++) {
      crypto.getRandomValues(iv);
      unique[0] = (unique[0] & 0x7f) | direction;
      if (chat.mode === 'random-delta') iv[size - 1] |= 1;
      const value = unique.join(',');
      if (used.has(value)) continue;
      used.add(value);
      return iv;
    }
    throw new Error('Could not allocate a fresh IV. Reconnect to refresh the chat key.');
  };
}

function payload({ mode, padding }: Chat, iv: Uint8Array | null): PayloadOptions {
  if (mode === 'ecb' && padding && !iv) return { mode, padding };
  if ((mode === 'cbc' || mode === 'pcbc') && padding && iv) return { mode, padding, iv };
  if (mode !== 'ecb' && mode !== 'cbc' && mode !== 'pcbc' && !padding && iv) return { mode, iv };
  throw new Error('Incompatible chat encryption settings.');
}

export async function transform(
  source: Blob,
  chat: Chat,
  key: Uint8Array,
  iv: Uint8Array | null,
  decrypt: boolean,
  signal: AbortSignal,
  onProgress: (done: number, total: number) => void,
): Promise<Blob> {
  const parts: Blob[] = [];
  const destination = new WritableStream<Uint8Array<ArrayBuffer>>({
    write(bytes) { parts.push(new Blob([bytes])); },
  });
  const process = decrypt ? decryptFile : encryptFile;
  onProgress(0, source.size);
  await process(source, destination, {
    algorithm: chat.cipher, payload: payload(chat, iv), key, signal, onProgress,
  });
  signal.throwIfAborted();
  return new Blob(parts);
}
