import { useEffect, useState } from 'react';
import { api } from '../../shared/services/api/client';
import './CrmNotifications.css';

interface NotificacionCrm {
  id_evento: string | null;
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
  estado_vigente: boolean;
}

interface PaginaNotificaciones {
  notificaciones: NotificacionCrm[];
  siguiente: number | null;
  consulta_crm_no_disponible: boolean;
}
const RUTA = '/notificaciones/crm';

export function CrmNotifications({ puedeConsultar }: { puedeConsultar: boolean }) {
  const [pagina, setPagina] = useState<PaginaNotificaciones>({
    notificaciones: [], siguiente: null, consulta_crm_no_disponible: false,
  });
  const [cargando, setCargando] = useState(puedeConsultar);
  const [guardando, setGuardando] = useState<number | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!puedeConsultar) return;
    const solicitud = new AbortController();
    const { signal } = solicitud;
    api<PaginaNotificaciones>(RUTA, { signal }).then(respuesta => {
      if (!signal.aborted) setPagina(respuesta);
    }).catch((fallo: Error) => {
      if (!signal.aborted) setError(fallo.message);
    }).finally(() => { if (!signal.aborted) setCargando(false); });
    return () => solicitud.abort();
  }, [puedeConsultar]);

  async function cargarMas() {
    if (pagina.siguiente === null) return;
    setCargando(true);
    setError('');
    try {
      const respuesta = await api<PaginaNotificaciones>(`${RUTA}?antes_de=${pagina.siguiente}`);
      setPagina(actual => ({ ...respuesta, notificaciones: [...actual.notificaciones, ...respuesta.notificaciones] }));
    } catch (fallo) {
      setError(fallo instanceof Error ? fallo.message : 'No se pudieron cargar los seguimientos.');
    } finally { setCargando(false); }
  }

  async function marcarLeida(id: number) {
    setGuardando(id);
    setError('');
    try {
      const { leido_en } = await api<Pick<NotificacionCrm, 'leido_en'>>(`${RUTA}/${id}/lectura`, { method: 'POST' });
      setPagina(actual => ({ ...actual,
        notificaciones: actual.notificaciones.map(n => n.datos.id_seguimiento_crm === id ? { ...n, leido_en } : n),
      }));
    } catch (fallo) {
      setError(fallo instanceof Error ? fallo.message : 'No se pudo guardar la lectura.');
    } finally { setGuardando(null); }
  }

  return (
    <section id="crm-notifications" className="notification-popover crm-notifications" aria-label="Seguimientos de CRM">
      <h2>Seguimientos de CRM</h2>
      {error && <p role="alert">{error}</p>}
      {puedeConsultar ? <>
        {cargando && <p role="status">Cargando…</p>}
        {pagina.consulta_crm_no_disponible && <p role="status">No se pudo consultar CRM con tu sesión. Se muestran los eventos recibidos en Finanzas.</p>}
        {!cargando && !error && !pagina.consulta_crm_no_disponible && pagina.notificaciones.length === 0 && <p>No hay seguimientos de CRM.</p>}
        {pagina.notificaciones.map(({ id_evento, datos, leido_en, estado_vigente }) => (
          <details key={datos.id_seguimiento_crm} className="crm-notification">
            <summary>Seguimiento {datos.id_seguimiento_crm}{id_evento && (leido_en ? ' · Leído' : ' · Sin leer')}</summary>
            <p>{datos.accion_requerida}</p>
            <p>Programado para <time dateTime={datos.fecha_programada}>{datos.fecha_programada}</time> · {estado_vigente ? 'Estado CRM' : 'Último estado recibido'} {datos.estado_crm.replaceAll('_', ' ')}</p>
            <p>Cliente {datos.id_cliente} · Empleado {datos.id_empleado} · Interacción {datos.id_interaccion}</p>
            {id_evento && !leido_en && <button type="button" disabled={guardando !== null} onClick={() => void marcarLeida(datos.id_seguimiento_crm)}>
              {guardando === datos.id_seguimiento_crm ? 'Guardando…' : 'Marcar como leído'}
            </button>}
          </details>
        ))}
        {pagina.siguiente !== null && <button type="button" disabled={cargando} onClick={() => void cargarMas()}>Ver más</button>}
      </> : <p>Los seguimientos de CRM requieren una cuenta administradora de Finanzas.</p>}
    </section>
  );
}
