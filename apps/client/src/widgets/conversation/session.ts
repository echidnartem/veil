import type { ChatMessage, Content } from '../../entities/message';
import { bindChatSession, type Chat } from '../../features/chat-session';
import { bindCiphertextTransfer } from '../../features/ciphertext-transfer';
import { createIvGenerator, transform } from './crypto';
import { decodeMessage, encodeMessage, maxCiphertext } from './frame';

export type Status = 'connecting' | 'waiting' | 'ready' | 'offline';
export type Operation = 'outgoing' | 'receiving' | 'decrypting';
export interface Progress {
  stage: 'Encrypting' | 'Sending' | 'Receiving' | 'Decrypting';
  done: number;
  total: number;
}

interface Callbacks {
  onStatus(state: Status): void;
  onMessage(message: ChatMessage): void;
  onProgress(operation: Operation, progress: Progress | null): void;
  onError(message: string): void;
  onClose(code: number): void;
}

interface Pending {
  ciphertext: Blob;
  iv: Uint8Array | null;
  key: Uint8Array;
  createdAt: number;
}

export function connectChat(chat: Chat, userId: string, callbacks: Callbacks) {
  if (userId !== chat.creatorId && userId !== chat.contactId) throw new Error('Not a chat participant.');
  const peerId = userId === chat.creatorId ? chat.contactId : chat.creatorId;
  const socket = new WebSocket(`/ws/chats/${chat.id}`);
  let ended = false;
  let session: { key: Uint8Array; nextIv: ReturnType<typeof createIvGenerator> } | null = null;
  let outgoing: AbortController | undefined;
  let decrypting: AbortController | undefined;
  const pending: Pending[] = [];
  let queuedBytes = 0;

  function endExchange() {
    session = null;
    outgoing?.abort();
    outgoing = undefined;
    callbacks.onProgress('outgoing', null);
    callbacks.onProgress('receiving', null);
  }

  const releaseKey = bindChatSession(socket, chat, userId, (key) => {
    if (ended) return;
    if (key) {
      session = { key, nextIv: createIvGenerator(chat, userId) };
      callbacks.onStatus('ready');
    } else {
      endExchange();
      if (socket.readyState === socket.OPEN) callbacks.onStatus('waiting');
    }
  });

  const transfer = bindCiphertextTransfer(socket, chat, userId, {
    onProgress(done, total) {
      if (!session || !total || total + queuedBytes > maxCiphertext) {
        transfer.cancelIncoming();
        callbacks.onError('Cannot accept this message. Ask the sender to retry.');
        return;
      }
      callbacks.onProgress('receiving', { stage: 'Receiving', done, total });
    },
    onIncomingCancel(reason) {
      callbacks.onProgress('receiving', null);
      if (reason !== 'cancelled') callbacks.onError('Incoming transfer interrupted.');
    },
    onReceive(ciphertext, iv) {
      callbacks.onProgress('receiving', null);
      if (!session) return;
      // An acknowledged message belongs to this exchange even if the peer leaves before its turn.
      pending.push({ ciphertext, iv, key: session.key.slice(), createdAt: Date.now() });
      queuedBytes += ciphertext.size;
      if (!decrypting) void decryptNext();
    },
  });

  // Receipt and decryption can overlap. Process completed messages in arrival order.
  async function decryptNext() {
    const message = pending.shift();
    if (!message) return;
    const { ciphertext, iv, key, createdAt } = message;
    queuedBytes -= ciphertext.size;
    const job = new AbortController();
    decrypting = job;
    try {
      const frame = transform(ciphertext, chat, key, iv, true, job.signal, (done, total) => {
        if (!job.signal.aborted) callbacks.onProgress('decrypting', { stage: 'Decrypting', done, total });
      });
      // File processing copies the key into its worker job synchronously.
      key.fill(0);
      const { id, content } = await decodeMessage(await frame);
      job.signal.throwIfAborted();
      callbacks.onMessage({ ...content, id, accountId: userId, chatId: chat.id, senderId: peerId, createdAt });
    } catch {
      if (!job.signal.aborted) callbacks.onError('Cannot decrypt or read the incoming message.');
    } finally {
      if (decrypting === job) {
        decrypting = undefined;
        if (pending.length) void decryptNext();
        else callbacks.onProgress('decrypting', null);
      }
    }
  }

  async function send(content: Content, messageId: string) {
    if (!session || socket.readyState !== socket.OPEN) throw new Error('Wait for the chat key.');
    if (outgoing) throw new Error('Another message is being sent.');
    const { id, frame } = encodeMessage(content, messageId);
    const iv = session.nextIv();
    const job = new AbortController();
    outgoing = job;
    const progress = (stage: Progress['stage']) => (done: number, total: number) => {
      if (!job.signal.aborted) callbacks.onProgress('outgoing', { stage, done, total });
    };
    try {
      const ciphertext = await transform(frame, chat, session.key, iv, false, job.signal, progress('Encrypting'));
      job.signal.throwIfAborted();
      const onProgress = progress('Sending');
      onProgress(0, ciphertext.size);
      await transfer.send(ciphertext, iv, { signal: job.signal, onProgress });
      if (outgoing !== job) throw new DOMException('Chat session ended.', 'AbortError');
      callbacks.onMessage({
        ...content, id, accountId: userId, chatId: chat.id, senderId: userId, createdAt: Date.now(),
      });
    } finally {
      if (outgoing === job) {
        outgoing = undefined;
        callbacks.onProgress('outgoing', null);
      }
    }
  }

  function cancel(operation: Operation) {
    if (operation === 'outgoing') return outgoing?.abort();
    if (operation === 'decrypting') return decrypting?.abort();
    transfer.cancelIncoming();
    callbacks.onProgress('receiving', null);
  }

  function open() {
    callbacks.onStatus('waiting');
  }

  function stop() {
    if (ended) return;
    ended = true;
    socket.removeEventListener('open', open);
    releaseKey();
    endExchange();
    decrypting?.abort();
    decrypting = undefined;
    for (const message of pending) message.key.fill(0);
    pending.length = queuedBytes = 0;
    callbacks.onProgress('decrypting', null);
    transfer.dispose();
  }

  function close({ code }: CloseEvent) {
    stop();
    callbacks.onStatus('offline');
    callbacks.onClose(code);
  }

  function leave() {
    if (ended) return;
    stop();
    if (socket.readyState === socket.OPEN) socket.send(JSON.stringify({ type: 'leave' }));
    else socket.close();
  }

  function disconnect(target: string) {
    if (ended || socket.readyState !== socket.OPEN) return;
    if (userId !== chat.creatorId || ![userId, peerId, 'both'].includes(target)) {
      callbacks.onError('Cannot disconnect this participant.');
      return;
    }
    socket.send(JSON.stringify({ type: 'disconnect', target }));
  }

  function dispose() {
    socket.removeEventListener('close', close);
    stop();
    socket.close();
  }

  callbacks.onStatus('connecting');
  socket.addEventListener('open', open);
  socket.addEventListener('close', close, { once: true });
  return { send, cancel, leave, disconnect, dispose };
}
