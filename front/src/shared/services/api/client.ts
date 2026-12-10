import { financeToken } from './session-token';

// Cliente HTTP del módulo. Usa rutas relativas: en Docker Nginx reenvía /api/ a la API,
// y en desarrollo (npm run dev) lo hace el proxy de vite.config.ts.
import { currentSession, setSession } from './session';
const BASE = '/api/finanzas';
export const rrhhAccessEvent = 'finanzas-rrhh-acceso';
 
export class ApiError extends Error {
  constructor(public readonly status: number, message: string) {
    super(message);
    this.name = 'ApiError';
  }
}
 
export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  let response: Response;
  const tokenRrhh = financeToken();
  try {
    const headers = new Headers(init.headers);
    headers.set('Content-Type', 'application/json');
    const token = tokenRrhh ?? currentSession()?.access_token;
    if (token && !headers.has('Authorization')) headers.set('Authorization', `Bearer ${token}`);
    response = await fetch(`${BASE}${path}`, {
      ...init,
      headers,
    });
  } catch {
    throw new ApiError(0, 'No se pudo conectar con el servidor. Verifica que la API esté en ejecución.');
  }
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    if (tokenRrhh && path !== '/sesion' && [401, 403].includes(response.status)) {
      window.dispatchEvent(new Event(rrhhAccessEvent));
    } else if (!tokenRrhh && response.status === 401) setSession(null);
    // Nest devuelve `message` como texto (reglas de negocio) o como arreglo (errores del DTO).
    const message = (body as { message?: string | string[] } | null)?.message;
    throw new ApiError(response.status, (Array.isArray(message) ? message.join(' ') : message) ?? 'No se pudo completar la operación.');
  }
  return body as T;
}
 
export const post = <T>(path: string, body: unknown) =>
  api<T>(path, { method: 'POST', body: JSON.stringify(body) });
