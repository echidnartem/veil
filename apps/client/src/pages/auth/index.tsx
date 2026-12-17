import { useState, type FormEvent } from 'react';
import { ArrowRight, Eye, EyeOff, KeyRound, LockKeyhole, UserRound } from 'lucide-react';
import { ApiError, errorText, request, type User } from '../../shared/api';
import { Brand, Notice } from '../../shared/ui';
import { VeilArt } from './VeilArt';
import './auth.css';

async function currentUser() {
  try {
    return await request<User>('/auth/me');
  } catch (reason) {
    if (reason instanceof ApiError && reason.status === 401) return null;
    throw reason;
  }
}

async function signIn(credentials: { login: string; password: string }) {
  try {
    return await request<User>('/auth/login', 'POST', credentials);
  } catch (reason) {
    if (reason instanceof ApiError && reason.status === 409) return currentUser();
    throw reason;
  }
}

export function AuthPage({ onSignIn }: { onSignIn: (user: User) => void }) {
  const [register, setRegister] = useState(false);
  const [staleSession, setStaleSession] = useState(false);
  const [busy, setBusy] = useState(false);
  const [visible, setVisible] = useState(false);
  const [error, setError] = useState('');
  const [login, setLogin] = useState('');
  const [password, setPassword] = useState('');

  async function submit(event: FormEvent) {
    event.preventDefault();
    setError('');
    setBusy(true);
    const credentials = { login: login.trim(), password };
    try {
      if (staleSession) {
        // Another tab may have finished signing in since we showed the recovery action.
        const account = await currentUser();
        if (account) return onSignIn(account);
        await request('/auth/logout', 'POST');
        setStaleSession(false);
      }
      if (register) {
        await request('/auth/register', 'POST', credentials);
        setRegister(false);
      }
      const user = await signIn(credentials);
      if (user) return onSignIn(user);
      setStaleSession(true);
      setError('Your previous session was replaced. Clear it in this browser to sign in again.');
    } catch (reason) {
      setError(reason instanceof ApiError && reason.status === 400 && register
        ? 'Use a login of 3–32 letters, numbers, dots, dashes or underscores, starting with a letter or number. Choose a password of 15–128 characters.'
        : errorText(reason));
    } finally {
      setBusy(false);
    }
  }

  return <main className="auth-page">
    <section className="auth-art">
      <Brand />
      <VeilArt />
      <div className="auth-copy">
        <h2>A private space<br />to talk<span>.</span></h2>
        <p><LockKeyhole size={16} />Encrypted for delivery. History stays in this browser.</p>
      </div>
    </section>
    <section className="auth-main">
      <form className="auth-form" onSubmit={submit}>
        <h1>{register ? 'Create your account' : 'Welcome back'}</h1>
        <p>{register ? 'Choose a login and password to get started.' : 'Sign in to your Veil account.'}</p>
        <label htmlFor="login">Login</label>
        <div className="field-icon">
          <UserRound />
          <input id="login" required autoComplete="username" autoCapitalize="none" spellCheck={false}
            placeholder={register ? 'Choose a login' : 'Enter your login'} value={login}
            onChange={(event) => setLogin(event.target.value)} />
        </div>
        <label htmlFor="password">Password</label>
        <div className="field-icon">
          <KeyRound />
          <input id="password" type={visible ? 'text' : 'password'} required
            autoComplete={register ? 'new-password' : 'current-password'} value={password}
            placeholder={register ? 'Create a password' : 'Enter your password'}
            onChange={(event) => setPassword(event.target.value)} />
          <button type="button" className="icon" aria-label={visible ? 'Hide password' : 'Show password'}
            onClick={() => setVisible(!visible)}>{visible ? <EyeOff /> : <Eye />}</button>
        </div>
        {register && <small>Use 15–128 characters for your password.</small>}
        {error && <Notice>{error}</Notice>}
        <button className="primary auth-submit" disabled={busy}>
          {busy ? 'Please wait…' : staleSession ? 'Clear session and sign in' : register ? 'Create account' : 'Sign in'}
          <ArrowRight size={19} />
        </button>
        <div className="auth-switch">
          {register ? 'Already have an account?' : 'New to Veil?'}{' '}
          <button type="button" className="text-button" disabled={busy} onClick={() => {
            setRegister(!register);
            setStaleSession(false);
            setError('');
            setVisible(false);
            setPassword('');
          }}>{register ? 'Sign in' : 'Create account'}</button>
        </div>
      </form>
    </section>
  </main>;
}
