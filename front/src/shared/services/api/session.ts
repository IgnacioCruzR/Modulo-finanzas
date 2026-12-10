export interface SessionUser { id: number; username: string; email: string; role: 'ADMIN' | 'CAJERO' }
interface Session { access_token: string; user: SessionUser }
const KEY = 'finanzas.session';
let session: Session | null = null;
try {
  if (typeof window !== 'undefined') {
    const stored = JSON.parse(window.sessionStorage.getItem(KEY) ?? 'null') as Session | null;
    if (stored?.access_token && stored.user?.username) session = stored;
  }
} catch { /* Una sesión inválida vuelve al login. */ }
export const currentSession = () => session;
export function setSession(value: Session | null) {
  session = value;
  if (typeof window !== 'undefined') {
    try {
      if (value) window.sessionStorage.setItem(KEY, JSON.stringify(value));
      else window.sessionStorage.removeItem(KEY);
    } catch { /* La sesión sigue funcionando en memoria. */ }
    window.dispatchEvent(new Event('finanzas-session'));
  }
}
