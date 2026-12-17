import { pendingChatKey, type Chat } from '../chat-session';
import { decodeData, decodeIv, encodeData, encodeIv, fragmentBytes, validSize } from './protocol';

const ackTimeout = 5000;
const maxAttempts = 3;

export interface TransferHandlers {
  onReceive(ciphertext: Blob, iv: Uint8Array<ArrayBuffer> | null): void;
  onProgress?(receivedBytes: number, totalBytes: number): void;
  onIncomingCancel?(reason: string): void;
}

export interface SendOptions {
  signal?: AbortSignal;
  onProgress?: (acknowledgedBytes: number, totalBytes: number) => void;
}

interface Outgoing {
  acknowledge(index: unknown): void;
  stop(reason: unknown, notify?: boolean): void;
}

interface Incoming {
  totalBytes: number;
  iv: Uint8Array<ArrayBuffer> | null;
  encodedIv: unknown;
  next: number;
  parts: Blob[] | null;
  waitingForKey?: boolean;
}

function transferError(reason: unknown = 'cancelled') {
  if (reason === 'timeout') return new DOMException('Transfer timed out', 'TimeoutError');
  if (reason === 'unavailable') return new DOMException('Delivery unavailable', 'NetworkError');
  return new DOMException('Transfer cancelled', 'AbortError');
}

export function bindCiphertextTransfer(
  socket: WebSocket,
  chat: Chat,
  userId: string,
  handlers: TransferHandlers,
) {
  if (userId !== chat.creatorId && userId !== chat.contactId) {
    throw new RangeError('The current user is not a chat participant');
  }
  const peerId = userId === chat.creatorId ? chat.contactId : chat.creatorId;
  let exchangeId: string | null = null;
  let outgoingId = 0;
  let incomingId = 0;
  let outgoing: Outgoing | undefined;
  let incoming: Incoming | undefined;

  function cancel(transferId: number, direction: 'incoming' | 'outgoing') {
    if (socket.readyState === socket.OPEN) {
      socket.send(JSON.stringify({ type: 'cancel-transfer', exchangeId, transferId, direction }));
    }
  }

  function cancelIncoming() {
    if (!incoming?.parts) return;
    incoming = undefined;
    cancel(incomingId, 'incoming');
  }

  async function send(ciphertext: Blob, iv: Uint8Array | null, options: SendOptions = {}): Promise<void> {
    const { signal, onProgress } = options;
    signal?.throwIfAborted();
    if (!exchangeId || socket.readyState !== socket.OPEN) throw new Error('Chat peer is not connected');
    if (outgoing) throw new Error('An outgoing transfer is already active');
    if (outgoingId === Number.MAX_SAFE_INTEGER) throw new RangeError('Transfer IDs exhausted');
    const totalBytes = ciphertext.size;
    if (!validSize(totalBytes)) throw new RangeError('Invalid ciphertext size');
    const encodedIv = encodeIv(chat, iv);
    const transferId = ++outgoingId;

    return new Promise<void>((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      let index = 0;
      const transfer = { acknowledge, stop };
      outgoing = transfer;

      function finish() {
        clearTimeout(timer);
        signal?.removeEventListener('abort', abort);
        outgoing = undefined;
      }

      function stop(reason: unknown, notify = false) {
        if (outgoing !== transfer) return;
        finish();
        reject(reason);
        if (notify) cancel(transferId, 'outgoing');
      }

      function abort() {
        stop(signal?.reason, true);
      }

      async function next() {
        const data = await encodeData(ciphertext, index);
        if (outgoing !== transfer) return;
        const frame = JSON.stringify({
          type: 'fragment', exchangeId, transferId, index, totalBytes, iv: encodedIv, data,
        });
        let attempts = 0;
        function attempt() {
          if (attempts === maxAttempts) {
            stop(new DOMException('Fragment acknowledgment timed out', 'TimeoutError'), true);
            return;
          }
          attempts++;
          timer = setTimeout(attempt, ackTimeout);
          try {
            socket.send(frame);
          } catch (error) {
            stop(error);
          }
        }
        attempt();
      }

      function acknowledge(confirmed: unknown) {
        if (timer === undefined || confirmed !== index) return;
        clearTimeout(timer);
        timer = undefined;
        index++;
        const sent = Math.min(index * fragmentBytes, totalBytes);
        if (sent === totalBytes) {
          // Delivery is final even if the progress callback aborts the signal.
          finish();
          resolve();
        }
        try {
          onProgress?.(sent, totalBytes);
        } catch (error) {
          stop(error, true);
          return;
        }
        if (outgoing !== transfer) return;
        void next().catch((error) => stop(error, true));
      }

      signal?.addEventListener('abort', abort, { once: true });
      void next().catch((error) => stop(error, true));
    });
  }

  async function accept(event: Record<string, unknown>, transferId: number) {
    if (!exchangeId) return;
    if (transferId < incomingId || (transferId === incomingId && !incoming)) return;
    if (transferId > incomingId) {
      if (incoming?.parts) return cancel(transferId, 'incoming');
      incomingId = transferId;
      incoming = undefined;
    }

    const { index, totalBytes, iv, data } = event;
    let complete: Blob | undefined;
    try {
      if (!incoming) {
        if (index !== 0 || !validSize(totalBytes)) throw new Error('Invalid first fragment');
        incoming = { totalBytes, iv: decodeIv(chat, iv), encodedIv: iv, next: 0, parts: [] };
        const pending = pendingChatKey(socket, exchangeId);
        if (pending) {
          const current = incoming;
          current.waitingForKey = true;
          const ready = await pending;
          if (incoming !== current || socket.readyState !== socket.OPEN) return;
          if (!ready) return cancelIncoming();
          current.waitingForKey = false;
        }
      } else if (incoming.waitingForKey) {
        // Retries of the first fragment must wait for the same key.
        return;
      }
      if (typeof index !== 'number' || !Number.isSafeInteger(index) || index < 0 || index > incoming.next
        || totalBytes !== incoming.totalBytes || iv !== incoming.encodedIv) {
        throw new Error('Inconsistent fragment');
      }
      const part = decodeData(data, index, incoming.totalBytes);
      if (index === incoming.next && incoming.parts) {
        const current = incoming;
        incoming.parts.push(part);
        incoming.next++;
        const received = Math.min(incoming.next * fragmentBytes, incoming.totalBytes);
        handlers.onProgress?.(received, incoming.totalBytes);
        if (incoming !== current) return;
        if (received === incoming.totalBytes) {
          complete = new Blob(incoming.parts);
          // Keep only the receipt so a retried final fragment is acknowledged once more.
          incoming.parts = null;
        }
      }
      socket.send(JSON.stringify({ type: 'fragment-ack', exchangeId, transferId, index }));
    } catch {
      incoming = undefined;
      cancel(transferId, 'incoming');
      handlers.onIncomingCancel?.('invalid_fragment');
      return;
    }
    if (complete) handlers.onReceive(complete, incoming.iv);
  }

  function presence({ userIds, exchangeId: id }: Record<string, unknown>) {
    const next = Array.isArray(userIds) && userIds.length === 2 && userIds.includes(userId)
      && userIds.includes(peerId) && typeof id === 'string' && id ? id : null;
    if (exchangeId === next) return;
    outgoing?.stop(transferError());
    incoming = undefined;
    incomingId = outgoingId = 0;
    exchangeId = next;
  }

  function receive({ data }: MessageEvent) {
    if (typeof data !== 'string') return;
    let event: Record<string, unknown>;
    try {
      event = JSON.parse(data);
    } catch {
      return;
    }
    if (!event || typeof event !== 'object') return;
    if (event.type === 'presence' && event.chatId === chat.id) return presence(event);
    if (!exchangeId || event.exchangeId !== exchangeId) return;
    const { type, transferId, direction } = event;
    if (typeof transferId !== 'number' || !Number.isSafeInteger(transferId) || transferId < 1) return;
    if (type === 'fragment' && event.userId === peerId) {
      void accept(event, transferId);
    } else if (type === 'fragment-ack' && transferId === outgoingId) {
      outgoing?.acknowledge(event.index);
    } else if (type === 'transfer-cancelled') {
      if (direction === 'outgoing' && transferId === outgoingId) outgoing?.stop(transferError(event.reason));
      if (direction === 'incoming' && (transferId === incomingId || (!incoming?.parts && transferId > incomingId))) {
        const interrupted = !!incoming?.parts;
        incomingId = transferId;
        incoming = undefined;
        if (interrupted) handlers.onIncomingCancel?.(String(event.reason));
      }
    }
  }

  function dispose() {
    socket.removeEventListener('message', receive);
    socket.removeEventListener('close', dispose);
    socket.removeEventListener('error', dispose);
    outgoing?.stop(transferError(), true);
    cancelIncoming();
    incoming = undefined;
    exchangeId = null;
  }

  socket.addEventListener('message', receive);
  socket.addEventListener('close', dispose);
  socket.addEventListener('error', dispose);
  return { send, cancelIncoming, dispose };
}
