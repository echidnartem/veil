import type { ChatMessage } from './message';

const pageSize = 40;

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('veil-history', 1);
    request.onupgradeneeded = () => {
      const store = request.result.createObjectStore('messages', {
        keyPath: ['accountId', 'chatId', 'senderId', 'id'],
      });
      store.createIndex('byChat', ['accountId', 'chatId', 'createdAt', 'senderId', 'id']);
    };
    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve(request.result);
    request.onblocked = () => {
      request.onsuccess = () => request.result.close();
      reject(new Error('History database blocked'));
    };
  });
}

async function transaction<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => T): Promise<T> {
  const db = await openDatabase();
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction('messages', mode, { durability: mode === 'readwrite' ? 'strict' : 'default' });
      tx.onabort = () => reject(tx.error);
      const result = run(tx.objectStore('messages'));
      tx.oncomplete = () => resolve(result);
    });
  } finally {
    db.close();
  }
}

export async function storeMessage(message: ChatMessage): Promise<ChatMessage> {
  const { accountId, chatId, senderId, id } = message;
  const existing = await transaction('readwrite', (store) => {
    // Check and insert in one transaction. A retry must preserve the first saved message.
    const request = store.get([accountId, chatId, senderId, id]);
    request.onsuccess = () => {
      if (!request.result) store.add(message);
    };
    return request;
  });
  return existing.result ?? message;
}

export function readPage(accountId: string, chatId: string, before?: ChatMessage) {
  return transaction('readonly', (store) => {
    const start = [accountId, chatId];
    const end = before
      ? [...start, before.createdAt, before.senderId, before.id]
      : [...start, Infinity];
    const range = IDBKeyRange.bound(start, end, false, true);
    const request = store.index('byChat').openCursor(range, 'prev');
    const page = { messages: [] as ChatMessage[], hasMore: false };
    request.onsuccess = () => {
      const cursor = request.result;
      if (!cursor) return;
      if (page.messages.length === pageSize) {
        page.hasMore = true;
        return;
      }
      page.messages.push(cursor.value);
      cursor.continue();
    };
    return page;
  });
}
