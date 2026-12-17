import { useCallback, useEffect, useState } from 'react';

import type { ChatMessage } from './message';
import { readPage, storeMessage } from './storage';

interface History {
  accountId: string;
  chatId: string;
  messages: ChatMessage[];
  before?: ChatMessage;
  loading: boolean;
  hasMore: boolean;
  error: string | null;
}

function empty(accountId: string, chatId: string): History {
  return { accountId, chatId, messages: [], loading: !!accountId && !!chatId, hasMore: false, error: null };
}

function merge(current: ChatMessage[], added: ChatMessage[]) {
  const unique = new Map<string, ChatMessage>();
  for (const message of [...added, ...current]) {
    unique.set(JSON.stringify([message.senderId, message.id]), message);
  }
  // Match the index order even when several messages have the same timestamp.
  return [...unique.values()].sort((a, b) => {
    if (a.createdAt !== b.createdAt) return a.createdAt - b.createdAt;
    if (a.senderId !== b.senderId) return a.senderId < b.senderId ? -1 : 1;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
}

export function useHistory(accountId: string, chatId: string) {
  const [stored, setHistory] = useState(() => empty(accountId, chatId));
  // Reset during render so a new chat never displays the previous conversation.
  const history = stored.accountId === accountId && stored.chatId === chatId ? stored : empty(accountId, chatId);
  if (history !== stored) setHistory(history);
  const { messages, before, loading, hasMore, error } = history;

  const update = useCallback((change: (current: History) => History) => {
    setHistory((current) => current.accountId === accountId && current.chatId === chatId
      ? change(current)
      : current);
  }, [accountId, chatId]);

  useEffect(() => {
    if (!loading) return;
    let active = true;
    readPage(accountId, chatId, before).then((page) => {
      if (!active) return;
      update((current) => ({
        ...current,
        messages: merge(current.messages, page.messages),
        // A concurrent save may sort before this page. Advance only by the page we read.
        before: page.messages.at(-1),
        hasMore: page.hasMore,
        loading: false,
      }));
    }, () => {
      if (!active) return;
      update((current) => ({
        ...current, loading: false, error: 'Cannot load chat history. Allow site storage in your browser.',
      }));
    });
    return () => { active = false; };
  }, [accountId, chatId, before, loading, update]);

  const save = useCallback(async (message: ChatMessage) => {
    if (!accountId || !chatId || message.accountId !== accountId || message.chatId !== chatId) {
      throw new Error('Message belongs to a different account or chat.');
    }
    let failure: string | null = null;
    try {
      message = await storeMessage(message);
    } catch (cause) {
      failure = cause instanceof DOMException && cause.name === 'QuotaExceededError'
        ? 'Browser storage is full. This message was not saved.'
        : 'Cannot save this message. Allow site storage in your browser.';
    }
    update((current) => ({
      ...current, messages: merge(current.messages, [message]), error: failure ?? current.error,
    }));
    if (failure) throw new Error(failure);
  }, [accountId, chatId, update]);

  const loadMore = useCallback(() => {
    update((current) => current.hasMore && !current.loading ? { ...current, loading: true } : current);
  }, [update]);

  return { messages, loading, error, save, hasMore, loadMore };
}
