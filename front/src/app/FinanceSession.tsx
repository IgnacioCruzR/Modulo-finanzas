import { createContext, useContext, useEffect, useState, useSyncExternalStore, type ReactNode } from 'react';
import { api, ApiError, rrhhAccessEvent, rrhhSessionPath } from '../shared/services/api/client';
import { clearFinanceToken, financeToken, subscribeFinanceToken } from '../shared/services/api/session-token';

type Session = { id: number; username: string; role: 'ADMIN' | 'CAJERO' };
const FinanceSessionContext = createContext<Session | null>(null);
export const rrhhPortal = import.meta.env.VITE_RRHH_PORTAL_URL;

export function useFinanceSession() {
  return useContext(FinanceSessionContext);
}

export function FinanceSession({ children }: { children: ReactNode }) {
  const token = useSyncExternalStore(subscribeFinanceToken, financeToken);
  const [session, setSession] = useState<Session | null>(null);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!rrhhPortal || !token) return;
    let pending: AbortController | undefined;
    function verifySession() {
      if (pending || !financeToken()) return;
      const request = new AbortController();
      pending = request;
      api<Session>(rrhhSessionPath, { signal: request.signal }).then((usuario) => {
        if (request.signal.aborted) return;
        setError('');
        setSession(usuario);
      }).catch((failure: unknown) => {
        if (request.signal.aborted) return;
        if (failure instanceof ApiError && [401, 403].includes(failure.status) && financeToken() === token) clearFinanceToken();
        setSession(null);
        setError(failure instanceof Error ? failure.message : 'No se pudo verificar tu sesión.');
      }).finally(() => { pending = undefined; });
    }
    verifySession();
    window.addEventListener('focus', verifySession);
    window.addEventListener(rrhhAccessEvent, verifySession);
    return () => {
      pending?.abort();
      window.removeEventListener('focus', verifySession);
      window.removeEventListener(rrhhAccessEvent, verifySession);
    };
  }, [attempt, token]);

  if (!rrhhPortal) return children;
  if (token && session) return <FinanceSessionContext.Provider value={session}>{children}</FinanceSessionContext.Provider>;

  return (
    <main className="dashboard-content">
      <h1>Finanzas</h1>
      <p role={error ? 'alert' : 'status'}>{error || (token ? 'Verificando tu sesión con RRHH…' : 'Inicia sesión en LESGO y selecciona Finanzas.')}</p>
      {error && token && <button type="button" onClick={() => { setError(''); setAttempt(attempt + 1); }}>Reintentar</button>}
      {' '}<a href={rrhhPortal}>Ir al portal LESGO</a>
    </main>
  );
}
