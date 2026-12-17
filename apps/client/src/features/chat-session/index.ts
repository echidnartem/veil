import {
  createKeyExchange,
  type CipherId,
  type KeyExchange,
  type ModeId,
  type PaddingScheme,
} from '@veil/crypto';

export interface Chat {
  id: string;
  creatorId: string;
  contactId: string;
  cipher: CipherId;
  mode: ModeId;
  padding: PaddingScheme | null;
  status?: 'open' | 'closed';
}

interface Session {
  id: string;
  exchange: KeyExchange;
  received: boolean;
  key?: Uint8Array<ArrayBuffer>;
}

// The peer's public value arrives before its first fragment, but HKDF can still be running.
const pendingKeys = new WeakMap<WebSocket, { id: string; ready: Promise<boolean> }>();

export function pendingChatKey(socket: WebSocket, exchangeId: string) {
  const pending = pendingKeys.get(socket);
  return pending?.id === exchangeId ? pending.ready : undefined;
}

export function bindChatSession(
  socket: WebSocket,
  chat: Chat,
  userId: string,
  onKeyChange: (key: Uint8Array<ArrayBuffer> | null) => void,
): () => void {
  const { id: chatId, creatorId, contactId, cipher, mode, padding } = chat;
  if (userId !== creatorId && userId !== contactId) {
    throw new RangeError('The current user is not a chat participant');
  }
  const peerId = userId === creatorId ? contactId : creatorId;
  let active: Session | undefined;
  let disposed = false;

  function clear() {
    if (!active) return;
    const previous = active;
    active = undefined;
    pendingKeys.delete(socket);
    if (previous.key) previous.key.fill(0);
    else previous.exchange.destroy();
    onKeyChange(null);
  }

  function dispose() {
    disposed = true;
    socket.removeEventListener('message', receive);
    socket.removeEventListener('close', dispose);
    socket.removeEventListener('error', dispose);
    clear();
  }

  function fail() {
    dispose();
    socket.close(4004, 'Key exchange failed');
  }

  function presence(userIds: unknown, exchangeId: unknown) {
    if (!Array.isArray(userIds) || userIds.length !== 2 || !userIds.includes(userId)
      || !userIds.includes(peerId) || typeof exchangeId !== 'string' || !exchangeId) {
      clear();
      return;
    }
    if (active?.id === exchangeId) return;
    clear();
    if (disposed || socket.readyState !== socket.OPEN) return;
    try {
      const exchange = createKeyExchange();
      active = { id: exchangeId, exchange, received: false };
      socket.send(JSON.stringify({ type: 'key-exchange', exchangeId, publicValue: exchange.publicValue }));
    } catch {
      fail();
    }
  }

  async function derive(session: Session, publicValue: string): Promise<boolean> {
    session.received = true;
    try {
      const key = await session.exchange.deriveKey(publicValue, {
        chatId, exchangeId: session.id, creatorId, contactId, userId, cipher, mode, padding,
      });
      // A participant may have left or rejoined while derivation was in progress.
      if (active !== session || socket.readyState !== socket.OPEN) {
        key.fill(0);
        return false;
      }
      session.exchange.destroy();
      session.key = key;
      onKeyChange(key);
      return active === session;
    } catch {
      if (active === session) fail();
      return false;
    } finally {
      if (active === session) pendingKeys.delete(socket);
    }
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
    if (event.type === 'presence' && event.chatId === chatId) {
      presence(event.userIds, event.exchangeId);
    } else if (event.type === 'key-exchange' && active && !active.received
      && event.exchangeId === active.id && event.userId === peerId) {
      if (typeof event.publicValue !== 'string') return fail();
      pendingKeys.set(socket, { id: active.id, ready: derive(active, event.publicValue) });
    }
  }

  socket.addEventListener('message', receive);
  socket.addEventListener('close', dispose);
  socket.addEventListener('error', dispose);
  return dispose;
}
