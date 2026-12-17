import { useState, type FormEvent } from 'react';
import type { Chat } from '../../features/chat-session';
import { errorText, request, type User } from '../../shared/api';
import { Dialog, Notice } from '../../shared/ui';

type Action =
  | { type: 'add' }
  | { type: 'create'; contactId: string }
  | { type: 'remove'; user: User }
  | { type: 'close'; chatId: string };

interface Props {
  action: Action;
  contacts: User[];
  close: () => void;
  complete: (chat?: Chat) => void;
}

const labels = { add: 'Add contact', create: 'Create chat', remove: 'Remove contact', close: 'Close chat' };
const modes = ['ctr', 'cbc', 'pcbc', 'cfb', 'ofb', 'random-delta', 'ecb'];

export function DirectoryDialog({ action, contacts, close, complete }: Props) {
  const [contactId, setContactId] = useState(action.type === 'create' ? action.contactId : '');
  const [mode, setMode] = useState('ctr');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const padded = ['ecb', 'cbc', 'pcbc'].includes(mode);
  const danger = action.type === 'remove' || action.type === 'close';
  const title = labels[action.type];
  const disabled = busy || (action.type === 'create' && !contactId);

  // A directory refresh can remove the selected option while this form is open.
  if (contactId && !contacts.some((contact) => contact.id === contactId)) setContactId('');

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (disabled) return;
    const data = new FormData(event.currentTarget);
    setBusy(true);
    try {
      if (action.type === 'create') {
        const chat = await request<Chat>('/chats', 'POST', {
          contactId, cipher: data.get('cipher'), mode,
          padding: padded ? data.get('padding') : undefined,
        });
        complete(chat);
        return;
      }
      if (action.type === 'add') await request('/contacts/requests', 'POST', { login: data.get('login') });
      if (action.type === 'remove') await request('/contacts/' + action.user.id, 'DELETE');
      if (action.type === 'close') await request('/chats/' + action.chatId + '/close', 'POST');
      complete();
    } catch (reason) {
      setError(errorText(reason));
      setBusy(false);
    }
  }

  return <Dialog title={title} close={close}>
    <form onSubmit={submit}>
      {action.type === 'add' && <label>Login
        <input required name="login" placeholder="Enter their login" autoComplete="off" autoFocus />
      </label>}
      {action.type === 'remove' && <p>Remove <strong>{action.user.login}</strong> from your contacts? Your existing chats will stay open.</p>}
      {action.type === 'close' && <p>Both participants will be disconnected. You won’t be able to rejoin this chat.</p>}
      {action.type === 'create' && <>
        <label>Contact<select name="contactId" value={contactId} onChange={(event) => setContactId(event.target.value)} required>
          <option value="" disabled>Choose a contact</option>
          {contacts.map((user) => <option key={user.id} value={user.id}>{user.login}</option>)}
        </select></label>
        <div className="settings-row">
          <label>Cipher<select name="cipher" defaultValue="rc6">
            <option value="rc6">RC6</option><option value="rc5">RC5</option>
          </select></label>
          <label>Mode<select value={mode} onChange={(event) => setMode(event.target.value)}>
            {modes.map((name) => <option value={name} key={name}>
              {name === 'random-delta' ? 'Random Delta' : name.toUpperCase()}
            </option>)}
          </select></label>
        </div>
        {padded && <label>Padding<select name="padding" defaultValue="pkcs7">
          <option value="pkcs7">PKCS7</option><option value="zeros">Zeros</option>
          <option value="ansi-x923">ANSI X9.23</option><option value="iso10126">ISO 10126</option>
        </select></label>}
        <small>Chat settings are permanent. Both participants must join to exchange messages.</small>
      </>}
      {error && <Notice>{error}</Notice>}
      <div className="dialog-actions">
        <button type="button" className="secondary" onClick={close}>Cancel</button>
        <button className={danger ? 'negative' : 'primary'} disabled={disabled}>
          {action.type === 'add' ? 'Send request' : title}
        </button>
      </div>
    </form>
  </Dialog>;
}

export type { Action };
