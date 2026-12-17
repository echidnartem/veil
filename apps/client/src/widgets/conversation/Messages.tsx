import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { CheckCheck, Download, FileText, LockKeyhole } from 'lucide-react';
import type { ChatMessage, useHistory } from '../../entities/message';
import { errorText } from '../../shared/api';

export function sizeLabel(bytes: number) {
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1024 ** 2) return (bytes / 1024).toFixed(1) + ' KiB';
  return (bytes / 1024 ** 2).toFixed(1) + ' MiB';
}

async function saveFile(file: File) {
  const browser = window as Window & {
    showSaveFilePicker?: (options: { suggestedName: string }) => Promise<FileSystemFileHandle>;
  };
  if (browser.showSaveFilePicker) {
    const handle = await browser.showSaveFilePicker({ suggestedName: file.name });
    await file.stream().pipeTo(await handle.createWritable());
  } else {
    const link = document.createElement('a');
    link.download = file.name;
    link.href = URL.createObjectURL(file);
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 30_000);
  }
}

function Attachment({ file, report }: { file: File; report: (message: string) => void }) {
  const [url, setUrl] = useState('');
  useEffect(() => {
    if (!/^image\/(png|gif|jpeg|webp|avif|bmp)$/.test(file.type)) return;
    const src = URL.createObjectURL(file);
    setUrl(src);
    return () => URL.revokeObjectURL(src);
  }, [file]);

  return <>
    {url && <img className="attachment-image" src={url} alt={file.name} onError={() => setUrl('')} />}
    <button className="file-link" aria-label={'Save ' + file.name} onClick={async () => {
      try { await saveFile(file); }
      catch (reason) {
        if (!(reason instanceof DOMException && reason.name === 'AbortError')) report(errorText(reason));
      }
    }}>
      {!url && <FileText size={22} />}
      <span><strong>{file.name}</strong><small>{sizeLabel(file.size)}</small></span>
      <Download size={17} />
    </button>
  </>;
}

const day = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
const time = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' });

function dayLabel(message?: ChatMessage) {
  return message ? day.format(message.createdAt) : '';
}

function readingPosition(list: HTMLDivElement) {
  if (list.scrollHeight - list.scrollTop - list.clientHeight < 60) return null;

  // Find the first visible message without scanning the whole history on every scroll.
  const bubbles = list.getElementsByTagName('article');
  let first = 0;
  let last = bubbles.length - 1;
  while (first < last) {
    const middle = Math.floor((first + last) / 2);
    const bubble = bubbles[middle];
    if (bubble.offsetTop + bubble.offsetHeight <= list.scrollTop) first = middle + 1;
    else last = middle;
  }
  const bubble = bubbles[first];
  return bubble ? { bubble, top: bubble.offsetTop, scrollTop: list.scrollTop } : null;
}

export function Messages({ history, report }: {
  history: ReturnType<typeof useHistory>;
  report: (message: string) => void;
}) {
  const { messages, hasMore, loadMore, loading } = history;
  const scroller = useRef<HTMLDivElement>(null);
  const anchor = useRef<ReturnType<typeof readingPosition>>(null);
  const lastMessage = useRef<ChatMessage | undefined>(undefined);

  function restorePosition() {
    const list = scroller.current!;
    const saved = anchor.current;
    if (!saved) {
      list.scrollTop = list.scrollHeight;
    } else {
      // Images can resize after the page renders. Only compensate for changes above the bubble.
      const top = saved.bubble.offsetTop;
      list.scrollTop += top - saved.top;
      saved.top = top;
      saved.scrollTop = list.scrollTop;
    }
  }

  useLayoutEffect(() => {
    const latest = messages.at(-1);
    if (!latest || (latest !== lastMessage.current && latest.senderId === latest.accountId)) anchor.current = null;
    lastMessage.current = latest;
    restorePosition();
  }, [messages]);

  useEffect(() => {
    const list = scroller.current!;
    const observer = new ResizeObserver(restorePosition);
    observer.observe(list.firstElementChild!);
    return () => observer.disconnect();
  }, []);

  return <div className="messages" ref={scroller} role="log" aria-label="Messages"
    onScroll={({ currentTarget }) => {
      // Keep the same bubble when our own correction triggers a scroll event.
      if (currentTarget.scrollTop !== anchor.current?.scrollTop) anchor.current = readingPosition(currentTarget);
    }}>
    <div className="message-stack">
      {hasMore && <button className="text-button older" disabled={loading} onClick={() => {
        anchor.current = readingPosition(scroller.current!);
        loadMore();
      }}>Load earlier messages</button>}
      {!messages.length && !loading && <div className="first-message">
        <LockKeyhole size={21} />
        <strong>No messages yet</strong>
        <span>History is saved unencrypted in this browser.</span>
      </div>}
      {messages.map((message, i) => {
        const mine = message.senderId === message.accountId;
        const date = dayLabel(message);
        return <div className="message-row" key={message.senderId + message.id}>
          {date !== dayLabel(messages[i - 1]) && <div className="day">
            {date === day.format(Date.now()) ? 'Today' : date}
          </div>}
          <article className={mine ? 'bubble mine' : 'bubble'} aria-label={mine ? 'Sent' : 'Received'}>
            {message.kind === 'text' ? <p dir="auto">{message.text}</p>
              : <Attachment file={message.file} report={report} />}
            <footer>{time.format(message.createdAt)}{mine && <CheckCheck aria-label="Ciphertext received" size={15} />}</footer>
          </article>
        </div>;
      })}
    </div>
  </div>;
}
