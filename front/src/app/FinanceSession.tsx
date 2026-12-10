import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { api, ApiError } from '../shared/services/api/client';
import { clearFinanceToken, financeToken } from '../shared/services/api/session-token';

type Session = { id: number; username: string; role: 'ADMIN' | 'CAJERO' };
const FinanceSessionContext = createContext<Session | null>(null);
export const rrhhPortal = import.meta.env.VITE_RRHH_PORTAL_URL;

export function useFinanceSession() {
  return useContext(FinanceSessionContext);
}

export function FinanceSession({ children }: { children: ReactNode }) {
  const [token] = useState(financeToken);
  const [session, setSession] = useState<Session | null>(null);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!rrhhPortal || !token) return;
    const request = new AbortController();
    api<Session>('/sesion', { signal: request.signal }).then((usuario) => {
      if (!request.signal.aborted) setSession(usuario);
    }).catch((failure: unknown) => {
      if (request.signal.aborted) return;
      if (failure instanceof ApiError && [401, 403].includes(failure.status)) clearFinanceToken();
      setError(failure instanceof Error ? failure.message : 'No se pudo verificar tu sesión.');
    });
    return () => request.abort();
  }, [attempt, token]);

  if (!rrhhPortal) return children;
  if (session) return <FinanceSessionContext.Provider value={session}>{children}</FinanceSessionContext.Provider>;

  return (
    <main className="dashboard-content">
      <h1>Finanzas</h1>
      <p role={error ? 'alert' : 'status'}>{error || (token ? 'Verificando tu sesión con RRHH…' : 'Inicia sesión en LESGO y selecciona Finanzas.')}</p>
      {error && financeToken() && <button type="button" onClick={() => { setError(''); setAttempt(attempt + 1); }}>Reintentar</button>}
      {' '}<a href={rrhhPortal}>Ir al portal LESGO</a>
    </main>
  );
}
