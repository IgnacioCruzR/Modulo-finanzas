import { clearFinanceToken, financeToken } from './session-token';

// Cliente HTTP del módulo. Usa rutas relativas: en Docker Nginx reenvía /api/ a la API,
// y en desarrollo (npm run dev) lo hace el proxy de vite.config.ts.
import { currentSession, setSession } from './session';
const BASE = '/api/finanzas';
export const rrhhAccessEvent = 'finanzas-rrhh-acceso';
export const rrhhSessionPath = '/api/auth/me';
 
export class ApiError extends Error {
  constructor(public readonly status: number, message: string) {
    super(message);
    this.name = 'ApiError';
  }
}
 
export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  let response: Response;
  const rrhhToken = financeToken();
  try {
    const headers = new Headers(init.headers);
    headers.set('Content-Type', 'application/json');
    const token = rrhhToken ?? currentSession()?.access_token;
    if (token && !headers.has('Authorization')) headers.set('Authorization', `Bearer ${token}`);
    response = await fetch(path.startsWith('/api/') ? path : `${BASE}${path}`, {
      ...init,
      headers,
    });
  } catch {
    throw new ApiError(0, 'No se pudo conectar con el servidor. Verifica que la API esté en ejecución.');
  }
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    if (response.status === 401) {
      if (rrhhToken && financeToken() === rrhhToken) clearFinanceToken();
      else if (!rrhhToken) setSession(null);
    } else if (response.status === 403 && rrhhToken && financeToken() === rrhhToken && path !== rrhhSessionPath) {
      window.dispatchEvent(new Event(rrhhAccessEvent));
    }
    // Nest devuelve `message` como texto (reglas de negocio) o como arreglo (errores del DTO).
    const message = (body as { message?: string | string[] } | null)?.message;
    throw new ApiError(response.status, (Array.isArray(message) ? message.join(' ') : message) ?? 'No se pudo completar la operación.');
  }
  return body as T;
}
 
export const post = <T>(path: string, body: unknown) =>
  api<T>(path, { method: 'POST', body: JSON.stringify(body) });
