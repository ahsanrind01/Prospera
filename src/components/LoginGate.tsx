import React, { useEffect, useState } from 'react';
import { Lock } from 'lucide-react';
import { apiClient, authSessionSchema, LOGIN_NEEDED } from '../lib/apiClient';

/** Asks for the password first, when the server has one (APP_PASSWORD). */
export const LoginGate: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [loggedIn, setLoggedIn] = useState<boolean | null>(null);
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    // A server that does not answer is explained by the app itself.
    apiClient.get<{ loggedIn: boolean }>('/api/auth/session', undefined, authSessionSchema).then((session) => setLoggedIn(session.loggedIn), () => setLoggedIn(true));
    const lock = () => setLoggedIn(false);
    window.addEventListener(LOGIN_NEEDED, lock);
    return () => window.removeEventListener(LOGIN_NEEDED, lock);
  }, []);

  if (loggedIn === null) return null;
  if (loggedIn) return <>{children}</>;

  const logIn = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await apiClient.post('/api/auth/session', { password }, undefined, authSessionSchema);
      setPassword('');
      setLoggedIn(true);
    } catch (err: any) {
      setError(err?.message || 'The login did not work. Please try again.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="min-h-screen bg-[#FAF8F4] dark:bg-[#0d1117] flex items-center justify-center p-6 text-[#2C2924] dark:text-[#f0f6fc]">
      <form onSubmit={logIn} className="w-full max-w-sm rounded-2xl border border-[#E6E0D4] dark:border-[#30363d] bg-white dark:bg-[#161b22] p-6 shadow-sm space-y-4">
        <div>
          <Lock className="h-5 w-5 text-[#5B7F63]" />
          <h1 className="mt-3 text-xl font-serif font-semibold">Prospera</h1>
        </div>
        <label className="block space-y-1.5 text-[13px]">
          <span className="font-medium">Password</span>
          <input
            type="password" autoFocus autoComplete="current-password" required value={password} onChange={(event) => setPassword(event.target.value)}
            className="w-full rounded-xl border border-[#E6E0D4] dark:border-[#30363d] bg-[#FAF8F4] dark:bg-[#0d1117] px-3 py-2 text-[14px] outline-none focus:border-[#5B7F63]"
          />
        </label>
        {error && <p role="alert" className="text-[12.5px] text-[#A85F4F] dark:text-[#ff7b72]">{error}</p>}
        <button type="submit" disabled={busy} className="w-full rounded-xl bg-[#5B7F63] px-4 py-2 text-[14px] font-medium text-white hover:bg-[#4B6B53] disabled:opacity-60 cursor-pointer">
          {busy ? 'Checking…' : 'Log in'}
        </button>
        <p className="text-[12px] text-[#736B60] dark:text-[#8b949e]">It is the APP_PASSWORD in the .env file on the server.</p>
      </form>
    </main>
  );
};
