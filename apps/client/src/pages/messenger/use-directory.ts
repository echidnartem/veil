import { useCallback, useEffect, useRef, useState } from 'react';
import type { Chat } from '../../features/chat-session';
import { ApiError, errorText, request, type ContactRequest, type User } from '../../shared/api';

interface Directory {
  contacts: User[];
  requests: ContactRequest[];
  chats: Chat[];
}

export function useDirectory(user: User, onSignOut: () => void) {
  const [data, setData] = useState<Directory>();
  const [error, setError] = useState('');
  const version = useRef(0);
  const pending = useRef(false);

  const refresh = useCallback(async () => {
    const current = ++version.current;
    pending.current = true;
    try {
      const [account, contacts, requests, chats] = await Promise.all([
        request<User>('/auth/me'), request<User[]>('/contacts'),
        request<ContactRequest[]>('/contacts/requests'), request<Chat[]>('/chats'),
      ]);
      if (version.current !== current) return;
      if (account.id !== user.id) return onSignOut();
      setData({ contacts, requests, chats });
      setError('');
    } catch (reason) {
      if (version.current !== current) return;
      if (reason instanceof ApiError && reason.status === 401) onSignOut();
      else setError(errorText(reason));
    } finally {
      if (version.current === current) pending.current = false;
    }
  }, [user.id, onSignOut]);

  useEffect(() => {
    void refresh();
    const poll = () => { if (!pending.current) void refresh(); };
    const timer = window.setInterval(poll, 3000);
    window.addEventListener('focus', poll);
    return () => {
      version.current++;
      window.clearInterval(timer);
      window.removeEventListener('focus', poll);
    };
  }, [refresh]);

  return { data, refresh, error };
}
