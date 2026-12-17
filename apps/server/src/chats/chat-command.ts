import type { ChatSettings } from './chat-settings.js';

export const fragmentBytes = 49_152;
export const maxFrameBytes = 65 * 1024;
const exchangeIdPattern = /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/;

interface TransferId {
  exchangeId: string;
  transferId: number;
}

export interface Fragment extends TransferId {
  type: 'fragment';
  index: number;
  totalBytes: number;
  iv: string | null;
  data: string;
}

export type TransferCommand =
  | Fragment
  | (TransferId & { type: 'fragment-ack'; index: number })
  | (TransferId & { type: 'cancel-transfer'; direction: 'incoming' | 'outgoing' });

export type ChatCommand =
  | TransferCommand
  | { type: 'leave' }
  | { type: 'disconnect'; target: string }
  | { type: 'key-exchange'; exchangeId: string; publicValue: string };

function validIv(iv: unknown, { cipher, mode }: ChatSettings): iv is string | null {
  if (mode === 'ecb') return iv === null;
  if (typeof iv !== 'string' || iv.length !== (cipher === 'rc5' ? 16 : 32) || /[^0-9a-f]/.test(iv)) return false;
  return mode !== 'random-delta' || /[13579bdf]$/.test(iv);
}

function transferCommand(message: Record<string, unknown>, chat: ChatSettings): TransferCommand | undefined {
  const { type, exchangeId, transferId, index, totalBytes, iv, data, direction } = message;
  if (typeof exchangeId !== 'string' || !exchangeIdPattern.test(exchangeId)
    || typeof transferId !== 'number' || !Number.isSafeInteger(transferId) || transferId <= 0) return;
  const fields = Object.keys(message).length;
  if (type === 'cancel-transfer' && fields === 4 && (direction === 'incoming' || direction === 'outgoing')) {
    return { type, exchangeId, transferId, direction };
  }
  if (typeof index !== 'number' || !Number.isSafeInteger(index) || index < 0) return;
  if (type === 'fragment-ack' && fields === 4) return { type, exchangeId, transferId, index };
  if (type !== 'fragment' || fields !== 7 || !validIv(iv, chat)
    || typeof totalBytes !== 'number' || !Number.isSafeInteger(totalBytes) || totalBytes < 0
    || totalBytes > 2 ** 32 || typeof data !== 'string') return;
  const length = Math.min(fragmentBytes, totalBytes - index * fragmentBytes);
  if (length < 0 || (length === 0 && index !== 0) || data.length !== 4 * Math.ceil(length / 3)) return;
  const bytes = Buffer.from(data, 'base64');
  if (bytes.length !== length || bytes.toString('base64') !== data) return;
  return { type, exchangeId, transferId, index, totalBytes, iv, data };
}

export function parseChatCommand(data: string, chat: ChatSettings): ChatCommand | undefined {
  let message: unknown;
  try {
    message = JSON.parse(data);
  } catch {
    return;
  }
  if (!message || typeof message !== 'object' || !('type' in message)) return;
  if (message.type !== 'fragment' && Buffer.byteLength(data) > 1024) return;
  if (message.type === 'fragment' || message.type === 'fragment-ack' || message.type === 'cancel-transfer') {
    return transferCommand(message, chat);
  }
  if (message.type === 'leave') return { type: 'leave' };
  if (message.type === 'disconnect' && 'target' in message && typeof message.target === 'string') {
    return { type: 'disconnect', target: message.target };
  }
  if (message.type !== 'key-exchange' || Object.keys(message).length !== 3
    || !('exchangeId' in message) || !('publicValue' in message)) return;

  const { exchangeId, publicValue } = message;
  // Clients validate the group. The relay only accepts fixed-width ffdhe3072 values.
  if (typeof exchangeId !== 'string' || !exchangeIdPattern.test(exchangeId)) return;
  if (typeof publicValue !== 'string' || !/^[\da-f]{768}$/.test(publicValue) || /^0+[01]$/.test(publicValue)) return;
  return { type: 'key-exchange', exchangeId, publicValue };
}
