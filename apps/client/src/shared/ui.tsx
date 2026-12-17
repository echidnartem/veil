import { useEffect, useRef, type ReactNode } from 'react';
import { CircleAlert, X } from 'lucide-react';

export function Brand() {
  return <span className="brand"><img src="/veil.svg" alt="" />Veil</span>;
}

export function Avatar({ name }: { name: string }) {
  const tone = Array.from(name).reduce((sum, letter) => sum + letter.charCodeAt(0), 0) % 5;
  return <span className={`avatar tone-${tone}`} aria-hidden="true">{Array.from(name)[0]?.toUpperCase()}</span>;
}

export function Notice({ children, dismiss }: { children: ReactNode; dismiss?: () => void }) {
  return <div className="notice" role="alert">
    <CircleAlert size={17} /><span>{children}</span>
    {dismiss && <button className="icon" aria-label="Dismiss" onClick={dismiss}><X size={16} /></button>}
  </div>;
}

export function Dialog({ title, children, close }: { title: string; children: ReactNode; close: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return <dialog ref={ref} aria-label={title} onCancel={close}
    onClick={(event) => { if (event.target === ref.current) close(); }}>
    <section className="dialog-body">
      <header><h2>{title}</h2><button className="icon" aria-label="Dismiss" onClick={close}><X /></button></header>
      {children}
    </section>
  </dialog>;
}
