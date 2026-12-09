import { useEffect, useRef, useState, type FormEvent } from 'react';
import { api, ApiError } from '../../shared/services/api/client';
import './CrmNotifications.css';

interface NotificacionCrm {
  datos: {
    id_seguimiento_crm: number;
    id_interaccion: number;
    id_cliente: number;
    id_empleado: number;
    fecha_programada: string;
    accion_requerida: string;
    estado_crm: string;
  };
  leido_en: string | null;
}

interface PaginaNotificaciones { notificaciones: NotificacionCrm[]; siguiente: number | null }
const RUTA = '/notificaciones/crm';
const autorizacion = (token: string) => ({ Authorization: `Bearer ${token}` });
let sesionNotificaciones: string | null = null;

export function cerrarSesionNotificaciones() {
  sesionNotificaciones = null;
}

export function CrmNotifications() {
  const [token, setToken] = useState(sesionNotificaciones);
  const [pagina, setPagina] = useState<PaginaNotificaciones>({ notificaciones: [], siguiente: null });
  const [cargando, setCargando] = useState(Boolean(token));
  const [guardando, setGuardando] = useState<number | null>(null);
  const [error, setError] = useState('');
  const solicitudLogin = useRef<AbortController>(null);
  useEffect(() => () => solicitudLogin.current?.abort(), []);

  function cerrarSesion() {
    if (sesionNotificaciones === token) cerrarSesionNotificaciones();
    setToken(null);
    setPagina({ notificaciones: [], siguiente: null });
  }

  useEffect(() => {
    if (!token) return;
    const solicitud = new AbortController();
    const { signal } = solicitud;
    api<PaginaNotificaciones>(RUTA, { headers: autorizacion(token), signal }).then(respuesta => {
      if (!signal.aborted) setPagina(respuesta);
    }).catch((fallo: Error) => {
      if (signal.aborted) return;
      if (fallo instanceof ApiError && fallo.status === 401) cerrarSesion();
      setError(fallo.message);
    }).finally(() => { if (!signal.aborted) setCargando(false); });
    return () => solicitud.abort();
  }, [token]);

  async function iniciarSesion(evento: FormEvent<HTMLFormElement>) {
    evento.preventDefault();
    const datos = new FormData(evento.currentTarget);
    const solicitud = new AbortController();
    solicitudLogin.current = solicitud;
    setCargando(true);
    setError('');
    try {
      const respuesta = await fetch('/api/auth/login', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: datos.get('username'), password: datos.get('password') }),
        signal: solicitud.signal,
      });
      if (!respuesta.ok) throw new Error(respuesta.status === 401 ? 'Credenciales inválidas.' : 'No se pudo iniciar sesión.');
      const { access_token, user } = await respuesta.json() as { access_token: string; user: { role: string } };
      if (user.role !== 'ADMIN') throw new Error('Los seguimientos de CRM requieren una cuenta administradora de Finanzas.');
      if (solicitud.signal.aborted) return;
      sesionNotificaciones = access_token;
      setToken(access_token);
    } catch (fallo) {
      if (solicitud.signal.aborted) return;
      setError(fallo instanceof Error ? fallo.message : 'No se pudo iniciar sesión.');
      setCargando(false);
    }
  }

  async function cargarMas() {
    if (!token || pagina.siguiente === null) return;
    setCargando(true);
    setError('');
    try {
      const respuesta = await api<PaginaNotificaciones>(`${RUTA}?antes_de=${pagina.siguiente}`, { headers: autorizacion(token) });
      setPagina(actual => ({ notificaciones: [...actual.notificaciones, ...respuesta.notificaciones], siguiente: respuesta.siguiente }));
    } catch (fallo) {
      if (fallo instanceof ApiError && fallo.status === 401) cerrarSesion();
      setError(fallo instanceof Error ? fallo.message : 'No se pudieron cargar los seguimientos.');
    } finally { setCargando(false); }
  }

  async function marcarLeida(id: number) {
    if (!token) return;
    setGuardando(id);
    setError('');
    try {
      const respuesta = await api<NotificacionCrm>(`${RUTA}/${id}/lectura`, { method: 'POST', headers: autorizacion(token) });
      setPagina(actual => ({ ...actual,
        notificaciones: actual.notificaciones.map(n => n.datos.id_seguimiento_crm === id ? respuesta : n),
      }));
    } catch (fallo) {
      if (fallo instanceof ApiError && fallo.status === 401) cerrarSesion();
      setError(fallo instanceof Error ? fallo.message : 'No se pudo guardar la lectura.');
    } finally { setGuardando(null); }
  }

  return (
    <section id="crm-notifications" className="notification-popover crm-notifications" aria-label="Seguimientos de CRM">
      <h2>Seguimientos de CRM</h2>
      {error && <p role="alert">{error}</p>}
      {token ? <>
        {cargando && <p role="status">Cargando…</p>}
        {!cargando && !error && pagina.notificaciones.length === 0 && <p>No hay seguimientos de CRM.</p>}
        {pagina.notificaciones.map(({ datos, leido_en }) => (
          <details key={datos.id_seguimiento_crm} className="crm-notification">
            <summary>Seguimiento {datos.id_seguimiento_crm} · {leido_en ? 'Leído' : 'Sin leer'}</summary>
            <p>{datos.accion_requerida}</p>
            <p>Programado para <time dateTime={datos.fecha_programada}>{datos.fecha_programada}</time> · Estado CRM {datos.estado_crm}</p>
            <p>Cliente {datos.id_cliente} · Empleado {datos.id_empleado} · Interacción {datos.id_interaccion}</p>
            {!leido_en && <button type="button" disabled={guardando !== null} onClick={() => void marcarLeida(datos.id_seguimiento_crm)}>
              {guardando === datos.id_seguimiento_crm ? 'Guardando…' : 'Marcar como leído'}
            </button>}
          </details>
        ))}
        <div className="crm-notification-actions">
          {pagina.siguiente !== null && <button type="button" disabled={cargando} onClick={() => void cargarMas()}>Ver más</button>}
          <button type="button" disabled={cargando || guardando !== null} onClick={() => { cerrarSesion(); setError(''); }}>Cerrar sesión</button>
        </div>
      </> : (
        <form onSubmit={iniciarSesion}>
          <label>Usuario de Finanzas<input name="username" autoComplete="username" required /></label>
          <label>Contraseña<input name="password" type="password" autoComplete="current-password" required /></label>
          <button type="submit" disabled={cargando}>{cargando ? 'Ingresando…' : 'Iniciar sesión'}</button>
        </form>
      )}
    </section>
  );
}
