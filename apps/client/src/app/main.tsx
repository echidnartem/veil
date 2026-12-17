import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource-variable/inter';
import '@fontsource-variable/manrope';
import { AuthPage } from '../pages/auth';
import { Messenger } from '../pages/messenger';
import { ApiError, errorText, request, type User } from '../shared/api';
import { Brand, Notice } from '../shared/ui';
import './base.css';

function App() {
  const [user, setUser] = useState<User | null>();
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [channel] = useState(() => new BroadcastChannel('veil-account'));
  useEffect(() => {
    let current = true;
    request<User>('/auth/me').then((account) => {
      if (current) setUser(account);
    }).catch((reason) => {
      if (!current) return;
      if (reason instanceof ApiError && reason.status === 401) setUser(null);
      else setError(errorText(reason));
    });
    return () => { current = false; };
  }, [attempt]);

  useEffect(() => {
    channel.onmessage = () => {
      setUser(undefined);
      setAttempt((value) => value + 1);
    };
    return () => channel.close();
  }, [channel]);

  function changeUser(next: User | null) {
    setUser(next);
    channel.postMessage('changed');
  }

  if (user === undefined) return <main className="splash">
    <Brand />
    {error && <><Notice>{error}</Notice><button className="primary" onClick={() => {
      setError('');
      setAttempt(attempt + 1);
    }}>Retry</button></>}
  </main>;
  return user ? <Messenger key={user.id} user={user} onSignOut={() => changeUser(null)} />
    : <AuthPage onSignIn={changeUser} />;
}

createRoot(document.getElementById('root')!).render(<App />);
