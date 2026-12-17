import type { Chat } from '../chat-session';

export const fragmentBytes = 49_152;
const maxBytes = 2 ** 32;

export function validSize(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= maxBytes;
}

function validateIv(chat: Chat, iv: Uint8Array) {
  if (chat.mode === 'ecb' || !(iv instanceof Uint8Array) || iv.length !== (chat.cipher === 'rc5' ? 8 : 16)) {
    throw new RangeError('Invalid IV length');
  }
  if (chat.mode === 'random-delta' && !(iv[iv.length - 1] & 1)) {
    throw new RangeError('Random Delta requires an odd delta');
  }
}

export function encodeIv(chat: Chat, iv: Uint8Array | null): string | null {
  if (chat.mode === 'ecb' && iv === null) return null;
  if (!iv) throw new RangeError('Missing IV');
  validateIv(chat, iv);
  return Array.from(iv, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export function decodeIv(chat: Chat, value: unknown): Uint8Array<ArrayBuffer> | null {
  if (chat.mode === 'ecb' && value === null) return null;
  const size = chat.cipher === 'rc5' ? 8 : 16;
  if (typeof value !== 'string' || value.length !== size * 2 || /[^0-9a-f]/.test(value)) {
    throw new RangeError('Invalid IV encoding');
  }
  const iv = new Uint8Array(size);
  for (let i = 0; i < size; i++) iv[i] = Number.parseInt(value.slice(i * 2, i * 2 + 2), 16);
  validateIv(chat, iv);
  return iv;
}

export async function encodeData(source: Blob, index: number): Promise<string> {
  const offset = index * fragmentBytes;
  const bytes = await source.slice(offset, offset + fragmentBytes).arrayBuffer();
  return btoa(String.fromCharCode(...new Uint8Array(bytes)));
}

export function decodeData(data: unknown, index: number, totalBytes: number): Blob {
  const size = Math.min(fragmentBytes, totalBytes - index * fragmentBytes);
  if (size < 0 || (size === 0 && index !== 0) || typeof data !== 'string'
    || data.length !== 4 * Math.ceil(size / 3)) {
    throw new RangeError('Invalid fragment length');
  }
  const binary = atob(data);
  if (binary.length !== size || btoa(binary) !== data) throw new RangeError('Invalid fragment encoding');
  return new Blob([Uint8Array.from(binary, (char) => char.charCodeAt(0))]);
}
