import { useState, type FormEvent } from 'react';
import { signInWithUsername, signOutCloud, signUpWithUsername } from '../../core/cloud/auth';
import { clearLocalUserData } from '../../core/cloud/syncProgress';
import { useApp } from '../store';

export function AuthModal({ onClose }: { onClose: () => void }) {
  const cloudProfile = useApp((s) => s.cloudProfile);
  const cloudSyncing = useApp((s) => s.cloudSyncing);
  const set = useApp((s) => s.set);
  const syncNow = useApp((s) => s.syncNow);
  const toast = useApp((s) => s.toast);

  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [username, setUsername] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setInfo(null);
    setBusy(true);
    try {
      if (mode === 'login') {
        const profile = await signInWithUsername(username, password);
        set({ cloudProfile: profile });
        toast(`Signed in as @${profile.username}`, 'good');
        void syncNow();
        onClose();
      } else {
        const res = await signUpWithUsername(username, email, password);
        if (res.needsEmailConfirm) {
          setInfo('Account created! Please check your email to confirm, then sign in.');
          setMode('login');
        } else if (res.profile) {
          set({ cloudProfile: res.profile });
          toast(`Welcome, @${res.profile.username}!`, 'good');
          void syncNow();
          onClose();
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Authentication failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleSignOut = async () => {
    setBusy(true);
    try {
      await signOutCloud();
      await clearLocalUserData();
      set({ cloudProfile: null });
      toast('Signed out. Local user cache cleared.', 'info');
      onClose();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal-back" role="dialog" aria-modal="true" aria-label="Account and Cloud Sync" onClick={onClose}>
      <div className="modal card" style={{ maxWidth: 420, width: '92vw' }} onClick={(e) => e.stopPropagation()}>
        <div className="row" style={{ justifyContent: 'space-between', marginBottom: 12 }}>
          <h2 style={{ margin: 0 }}>{cloudProfile ? 'Account & Sync' : mode === 'login' ? 'Sign In' : 'Create Account'}</h2>
          <button type="button" className="btn small ghost" onClick={onClose}>
            Close
          </button>
        </div>

        {cloudProfile ? (
          <div className="col" style={{ gap: 12 }}>
            <div className="row" style={{ justifyContent: 'space-between' }}>
              <div>
                <strong>@{cloudProfile.username}</strong>
                <div className="small muted">{cloudProfile.email}</div>
              </div>
              {cloudProfile.role === 'admin' && <span className="pill good">Admin</span>}
            </div>
            <div className="row" style={{ gap: 8 }}>
              <button
                type="button"
                className="btn primary"
                disabled={cloudSyncing || busy}
                onClick={async () => {
                  await syncNow();
                  toast('Cloud sync completed.', 'good');
                }}
              >
                {cloudSyncing ? 'Syncing…' : 'Sync now'}
              </button>
              <button type="button" className="btn ghost" disabled={busy} onClick={handleSignOut}>
                Sign out
              </button>
            </div>
          </div>
        ) : (
          <form onSubmit={submit} className="col" style={{ gap: 12 }}>
            <div className="seg" style={{ alignSelf: 'flex-start' }}>
              <button type="button" aria-pressed={mode === 'login'} onClick={() => { setMode('login'); setError(null); }}>
                Sign In
              </button>
              <button type="button" aria-pressed={mode === 'register'} onClick={() => { setMode('register'); setError(null); }}>
                Register
              </button>
            </div>

            <label className="field">
              Username
              <input
                type="text"
                required
                autoComplete="username"
                placeholder="e.g. piano_lover"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
              />
            </label>

            {mode === 'register' && (
              <label className="field">
                Email
                <input
                  type="email"
                  required
                  autoComplete="email"
                  placeholder="you@example.com"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                />
              </label>
            )}

            <label className="field">
              Password
              <input
                type="password"
                required
                minLength={6}
                autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
            </label>

            {error && <div className="small" style={{ color: 'var(--bad)' }}>{error}</div>}
            {info && <div className="small" style={{ color: 'var(--good)' }}>{info}</div>}

            <button type="submit" className="btn primary" disabled={busy}>
              {busy ? 'Please wait…' : mode === 'login' ? 'Sign In' : 'Create Account'}
            </button>
          </form>
        )}
      </div>
    </div>
  );
}
