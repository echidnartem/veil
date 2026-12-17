import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  ArrowUpRight, Check, LockKeyhole, LogOut, MessageCircle, MessagesSquare,
  Plus, Search, UserPlus, UsersRound, UserRoundMinus,
} from 'lucide-react';
import type { Chat } from '../../features/chat-session';
import { errorText, request, type User } from '../../shared/api';
import { Avatar, Brand, Notice } from '../../shared/ui';
import { Conversation } from '../../widgets/conversation';
import { DirectoryDialog, type Action } from './Dialogs';
import { useDirectory } from './use-directory';
import './messenger.css';

interface Props { user: User; onSignOut: () => void }

function lastChat(key: string) {
  try { return sessionStorage.getItem(key) ?? ''; }
  catch { return ''; }
}

function rememberChat(key: string, id: string) {
  try {
    if (id) sessionStorage.setItem(key, id);
    else sessionStorage.removeItem(key);
  } catch {
    // Blocked or full tab storage only prevents automatic rejoining on reload.
  }
}

function EmptyPanel({ hasChats, hasContacts, start }: {
  hasChats: boolean; hasContacts: boolean; start: () => void;
}) {
  return <section className="empty-panel">
    <div className="empty-symbol" aria-hidden="true">
      <MessagesSquare size={58} /><span><LockKeyhole size={21} /></span>
    </div>
    <h2>{hasChats ? 'Select a conversation' : 'Start a conversation'}</h2>
    <p>{hasChats ? 'Choose a chat from the list to view its history and connect.'
      : hasContacts ? 'Choose a contact and set up a private chat.' : 'Add someone by their login to start a private chat.'}</p>
    <button className="primary" onClick={start}>
      {hasContacts ? <><Plus size={18} />New chat</> : <><UserPlus size={18} />Find a contact</>}
    </button>
  </section>;
}

export function Messenger({ user, onSignOut }: Props) {
  const { data, error, refresh } = useDirectory(user, onSignOut);
  const [tab, setTab] = useState<'chats' | 'contacts'>('chats');
  const [action, setAction] = useState<Action>();
  const directory = useRef<{ action: Action | undefined; refresh: typeof refresh } | null>(null);
  const [notice, setNotice] = useState('');
  const [working, setWorking] = useState(false);
  const [search, setSearch] = useState('');
  const storageKey = 'veil.chat.' + user.id;
  const [selected, setSelected] = useState(() => lastChat(storageKey));
  const contacts = data?.contacts ?? [];
  const chats = data?.chats ?? [];
  const requests = data?.requests ?? [];
  const current = chats.find((chat) => chat.id === selected);
  const incoming = requests.filter((item) => item.recipient.id === user.id).length;
  const showChats = tab === 'chats';
  const term = search.trim().toLowerCase();
  const filtered = contacts.filter((contact) => contact.login.includes(term));
  const matching = chats.filter((chat) => peer(chat).includes(term) || chat.id.startsWith(term));

  useEffect(() => rememberChat(storageKey, selected), [selected, storageKey]);

  useLayoutEffect(() => {
    directory.current = { action, refresh };
    return () => { directory.current = null; };
  }, [action, refresh]);

  function peer(chat: Chat) {
    const id = user.id === chat.creatorId ? chat.contactId : chat.creatorId;
    return contacts.find((contact) => contact.id === id)?.login ?? 'Former contact ' + id.slice(0, 6);
  }

  function openTab(next: typeof tab) {
    setTab(next);
    setSearch('');
    setNotice('');
    void refresh();
  }

  function start() {
    const first = contacts[0];
    openTab(first ? 'chats' : 'contacts');
    setAction(first ? { type: 'create', contactId: first.id } : { type: 'add' });
  }

  function complete(chat?: Chat) {
    // A dismissed dialog can still finish a request after another one opens.
    void directory.current?.refresh();
    if (directory.current?.action !== action) return;
    setAction(undefined);
    setSearch('');
    if (chat) {
      setTab('chats');
      setSelected(chat.id);
    } else if (action?.type === 'close') setSelected('');
  }

  async function perform(path: string) {
    setWorking(true);
    setNotice('');
    try {
      await request(path, 'POST');
      if (path === '/auth/logout') {
        rememberChat(storageKey, '');
        onSignOut();
      } else await refresh();
    } catch (reason) {
      setNotice(errorText(reason));
    } finally {
      setWorking(false);
    }
  }

  return <main className={current ? 'messenger has-chat' : 'messenger'}>
    <aside className="directory">
      <div className="masthead">
        <Brand />
        <button className="icon create" aria-label={showChats ? 'Start conversation' : 'Add contact'}
          title={showChats ? 'Start conversation' : 'Add contact'}
          onClick={showChats ? start : () => setAction({ type: 'add' })}>
          {showChats ? <Plus /> : <UserPlus />}
        </button>
      </div>
      <nav className="tabs">
        <button aria-pressed={showChats} onClick={() => openTab('chats')}><MessageCircle size={17} />Chats</button>
        <button aria-pressed={!showChats} aria-label="Contacts" onClick={() => openTab('contacts')}>
          <UsersRound size={17} />Contacts{incoming > 0 && <span className="count">{incoming}</span>}
        </button>
      </nav>
      <div className="search">
        <Search size={17} />
        <input type="search" aria-label={showChats ? 'Search chats' : 'Search contacts'}
          placeholder={showChats ? 'Search chats' : 'Search contacts'} value={search}
          onChange={(event) => setSearch(event.target.value)} />
      </div>
      {error && <Notice>{error}</Notice>}
      {notice && <Notice dismiss={() => setNotice('')}>{notice}</Notice>}
      <section className="directory-list">
        {!data ? <p className="empty-list">Loading…</p> : showChats ? <>
          {matching.map((chat) => <button key={chat.id} className="person chat-link"
            aria-current={selected === chat.id} onClick={() => setSelected(chat.id)}>
            <Avatar name={peer(chat)} />
            <span className="person-info">
              <strong>{peer(chat)}</strong>
              <small>{chat.cipher.toUpperCase()} · {chat.mode.toUpperCase()} · #{chat.id.slice(0, 6)}</small>
            </span>
            <LockKeyhole size={15} />
          </button>)}
          {!matching.length && <div className="empty-list">
            <MessageCircle size={28} /><strong>{term ? 'No matching chats' : 'No chats yet'}</strong>
            {!term && <button className="text-button" onClick={start}>{contacts.length ? 'Create a chat' : 'Add your first contact'}</button>}
          </div>}
        </> : <>
          {requests.length > 0 && <h3>Requests</h3>}
          {requests.map(({ id, sender, recipient }) => {
            const sent = sender.id === user.id;
            const name = sent ? recipient.login : sender.login;
            return <div className="request" key={id}>
              <div className="person">
                <Avatar name={name} />
                <span className="person-info"><strong>{name}</strong>
                  <small>{sent ? 'Request sent' : 'Wants to connect'}</small></span>
              </div>
              {!sent && <div className="request-actions">
                <button className="primary" disabled={working} onClick={() => perform('/contacts/requests/' + id + '/accept')}>
                  <Check size={15} />Accept
                </button>
                <button className="secondary" disabled={working} onClick={() => perform('/contacts/requests/' + id + '/reject')}>Reject</button>
              </div>}
            </div>;
          })}
          <h3>Contacts · {contacts.length}</h3>
          {filtered.map((contact) => <div className="person" key={contact.id}>
            <Avatar name={contact.login} />
            <span className="person-info">
              <strong>{contact.login}</strong>
              <button className="text-button" onClick={() => setAction({ type: 'create', contactId: contact.id })}>
                Start chat <ArrowUpRight size={14} />
              </button>
            </span>
            <button className="icon" title="Remove contact" aria-label={'Remove ' + contact.login}
              onClick={() => setAction({ type: 'remove', user: contact })}><UserRoundMinus /></button>
          </div>)}
          {!filtered.length && <div className="empty-list">
            <UsersRound size={27} /><strong>{term ? 'No matching contacts' : 'No contacts yet'}</strong>
            {!term && <button className="text-button" onClick={() => setAction({ type: 'add' })}>Send a request</button>}
          </div>}
        </>}
      </section>
      <div className="profile person">
        <Avatar name={user.login} />
        <span className="person-info"><strong>{user.login}</strong><small>Signed in</small></span>
        <button className="icon" title="Sign out" aria-label="Sign out" disabled={working}
          onClick={() => perform('/auth/logout')}><LogOut /></button>
      </div>
    </aside>
    {current ? <Conversation key={current.id} chat={current} name={peer(current)} userId={user.id}
      onLeave={() => { setSelected(''); void refresh(); }}
      onCloseChat={() => setAction({ type: 'close', chatId: current.id })} />
      : <EmptyPanel hasChats={chats.length > 0} hasContacts={contacts.length > 0} start={start} />}
    {action && <DirectoryDialog action={action} contacts={contacts} close={() => setAction(undefined)} complete={complete} />}
  </main>;
}
