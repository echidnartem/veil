import { useEffect, useRef, useState, type FormEvent } from 'react';
import {
  ArrowLeft, ArrowUp, Ellipsis, File, LoaderCircle, LockKeyhole, LogOut, Paperclip,
  RefreshCw, Trash2, UserMinus, UsersRound, X,
} from 'lucide-react';
import type { Chat } from '../../features/chat-session';
import { useHistory } from '../../entities/message';
import { errorText } from '../../shared/api';
import { Avatar, Notice } from '../../shared/ui';
import { Messages, sizeLabel } from './Messages';
import { connectChat, type Operation, type Progress, type Status } from './session';
import './conversation.css';

interface Props {
  chat: Chat;
  userId: string;
  name: string;
  onLeave: () => void;
  onCloseChat: () => void;
}

const statuses = { connecting: 'Connecting…', waiting: 'Waiting for peer', ready: 'Encrypted', offline: 'Disconnected' };

export function Conversation({ chat, userId, name, onLeave, onCloseChat }: Props) {
  const history = useHistory(userId, chat.id);
  // A directory refresh replaces the chat object. Only a new chat ID remounts this widget.
  const [settings] = useState(chat);
  const [attempt, setAttempt] = useState(0);
  const [status, setStatus] = useState<Status>('connecting');
  const [progress, setProgress] = useState<Partial<Record<Operation, Progress | null>>>({});
  const [busy, setBusy] = useState(false);
  const [text, setText] = useState('');
  const [file, setFile] = useState<File>();
  const [error, setError] = useState('');
  const [menu, setMenu] = useState(false);
  const connection = useRef<ReturnType<typeof connectChat> | null>(null);
  const picker = useRef<HTMLInputElement>(null);
  const composer = useRef<HTMLTextAreaElement>(null);
  // A lost final acknowledgment can leave a copy with the peer. Retry the same draft under its original ID.
  const draftId = useRef<string | null>(null);
  const leave = useRef(onLeave);
  leave.current = onLeave;
  const ready = status === 'ready';
  const { save } = history;

  useEffect(() => {
    const live = connectChat(settings, userId, {
      onStatus: setStatus,
      onProgress: (operation, value) => setProgress((current) => ({ ...current, [operation]: value })),
      onMessage: (message) => { void save(message).catch(() => {}); },
      onError: setError,
      onClose(code) {
        if ([1000, 4001, 4002, 4003].includes(code)) leave.current();
        else setError(code === 4004 ? 'Key exchange failed. Try joining again.'
          : 'Connection lost. Rejoin this chat to keep messaging.');
      },
    });
    connection.current = live;
    return () => {
      connection.current = null;
      live.dispose();
    };
  }, [settings, userId, save, attempt]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    const live = connection.current;
    if (!live || !ready || busy || (!file && !text.trim())) return;
    setBusy(true);
    setError('');
    try {
      draftId.current ??= crypto.randomUUID();
      await live.send(file ? { kind: 'file', file } : { kind: 'text', text }, draftId.current);
      draftId.current = null;
      if (file) setFile(undefined);
      else {
        setText('');
        if (composer.current) composer.current.style.height = '';
      }
    } catch (reason) {
      setError(reason instanceof DOMException && reason.name === 'AbortError'
        ? 'Transfer cancelled. Send again to retry.' : errorText(reason));
    } finally {
      setBusy(false);
      if (!file) requestAnimationFrame(() => composer.current?.focus());
    }
  }

  function leaveChat() {
    connection.current?.leave();
    onLeave();
  }

  return <section className="conversation">
    <header className="chat-header">
      <button className="icon back" aria-label="Back to chats" onClick={leaveChat}><ArrowLeft /></button>
      <Avatar name={name} />
      <div className="chat-title">
        <h2>{name}</h2>
        <span className={'status ' + status} role="status">{statuses[status]}</span>
      </div>
      <span className="settings-badge">
        <LockKeyhole size={14} />{chat.cipher.toUpperCase()} · {chat.mode.toUpperCase()}
        {chat.padding && ' · ' + chat.padding.toUpperCase()}
      </span>
      <div className="chat-actions" onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) setMenu(false);
      }} onKeyDown={(e) => { if (e.key === 'Escape') setMenu(false); }}>
        <button className="icon" aria-label="Chat actions" aria-expanded={menu} onClick={() => setMenu(!menu)}>
          <Ellipsis />
        </button>
        {menu && <div className="action-menu" onClick={() => setMenu(false)}>
          <small>{chat.cipher.toUpperCase()} · {chat.mode.toUpperCase()} · #{chat.id.slice(0, 6)}</small>
          <button onClick={leaveChat}><LogOut />Leave chat</button>
          {userId === chat.creatorId && <>
            <button disabled={!ready} onClick={() => connection.current?.disconnect(chat.contactId)}>
              <UserMinus />Disconnect peer
            </button>
            <button disabled={!ready} onClick={() => connection.current?.disconnect('both')}>
              <UsersRound />Disconnect both
            </button>
          </>}
          <button className="danger" onClick={onCloseChat}><Trash2 />Close chat</button>
        </div>}
      </div>
    </header>
    <Messages history={history} report={setError} />
    <div className="composer-area">
      {history.error && <Notice>{history.error}</Notice>}
      {error && <Notice dismiss={() => setError('')}>{error}</Notice>}
      {(['receiving', 'decrypting', 'outgoing'] as const).map((operation) => {
        const task = progress[operation];
        if (!task) return null;
        const percent = Math.round(100 * task.done / Math.max(1, task.total));
        return <div className="progress" key={operation}>
          <span>{task.stage} · {percent}%</span>
          <progress aria-label={task.stage} value={task.done} max={task.total || 1} />
          <button className="icon" aria-label={'Cancel ' + task.stage.toLowerCase()}
            onClick={() => connection.current?.cancel(operation)}><X /></button>
        </div>;
      })}
      {status === 'offline' ? <button className="primary rejoin" onClick={() => {
        setError('');
        setAttempt(attempt + 1);
      }}><RefreshCw size={17} />Rejoin chat</button> :
        <form className="composer" onSubmit={submit}>
          <input ref={picker} type="file" hidden onChange={(event) => {
            const selected = event.target.files?.[0];
            event.target.value = '';
            if (selected) {
              draftId.current = null;
              setFile(selected);
              setError('');
            }
          }} />
          <button type="button" className="icon" aria-label="Attach file" title="Attach file"
            disabled={busy} onClick={() => picker.current?.click()}><Paperclip /></button>
          {file ? <div className="picked">
            <File size={18} /><strong>{file.name}</strong><small>{sizeLabel(file.size)}</small>
            <button type="button" className="icon" disabled={busy} aria-label="Remove attachment"
              onClick={() => { draftId.current = null; setFile(undefined); }}><X /></button>
          </div> :
            <textarea ref={composer} aria-label="Message" rows={1} value={text} disabled={busy}
              placeholder={ready ? 'Write a message…' : 'Waiting for both participants…'}
              onChange={(event) => {
                draftId.current = null;
                setText(event.target.value);
                const input = event.target;
                input.style.height = 'auto';
                input.style.height = input.scrollHeight + 'px';
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                  event.preventDefault();
                  event.currentTarget.form?.requestSubmit();
                }
              }} />}
          <button className="icon send" aria-label="Send" title="Send" disabled={!ready || busy || (!file && !text.trim())}>
            {busy ? <LoaderCircle className="spin" /> : <ArrowUp />}
          </button>
        </form>}
    </div>
  </section>;
}
